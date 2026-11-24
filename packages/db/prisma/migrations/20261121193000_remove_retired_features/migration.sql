BEGIN;

-- Retire historical exports through the existing object-storage cleanup queue.
CREATE TEMP TABLE retired_exports ON COMMIT DROP AS
SELECT id, project_id, object_key FROM export_jobs
WHERE studio_revision_id IS NOT NULL OR brand_revision_id IS NOT NULL;

INSERT INTO workflow_outbox (id, project_id, event_key, event_type, payload, updated_at)
SELECT gen_random_uuid()::text, project_id, 'export:' || id || ':retired',
  'export.cleanup', jsonb_build_object('exportId', id, 'objectKey', object_key), CURRENT_TIMESTAMP
FROM retired_exports WHERE object_key IS NOT NULL
ON CONFLICT (event_key) DO NOTHING;

DELETE FROM workflow_outbox WHERE event_type = 'export.dispatch'
  AND payload->>'exportId' IN (SELECT id FROM retired_exports);
DELETE FROM asset_ratings WHERE domain = 'export' AND resource_id IN (SELECT id FROM retired_exports);
DELETE FROM export_jobs WHERE id IN (SELECT id FROM retired_exports);
ALTER TABLE export_jobs DROP COLUMN studio_revision_id, DROP COLUMN brand_revision_id;

DROP TABLE image_asset_shares;
DROP TABLE studio_review_reads;
DROP TABLE studio_share_links;
DROP TYPE "StudioShareTarget";

DELETE FROM studio_documents WHERE type IN ('TECH_PACK', 'BRAND_PROFILE', 'PRESENTATION_SET', 'REVIEW');
ALTER TYPE "StudioDocumentType" RENAME TO "StudioDocumentType_pre_cleanup";
CREATE TYPE "StudioDocumentType" AS ENUM ('COLLECTION_SLOT', 'SAMPLE_ROUND', 'PRINT_PATTERN', 'COMMENT');
ALTER TABLE studio_documents ALTER COLUMN type TYPE "StudioDocumentType" USING type::text::"StudioDocumentType";
DROP TYPE "StudioDocumentType_pre_cleanup";

DROP TABLE studio_experiments;
DROP TABLE board_snapshots;

CREATE TEMP TABLE retired_creations ON COMMIT DROP AS
SELECT id, project_id FROM canvas_creations
WHERE module IN ('analysis', 'evaluation', 'experiments', 'presentation')
  OR resource->>'kind' IN ('experiment', 'presentation');

CREATE TEMP TABLE retired_workflow_nodes ON COMMIT DROP AS
SELECT id, project_id FROM workflow_nodes
WHERE (kind = 'tool' AND type IN ('analyze_brief', 'evaluate_design'))
   OR (kind = 'asset' AND (type IN ('constraint', 'evaluation') OR payload->>'retiredNote' = 'true'))
   OR payload->>'canvasCreationId' IN (SELECT id FROM retired_creations);
CREATE UNIQUE INDEX ON retired_workflow_nodes (id);

CREATE TEMP TABLE retired_executions ON COMMIT DROP AS
SELECT id FROM workflow_executions WHERE tool_node_id IN (SELECT id FROM retired_workflow_nodes);
CREATE TEMP TABLE retired_attempts ON COMMIT DROP AS
SELECT id FROM workflow_attempts WHERE tool_node_id IN (SELECT id FROM retired_workflow_nodes);

DELETE FROM workflow_outbox
WHERE execution_id IN (SELECT id FROM retired_executions)
   OR attempt_id IN (SELECT id FROM retired_attempts);
DELETE FROM workflow_attempts WHERE id IN (SELECT id FROM retired_attempts);
DELETE FROM workflow_executions WHERE id IN (SELECT id FROM retired_executions);
DELETE FROM workflow_proposals
WHERE evidence->>'toolNodeId' IN (SELECT id FROM retired_workflow_nodes)
   OR evidence->>'kind' = 'role_inference'
   OR jsonb_path_exists(diff, '$[*].node ? (@.type == "analyze_brief" || @.type == "evaluate_design" || @.type == "constraint" || @.type == "evaluation")');

-- Keep surviving text bodies and identities. Drop only removed tools and their bindings.
UPDATE workflow_graphs SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP
WHERE project_id IN (SELECT project_id FROM retired_workflow_nodes
  UNION SELECT project_id FROM workflow_nodes WHERE kind = 'asset' AND type = 'brief');

