ALTER TABLE "export_jobs" ADD COLUMN "lookbook_version" JSONB;

-- Derive the small public receipt once. Status polls and dispatch/lease updates
-- can then leave the potentially large source document in PostgreSQL.
CREATE FUNCTION derive_export_lookbook_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  snapshot JSONB := NEW.lookbook_snapshot;
  look_count INTEGER;
BEGIN
  NEW.lookbook_version := NULL;
  IF snapshot IS NOT NULL
    AND NEW.format = 'PDF' AND NEW.design_asset_id IS NULL
    AND snapshot->'version' = '1'::jsonb
    AND snapshot->'projectId' = to_jsonb(NEW.project_id)
    AND jsonb_typeof(snapshot->'collectionId') = 'string' AND snapshot->>'collectionId' <> ''
    AND (NEW.collection_id IS NULL OR snapshot->>'collectionId' = NEW.collection_id)
    AND jsonb_typeof(snapshot->'projectName') = 'string'
    AND jsonb_typeof(snapshot->'collectionName') = 'string'
    AND jsonb_typeof(snapshot->'palette') = 'array'
    AND jsonb_typeof(snapshot->'looks') = 'array'
  THEN
    look_count := jsonb_array_length(snapshot->'looks');
    IF look_count > 0 THEN
      NEW.lookbook_version := jsonb_build_object('collectionName', snapshot->'collectionName', 'lookCount', look_count);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER export_lookbook_public_version
  BEFORE INSERT OR UPDATE OF lookbook_snapshot, lookbook_version, project_id, collection_id, design_asset_id, format
  ON export_jobs FOR EACH ROW EXECUTE FUNCTION derive_export_lookbook_version();

UPDATE export_jobs SET lookbook_version = NULL WHERE lookbook_snapshot->'version' = '1'::jsonb;
