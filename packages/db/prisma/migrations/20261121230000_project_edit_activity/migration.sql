BEGIN;

ALTER TABLE projects ADD COLUMN last_edited_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE canvas_documents ADD COLUMN object_count INTEGER NOT NULL DEFAULT 0;

CREATE FUNCTION canvas_shape_count(snapshot JSONB) RETURNS INTEGER
LANGUAGE SQL IMMUTABLE AS $$
  SELECT jsonb_array_length(jsonb_path_query_array(
    COALESCE(snapshot #> '{document,store}', snapshot -> 'store', '{}'::jsonb),
    '$.* ? (@.typeName == "shape")'
  ));
$$;

UPDATE canvas_documents SET object_count = canvas_shape_count(snapshot);
WITH edits AS (
  SELECT id AS project_id, updated_at AS edited_at FROM projects
  UNION ALL SELECT project_id, updated_at FROM canvas_documents WHERE object_count > 0
  UNION ALL SELECT project_id, created_at FROM canvas_mutations WHERE kind <> 'layout'
  UNION ALL SELECT project_id, updated_at FROM canvas_creations
  UNION ALL SELECT project_id, created_at FROM canvas_creation_runs
  UNION ALL SELECT project_id, created_at FROM workflow_mutations
  UNION ALL SELECT project_id, created_at FROM studio_mutations
  UNION ALL SELECT project_id, created_at FROM design_assets
), latest AS (SELECT project_id, MAX(edited_at) AS edited_at FROM edits GROUP BY project_id)
UPDATE projects p SET last_edited_at = latest.edited_at FROM latest WHERE latest.project_id = p.id;
CREATE INDEX projects_ws_id_last_edited_at_id_idx ON projects(ws_id, last_edited_at DESC, id DESC);

CREATE FUNCTION update_canvas_content_summary() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND
    COALESCE(OLD.snapshot #> '{document,store}', OLD.snapshot -> 'store', '{}'::jsonb) =
    COALESCE(NEW.snapshot #> '{document,store}', NEW.snapshot -> 'store', '{}'::jsonb) THEN
    RETURN NEW;
  END IF;
  NEW.object_count := canvas_shape_count(NEW.snapshot);
  IF NEW.object_count > 0 OR (TG_OP = 'UPDATE' AND OLD.object_count > 0) THEN
    UPDATE projects SET last_edited_at = GREATEST(last_edited_at, statement_timestamp())
    WHERE id = NEW.project_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER canvas_content_summary BEFORE INSERT OR UPDATE OF snapshot ON canvas_documents
FOR EACH ROW EXECUTE FUNCTION update_canvas_content_summary();

-- Receipts are inserted once per committed edit. Reads, polls and idempotent replays add none.
CREATE FUNCTION record_project_edit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE projects SET last_edited_at = NEW.created_at
  WHERE id = NEW.project_id AND last_edited_at < NEW.created_at;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_canvas_edit AFTER INSERT ON canvas_mutations
FOR EACH ROW WHEN (NEW.kind <> 'layout') EXECUTE FUNCTION record_project_edit();
CREATE TRIGGER project_studio_edit AFTER INSERT ON studio_mutations
FOR EACH ROW EXECUTE FUNCTION record_project_edit();
CREATE TRIGGER project_workflow_edit AFTER INSERT ON workflow_mutations
FOR EACH ROW EXECUTE FUNCTION record_project_edit();
CREATE TRIGGER project_asset_edit AFTER INSERT ON design_assets
FOR EACH ROW EXECUTE FUNCTION record_project_edit();
COMMIT;
