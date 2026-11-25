ALTER TABLE "export_jobs"
  ADD COLUMN "lookbook_snapshot" JSONB,
  ADD CONSTRAINT "export_jobs_lookbook_snapshot_object"
    CHECK ("lookbook_snapshot" IS NULL OR jsonb_typeof("lookbook_snapshot") = 'object');
