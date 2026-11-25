CREATE INDEX "collection_looks_active_retry_asset_idx"
  ON "collection_looks" ("design_asset_id")
  WHERE "analysis_attempt_id" IS NOT NULL AND "analysis_status" IN ('PENDING', 'RUNNING');
