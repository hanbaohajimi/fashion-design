ALTER TABLE "generation_tasks" ADD COLUMN "counts_toward_quota" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "wardrobe_items" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "wardrobe_outfits" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN "fitting_signature" TEXT;
CREATE UNIQUE INDEX "wardrobe_outfits_project_id_fitting_signature_key"
  ON "wardrobe_outfits"("project_id", "fitting_signature");
ALTER TABLE "wardrobe_tryons" ADD COLUMN "fitting_hotspots" JSONB;

CREATE TABLE "fitting_models" (
  "id" TEXT PRIMARY KEY,
  "owner_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "object_key" TEXT NOT NULL,
  "thumbnail_key" TEXT NOT NULL,
  "source_kind" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "archived_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "fitting_models_owner_id_source_kind_source_id_key"
  ON "fitting_models"("owner_id", "source_kind", "source_id");
CREATE INDEX "fitting_models_owner_id_created_at_idx" ON "fitting_models"("owner_id", "created_at");

CREATE TABLE "fitting_orbits" (
  "id" TEXT PRIMARY KEY,
  "project_id" TEXT NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "try_on_id" TEXT NOT NULL REFERENCES "wardrobe_tryons"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "front_asset_id" TEXT NOT NULL,
  "front_object_key" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "request_key" TEXT NOT NULL,
  "retry_of" TEXT,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "prompt" TEXT NOT NULL,
  "provider_task_id" TEXT,
  "submitted_at" TIMESTAMP(3),
  "poll_after" TIMESTAMP(3),
  "video_key" TEXT,
  "error_code" TEXT,
  "manifest" JSONB,
  "error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "fitting_orbits_project_id_user_id_request_key_key"
  ON "fitting_orbits"("project_id", "user_id", "request_key");
CREATE INDEX "fitting_orbits_project_id_front_asset_id_version_created_at_idx"
  ON "fitting_orbits"("project_id", "front_asset_id", "version", "created_at");
CREATE INDEX "fitting_orbits_status_updated_at_idx" ON "fitting_orbits"("status", "updated_at");
