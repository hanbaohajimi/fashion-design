BEGIN;

CREATE FUNCTION pg_temp.is_trend_payload(payload jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    jsonb_typeof(payload->'trendItemId') = 'string'
    OR payload->>'documentType' = 'research_report'
    OR payload->>'researchRole' IN ('moodboard', 'moodboard_color')
    OR payload #>> '{resource,kind}' = 'trend',
    false
  )
$$;

CREATE TEMP TABLE retired_trend_creations ON COMMIT DROP AS
SELECT id, project_id FROM canvas_creations WHERE module = 'trends';

CREATE TEMP TABLE retired_trend_nodes ON COMMIT DROP AS
SELECT id, project_id FROM workflow_nodes
WHERE kind = 'asset' AND (
  type = 'trend'
  OR pg_temp.is_trend_payload(payload)
  OR payload->>'canvasCreationId' IN (SELECT id FROM retired_trend_creations)
);

CREATE FUNCTION pg_temp.is_trend_shape(record jsonb, project text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT record->>'typeName' = 'shape' AND (
    record->>'id' LIKE 'shape:trend-%'
    OR pg_temp.is_trend_payload(record->'meta')
    OR pg_temp.is_trend_payload(record->'props')
    OR record #>> '{props,url}' LIKE '/api/boards/trend-assets/%'
    OR (record->>'type' = 'fashion-creation' AND record #>> '{props,module}' = 'trends')
    OR EXISTS (
      SELECT 1 FROM retired_trend_creations
      WHERE project_id = project AND id = record #>> '{props,creationId}'
    )
    OR EXISTS (
      SELECT 1 FROM retired_trend_nodes
      WHERE project_id = project AND id = record #>> '{meta,canvasNodeId}'
    )
  )
$$;

CREATE TEMP TABLE retired_trend_shapes ON COMMIT DROP AS
SELECT binding.project_id, binding.shape_id
FROM canvas_object_bindings binding
JOIN retired_trend_nodes node ON node.project_id = binding.project_id AND node.id = binding.node_id
UNION
SELECT element.project_id, element.shape_id
FROM board_elements element
WHERE element.shape_id LIKE 'shape:trend-%' OR pg_temp.is_trend_shape(element.record, element.project_id)
UNION
SELECT document.project_id, record->>'id'
FROM (
  SELECT project_id, snapshot FROM canvas_documents
  UNION ALL
  SELECT project_id, snapshot FROM board_snapshots
) document
CROSS JOIN LATERAL (
  SELECT value FROM jsonb_each(CASE WHEN jsonb_typeof(document.snapshot #> '{document,store}') = 'object' THEN document.snapshot #> '{document,store}' ELSE '{}'::jsonb END)
  UNION ALL
  SELECT value FROM jsonb_each(CASE WHEN jsonb_typeof(document.snapshot->'store') = 'object' THEN document.snapshot->'store' ELSE '{}'::jsonb END)
  UNION ALL
  SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(document.snapshot->'legacyRecords') = 'array' THEN document.snapshot->'legacyRecords' ELSE '[]'::jsonb END)
) AS records(record)
WHERE record->>'id' IS NOT NULL AND pg_temp.is_trend_shape(record, document.project_id);

CREATE UNIQUE INDEX ON retired_trend_shapes (project_id, shape_id);

CREATE FUNCTION pg_temp.keep_canvas_record(record jsonb, project text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM retired_trend_shapes shape
    WHERE shape.project_id = project AND (
      (record->>'typeName' = 'shape' AND shape.shape_id = record->>'id')
      OR (record->>'typeName' = 'binding' AND shape.shape_id IN (record->>'fromId', record->>'toId'))
    )
  )
$$;

CREATE FUNCTION pg_temp.strip_trend_canvas(snapshot jsonb, project text) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  location text[];
  records jsonb;
BEGIN
  FOREACH location SLICE 1 IN ARRAY ARRAY[['document', 'store'], ['store', NULL]] LOOP
    location := array_remove(location, NULL);
    records := snapshot #> location;
    IF jsonb_typeof(records) = 'object' THEN
      SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO records
      FROM jsonb_each(records) WHERE pg_temp.keep_canvas_record(value, project);
      snapshot := jsonb_set(snapshot, location, records);
    END IF;
  END LOOP;
  IF jsonb_typeof(snapshot->'legacyRecords') = 'array' THEN
    SELECT COALESCE(jsonb_agg(value ORDER BY ordinal), '[]'::jsonb) INTO records
    FROM jsonb_array_elements(snapshot->'legacyRecords') WITH ORDINALITY AS legacy(value, ordinal)
    WHERE pg_temp.keep_canvas_record(value, project);
    snapshot := jsonb_set(snapshot, '{legacyRecords}', records);
  END IF;
  RETURN snapshot;
END
$$;

UPDATE canvas_documents
SET snapshot = pg_temp.strip_trend_canvas(snapshot, project_id), revision = revision + 1, updated_at = now()
WHERE project_id IN (SELECT project_id FROM retired_trend_shapes);

UPDATE board_snapshots
SET snapshot = pg_temp.strip_trend_canvas(snapshot, project_id), revision = revision + 1, updated_at = now()
WHERE project_id IN (SELECT project_id FROM retired_trend_shapes);

UPDATE canvas_object_bindings SET removed_at = COALESCE(removed_at, now())
WHERE (project_id, shape_id) IN (SELECT project_id, shape_id FROM retired_trend_shapes);

UPDATE board_elements SET record = NULL, file_asset_id = NULL, deleted_at = COALESCE(deleted_at, now()), updated_at = now()
WHERE (project_id, shape_id) IN (SELECT project_id, shape_id FROM retired_trend_shapes);

-- Remove retired inputs from current creation drafts while keeping completed run snapshots.
WITH cleaned AS (
  SELECT creation.id, COALESCE(jsonb_agg(input.value ORDER BY input.ordinal) FILTER (
    WHERE node.id IS NULL AND source.id IS NULL
  ), '[]'::jsonb) AS inputs
  FROM canvas_creations creation
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(creation.draft->'inputs') = 'array' THEN creation.draft->'inputs' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS input(value, ordinal)
  LEFT JOIN retired_trend_nodes node ON node.project_id = creation.project_id AND node.id = input.value->>'nodeId'
  LEFT JOIN retired_trend_creations source ON source.project_id = creation.project_id AND source.id = input.value->>'creationId'
  GROUP BY creation.id
  HAVING bool_or(node.id IS NOT NULL OR source.id IS NOT NULL)
)
UPDATE canvas_creations creation
SET draft = creation.draft || jsonb_build_object(
    'inputs', cleaned.inputs,
    'basedOnInputId', CASE WHEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(cleaned.inputs) input
      WHERE input->>'id' = creation.draft->>'basedOnInputId'
    ) THEN creation.draft->'basedOnInputId' ELSE 'null'::jsonb END
  ), revision = revision + 1, updated_at = now()
FROM cleaned
WHERE creation.id = cleaned.id;

UPDATE canvas_creations SET resource = NULL, revision = revision + 1, updated_at = now()
WHERE resource->>'kind' = 'trend';

UPDATE canvas_creations SET current_result_node_id = NULL, updated_at = now()
WHERE current_result_node_id IN (SELECT id FROM retired_trend_nodes);

DELETE FROM canvas_creation_runs WHERE command #>> '{resourceSnapshot,kind}' = 'trend';
DELETE FROM canvas_creations WHERE id IN (SELECT id FROM retired_trend_creations);

-- Deleting material nodes removes their graph edges. Published design results and execution history are independent.
UPDATE workflow_graphs SET revision = revision + 1, updated_at = now()
WHERE project_id IN (SELECT project_id FROM retired_trend_nodes);

DELETE FROM workflow_nodes WHERE id IN (SELECT id FROM retired_trend_nodes);

DROP TABLE "trend_digests";
DROP TABLE "trend_items";

COMMIT;
