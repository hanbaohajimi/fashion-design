INSERT INTO "canvas_documents" ("project_id", "snapshot", "initialized_from", "updated_at")
SELECT "id", '{}'::jsonb, 'empty', CURRENT_TIMESTAMP
FROM "projects"
WHERE "deleted_at" IS NULL
ON CONFLICT ("project_id") DO NOTHING;

ALTER TABLE "projects" DROP COLUMN "canvas_interaction_mode";
