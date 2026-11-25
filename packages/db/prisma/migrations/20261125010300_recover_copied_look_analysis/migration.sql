-- Project copies keep image snapshots, but never copy the source generation job.
-- An extension generated later in the copy has its own generation_task_id.
UPDATE collection_looks AS look
SET analysis_status = 'FAILED'
FROM collections AS series
JOIN canvas_documents AS canvas
  ON canvas.project_id = series.project_id AND canvas.initialized_from = 'project_copy'
JOIN design_assets AS asset ON asset.project_id = series.project_id
WHERE look.collection_id = series.id
  AND look.design_asset_id = asset.id
  AND series.hero_asset_id <> asset.id
  AND NOT look.is_hero
  AND look.analysis_status IN ('PENDING', 'RUNNING')
  AND look.analysis_attempt_id IS NULL
  AND asset.generation_task_id IS NULL;