UPDATE canvas_object_bindings SET removed_at = COALESCE(removed_at, CURRENT_TIMESTAMP)
WHERE node_id IN (SELECT id FROM retired_workflow_nodes);

WITH cleaned AS (
  SELECT creation.id, COALESCE(jsonb_agg(input.value ORDER BY input.ordinal)
    FILTER (WHERE node.id IS NULL AND source.id IS NULL), '[]'::jsonb) AS inputs
  FROM canvas_creations creation
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(creation.draft->'inputs') = 'array'
      THEN creation.draft->'inputs' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS input(value, ordinal)
  LEFT JOIN retired_workflow_nodes node ON node.project_id = creation.project_id AND node.id = input.value->>'nodeId'
  LEFT JOIN retired_creations source ON source.project_id = creation.project_id AND source.id = input.value->>'creationId'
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
  ), revision = revision + 1, updated_at = CURRENT_TIMESTAMP
FROM cleaned WHERE creation.id = cleaned.id;

UPDATE canvas_creations SET current_result_node_id = NULL, updated_at = CURRENT_TIMESTAMP
WHERE current_result_node_id IN (SELECT id FROM retired_workflow_nodes);
DELETE FROM canvas_creations WHERE id IN (SELECT id FROM retired_creations);

CREATE FUNCTION pg_temp.normalize_material(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE clean jsonb;
BEGIN
  IF jsonb_typeof(value) = 'array' THEN
    RETURN (SELECT COALESCE(jsonb_agg(pg_temp.normalize_material(item) ORDER BY ordinal), '[]'::jsonb)
      FROM jsonb_array_elements(value) WITH ORDINALITY AS items(item, ordinal));
  END IF;
  IF jsonb_typeof(value) <> 'object' THEN RETURN value; END IF;
  value := value - ARRAY['roleLabel', 'roleSource', 'roleInferenceState', 'roleConfidence',
    'referenceRole', 'referenceWeight', 'referenceStrength'];
  IF value->>'role' IN ('style_ref', 'silhouette_ref', 'fabric_texture', 'palette_ref',
      'detail_ref', 'fabric_ref', 'pattern_ref', 'garment_ref', 'reference_garment')
      OR (value ? 'url' AND value ? 'order') THEN
    value := value - ARRAY['role', 'weight'];
  END IF;
  IF value ? 'referencePolicy' THEN
    value := jsonb_set(value, '{referencePolicy}', '"instruction"');
  END IF;
  IF value->>'kind' = 'asset' AND value->>'type' = 'brief' THEN
    value := jsonb_set(value, '{type}', '"reference_text"');
  END IF;
  IF value->>'type' = 'create_material' AND value->>'materialType' = 'brief' THEN
    value := jsonb_set(value, '{materialType}', '"reference_text"');
  END IF;
  SELECT COALESCE(jsonb_object_agg(key, pg_temp.normalize_material(item)), '{}'::jsonb)
    INTO clean FROM jsonb_each(value) AS items(key, item);
  RETURN clean;
END
$$;

CREATE FUNCTION pg_temp.retired_canvas_shape(record jsonb, project text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(record->>'typeName' = 'shape' AND (
    record->>'type' IN ('note', 'fashion-note', 'fashion-connector')
    OR record #>> '{props,creationId}' IN (SELECT id FROM retired_creations WHERE project_id = project)
    OR record #>> '{meta,canvasNodeId}' IN (SELECT id FROM retired_workflow_nodes WHERE project_id = project)
    OR EXISTS (SELECT 1 FROM canvas_object_bindings binding
      JOIN retired_workflow_nodes node ON node.id = binding.node_id
      WHERE binding.project_id = project AND binding.shape_id = record->>'id')
  ), false)
$$;

CREATE FUNCTION pg_temp.clean_canvas(snapshot jsonb, project text) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE location text[];
DECLARE records jsonb;
DECLARE removed text[];
BEGIN
  SELECT ARRAY(
    SELECT record->>'id' FROM (
      SELECT value AS record FROM jsonb_each(
        CASE WHEN jsonb_typeof(snapshot #> '{document,store}') = 'object' THEN snapshot #> '{document,store}' ELSE '{}'::jsonb END)
      UNION ALL
      SELECT value FROM jsonb_each(
        CASE WHEN jsonb_typeof(snapshot->'store') = 'object' THEN snapshot->'store' ELSE '{}'::jsonb END)
      UNION ALL
      SELECT value FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(snapshot->'legacyRecords') = 'array' THEN snapshot->'legacyRecords' ELSE '[]'::jsonb END)
    ) AS values_in_snapshot
    WHERE pg_temp.retired_canvas_shape(record, project) AND record->>'id' IS NOT NULL
  ) INTO removed;
  FOREACH location SLICE 1 IN ARRAY ARRAY[['document','store'],['store',NULL]] LOOP
    location := array_remove(location, NULL);
    records := snapshot #> location;
    IF jsonb_typeof(records) = 'object' THEN
      SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO records
      FROM jsonb_each(records)
      WHERE NOT pg_temp.retired_canvas_shape(value, project)
        AND NOT COALESCE(value->>'typeName' = 'binding'
          AND (value->>'fromId' = ANY(removed) OR value->>'toId' = ANY(removed)), false);
      snapshot := jsonb_set(snapshot, location, records);
    END IF;
  END LOOP;
  IF jsonb_typeof(snapshot->'legacyRecords') = 'array' THEN
    SELECT COALESCE(jsonb_agg(value ORDER BY ordinal), '[]'::jsonb) INTO records
    FROM jsonb_array_elements(snapshot->'legacyRecords') WITH ORDINALITY AS entries(value, ordinal)
    WHERE NOT pg_temp.retired_canvas_shape(value, project)
      AND NOT COALESCE(value->>'typeName' = 'binding'
        AND (value->>'fromId' = ANY(removed) OR value->>'toId' = ANY(removed)), false);
    snapshot := jsonb_set(snapshot, '{legacyRecords}', records);
  END IF;
  RETURN pg_temp.normalize_material(snapshot);
END
$$;

WITH cleaned AS MATERIALIZED (
  SELECT project_id, pg_temp.clean_canvas(snapshot, project_id) AS snapshot FROM canvas_documents
)
UPDATE canvas_documents document SET snapshot = cleaned.snapshot, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
FROM cleaned WHERE document.project_id = cleaned.project_id AND document.snapshot IS DISTINCT FROM cleaned.snapshot;

DELETE FROM workflow_node_versions WHERE node_id IN (SELECT id FROM retired_workflow_nodes);
DELETE FROM workflow_nodes WHERE id IN (SELECT id FROM retired_workflow_nodes);
UPDATE workflow_nodes SET type = 'reference_text', updated_at = CURRENT_TIMESTAMP WHERE kind = 'asset' AND type = 'brief';
UPDATE workflow_node_versions SET type = 'reference_text' WHERE kind = 'asset' AND type = 'brief';
UPDATE workflow_proposals SET diff = pg_temp.normalize_material(diff) WHERE diff IS DISTINCT FROM pg_temp.normalize_material(diff);
UPDATE workflow_mutations SET before_snapshot = pg_temp.normalize_material(before_snapshot), after_snapshot = pg_temp.normalize_material(after_snapshot)
WHERE before_snapshot IS DISTINCT FROM pg_temp.normalize_material(before_snapshot)
   OR after_snapshot IS DISTINCT FROM pg_temp.normalize_material(after_snapshot);
UPDATE canvas_mutations SET result = pg_temp.normalize_material(result) WHERE result IS DISTINCT FROM pg_temp.normalize_material(result);
UPDATE workflow_nodes SET payload = pg_temp.normalize_material(payload) WHERE payload IS DISTINCT FROM pg_temp.normalize_material(payload);
UPDATE workflow_node_versions SET payload = pg_temp.normalize_material(payload) WHERE payload IS DISTINCT FROM pg_temp.normalize_material(payload);

DELETE FROM board_elements WHERE shape_type IN ('note', 'fashion-note', 'fashion-connector');
UPDATE board_elements SET record = pg_temp.normalize_material(record) WHERE record IS DISTINCT FROM pg_temp.normalize_material(record);
ALTER TABLE board_elements DROP COLUMN role, DROP COLUMN role_source, DROP COLUMN role_confidence,
  DROP COLUMN role_label, DROP COLUMN role_inference_state;
ALTER TABLE generation_inputs DROP COLUMN role, DROP COLUMN weight;
DROP TYPE "RoleSource";
DROP TYPE "RoleInferenceState";

UPDATE generation_tasks SET provider_job = pg_temp.normalize_material(provider_job), compiled_prompt = pg_temp.normalize_material(compiled_prompt)
WHERE status IN ('QUEUED', 'RUNNING')
  AND (provider_job IS DISTINCT FROM pg_temp.normalize_material(provider_job)
    OR compiled_prompt IS DISTINCT FROM pg_temp.normalize_material(compiled_prompt));

COMMIT;
