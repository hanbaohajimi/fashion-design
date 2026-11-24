CREATE TABLE "generation_output_batches" (
  "task_id" TEXT NOT NULL,
  "attempt_count" INTEGER NOT NULL CHECK ("attempt_count" > 0),
  "user_id" TEXT NOT NULL,
  "image_count" INTEGER NOT NULL CHECK ("image_count" > 0),
  "next_check_at" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '1 minute'),
  CONSTRAINT "generation_output_batches_pkey" PRIMARY KEY ("task_id", "attempt_count")
);

CREATE INDEX "generation_output_batches_due_idx"
  ON "generation_output_batches" ("next_check_at", "task_id", "attempt_count");
