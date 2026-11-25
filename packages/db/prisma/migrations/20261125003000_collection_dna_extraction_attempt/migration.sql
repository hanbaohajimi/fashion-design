ALTER TABLE "collection_dna"
  ADD COLUMN "extraction_phase" TEXT,
  ADD COLUMN "extraction_attempt_id" UUID,
  ADD COLUMN "extraction_deadline_at" TIMESTAMP(3),
  ADD CONSTRAINT "collection_dna_extraction_phase_check" CHECK (
    ("extraction_phase" IS NULL AND "extraction_attempt_id" IS NULL AND "extraction_deadline_at" IS NULL)
    OR ("extraction_phase" IS NOT NULL AND (
      ("extraction_phase" = 'running' AND "extraction_attempt_id" IS NOT NULL AND "extraction_deadline_at" IS NOT NULL)
      OR ("extraction_phase" IN ('unconfirmed', 'manual') AND "extraction_attempt_id" IS NULL AND "extraction_deadline_at" IS NULL)
    ))
  );

CREATE UNIQUE INDEX "collection_dna_extraction_attempt_id_key"
  ON "collection_dna" ("extraction_attempt_id");
