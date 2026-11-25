CREATE TABLE "project_media_snapshots" (
  "media_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "object_key" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "original_name" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "width" INTEGER,
  "height" INTEGER,
  "duration_ms" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "project_media_snapshots_pkey" PRIMARY KEY ("project_id", "media_id"),
  CONSTRAINT "project_media_snapshots_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_media_snapshots_valid_media" CHECK ("size_bytes" > 0 AND ("mime_type" LIKE 'video/%' OR "mime_type" LIKE 'audio/%'))
);

CREATE INDEX "project_media_snapshots_project_id_created_at_media_id_idx"
  ON "project_media_snapshots" ("project_id", "created_at", "media_id");
