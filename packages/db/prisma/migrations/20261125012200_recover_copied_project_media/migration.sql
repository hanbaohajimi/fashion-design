-- Rebuild access only for verifiable historical canvas copies. Original runs
-- and immutable node history remain where they were first created.
INSERT INTO "project_media_snapshots" (
  "project_id", "media_id", "kind", "object_key", "mime_type", "original_name",
  "size_bytes", "width", "height", "duration_ms", "created_at"
)
SELECT DISTINCT target.id, media.id, media.kind, media.object_key, media.mime_type, media.original_name,
  media.size_bytes, media.width, media.height, media.duration_ms, media.created_at
FROM "canvas_documents" AS canvas
JOIN "projects" AS target ON target.id = canvas.project_id
JOIN "workflow_node_versions" AS baseline ON baseline.project_id = target.id
  AND baseline.baseline AND baseline.version = 1 AND baseline.graph_revision = 0
  AND baseline.origin = 'project_copy' AND baseline.kind = 'asset' AND baseline.type = 'media'
JOIN "workflow_nodes" AS node ON node.id = baseline.node_id AND node.project_id = target.id
  AND node.kind = 'asset' AND node.type = 'media' AND node.status = 'completed' AND node.payload = baseline.payload
JOIN "runway_media" AS media ON media.id = baseline.payload->>'mediaId'
JOIN "projects" AS origin ON origin.id = media.project_id AND origin.ws_id = target.ws_id AND origin.id <> target.id
JOIN "runway_runs" AS run ON run.id = media.run_id AND run.project_id = origin.id
JOIN "runway_shows" AS show ON show.id = run.show_id AND show.project_id = origin.id
WHERE target.deleted_at IS NULL
  /* project scope */
  AND canvas.initialized_from = 'project_copy'
  AND EXISTS (
    SELECT 1 FROM "canvas_object_bindings" AS binding
    WHERE binding.project_id = target.id AND binding.node_id = node.id AND binding.removed_at IS NULL
  )
  AND media.created_at <= target.created_at
  AND media.object_key <> '' AND media.size_bytes > 0
  AND (media.mime_type LIKE 'video/%' OR media.mime_type LIKE 'audio/%')
  AND (media.source->>'input') IS DISTINCT FROM 'true'
  AND NOT (baseline.payload ? 'fileAssetId') AND NOT (baseline.payload ? 'copied')
  AND baseline.payload->>'mediaUrl' = '/api/projects/' || target.id || '/runway/media/' || media.id || '/content'
  AND baseline.payload->>'runId' = run.id AND baseline.payload->>'showId' = show.id
  AND baseline.payload->>'mimeType' = media.mime_type
  AND baseline.payload->>'mediaKind' = CASE WHEN media.mime_type LIKE 'video/%' THEN 'video' ELSE 'audio' END
  AND baseline.payload->'width' = COALESCE(to_jsonb(media.width), 'null'::jsonb)
  AND baseline.payload->'height' = COALESCE(to_jsonb(media.height), 'null'::jsonb)
  AND baseline.payload->'durationMs' = COALESCE(to_jsonb(media.duration_ms), 'null'::jsonb)
ON CONFLICT ("project_id", "media_id") DO NOTHING;
