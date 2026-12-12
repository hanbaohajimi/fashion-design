CREATE TABLE "trend_report_versions" (
    "year" INTEGER NOT NULL,
    "version" INTEGER NOT NULL CHECK ("version" > 0),
    "content" JSONB NOT NULL CHECK (jsonb_typeof("content") = 'object'),
    "sha256" VARCHAR(64) NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    "author_id" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "trend_report_versions_pkey" PRIMARY KEY ("year", "version")
);

CREATE UNIQUE INDEX "trend_report_versions_year_sha256_key"
    ON "trend_report_versions"("year", "sha256");

CREATE TYPE "TrendReportAction" AS ENUM ('publish', 'rollback');

CREATE TABLE "trend_report_changes" (
    "id" SERIAL PRIMARY KEY,
    "year" INTEGER NOT NULL,
    "from_version" INTEGER,
    "to_version" INTEGER NOT NULL,
    "action" "TrendReportAction" NOT NULL,
    "author_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("from_version" IS DISTINCT FROM "to_version"),
    CHECK ("action" <> 'rollback' OR "from_version" IS NOT NULL),
    CONSTRAINT "trend_report_changes_year_from_version_fkey"
        FOREIGN KEY ("year", "from_version") REFERENCES "trend_report_versions"("year", "version")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "trend_report_changes_year_to_version_fkey"
        FOREIGN KEY ("year", "to_version") REFERENCES "trend_report_versions"("year", "version")
        ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "trend_report_changes_year_id_idx" ON "trend_report_changes"("year", "id");
CREATE INDEX "trend_report_changes_year_to_version_idx" ON "trend_report_changes"("year", "to_version");

CREATE FUNCTION protect_trend_report_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Trend report versions and changes are append-only';
END;
$$;

CREATE TRIGGER trend_report_versions_append_only
    BEFORE UPDATE OR DELETE ON "trend_report_versions"
    FOR EACH ROW EXECUTE FUNCTION protect_trend_report_history();
CREATE TRIGGER trend_report_changes_append_only
    BEFORE UPDATE OR DELETE ON "trend_report_changes"
    FOR EACH ROW EXECUTE FUNCTION protect_trend_report_history();
