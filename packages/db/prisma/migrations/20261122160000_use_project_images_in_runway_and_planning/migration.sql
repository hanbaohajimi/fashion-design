-- Keep the original revision records and completed runway snapshots for history.
-- Editable drafts and series positions now refer to the underlying project image.
UPDATE studio_documents AS document
SET payload =
  (document.payload - 'styleRevisionId') ||
  CASE
    WHEN document.payload ? 'assetId' THEN '{}'::jsonb
    ELSE jsonb_build_object('assetId', revision.source_asset_id)
  END
FROM style_revisions AS revision
JOIN styles AS style ON style.id = revision.style_id
JOIN design_assets AS asset ON asset.id = revision.source_asset_id
WHERE document.type = 'COLLECTION_SLOT'
  AND document.payload->>'styleRevisionId' = revision.id
  AND document.project_id = style.project_id
  AND document.project_id = asset.project_id;

-- Broken historical links should not prevent the position from being opened.
UPDATE studio_documents
SET payload = payload - 'styleRevisionId'
WHERE type = 'COLLECTION_SLOT' AND payload ? 'styleRevisionId';

WITH converted AS (
  SELECT show.id, jsonb_agg(
    CASE
      WHEN asset.id IS NOT NULL
        THEN entry.value || jsonb_build_object('sourceType', 'asset', 'sourceId', asset.id)
      ELSE entry.value
    END ORDER BY entry.ordinality
  ) AS inputs
  FROM runway_shows AS show
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(show.draft->'inputs') = 'array' THEN show.draft->'inputs' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS entry(value, ordinality)
  LEFT JOIN style_revisions AS revision
    ON entry.value->>'sourceType' = 'style_revision'
    AND entry.value->>'sourceId' = revision.id
  LEFT JOIN styles AS style ON style.id = revision.style_id AND style.project_id = show.project_id
  LEFT JOIN design_assets AS asset ON asset.id = revision.source_asset_id
    AND asset.project_id = style.project_id AND asset.archived_at IS NULL
  GROUP BY show.id
  HAVING count(asset.id) > 0
)
UPDATE runway_shows AS show
SET draft = jsonb_set(show.draft, '{inputs}', converted.inputs)
FROM converted
WHERE show.id = converted.id;
