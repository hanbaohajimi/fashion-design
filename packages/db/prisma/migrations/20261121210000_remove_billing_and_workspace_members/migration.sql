BEGIN;

ALTER TABLE "users"
  DROP COLUMN "plan",
  DROP COLUMN "generation_count",
  DROP COLUMN "generation_limit";
DROP TYPE "AccountPlan";

ALTER TABLE "generation_tasks"
  DROP COLUMN "counted_at",
  DROP COLUMN "counts_toward_quota";

ALTER TABLE "realtime_tryon_sessions"
  DROP COLUMN "usd_per_second",
  DROP COLUMN "reserved_usd",
  DROP COLUMN "price_verified_at";

DROP TABLE "workspace_members";
DROP TYPE "WorkspaceRole";

COMMIT;
