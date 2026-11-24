import { Prisma, type GenerationTaskStatus, type PrismaClient } from "@fashion/db";
import type { ThumbnailStorage } from "../storage";

export function generationOutputKeys(userId: string, taskId: string, attemptCount: number, index: number) {
  const prefix = `generated/${userId}/${taskId}-${index + 1}/attempt-${attemptCount}`;
  return { contentKey: `${prefix}/source`, thumbnailKey: `${prefix}/thumbnail-1024.webp` };
}

type CleanupDatabase = Pick<PrismaClient, "$queryRaw" | "generationOutputBatch">;
type CleanupStorage = Pick<ThumbnailStorage, "delete">;
interface ClaimedBatch {
  taskId: string;
  userId: string;
  attemptCount: number;
  imageCount: number;
  nextCheckAt: Date;
  taskAttempt: number | null;
  taskStatus: GenerationTaskStatus | null;
}

async function deleteUnpublishedKeys(database: CleanupDatabase, storage: CleanupStorage, batch: ClaimedBatch) {
  const failures: unknown[] = [];
  // Bound both the SQL parameter count and concurrent storage requests even
  // when a provider returned more images than requested.
  const chunkSize = 8;
  for (let start = 0; start < batch.imageCount; start += chunkSize) {
    const count = Math.min(chunkSize, batch.imageCount - start);
    const keys = Array.from({ length: count }, (_, offset) =>
      Object.values(generationOutputKeys(batch.userId, batch.taskId, batch.attemptCount, start + offset)),
    ).flat();
    const urls = Prisma.join(keys.map(key => `s3://${key}`));
    // Project copies keep the original URLs even if their task link is null.
    // Projectless tasks can also refer to the files solely through their result.
    const references = await database.$queryRaw<{ url: string }[]>`
      SELECT DISTINCT ref.url FROM design_assets a
      CROSS JOIN LATERAL (VALUES (a.url), (a.thumbnail_url)) AS ref(url)
      WHERE ref.url IN (${urls})
      UNION
      SELECT ref.url FROM generation_tasks t
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.output->'images') = 'array'
        THEN t.output->'images' ELSE '[]'::jsonb END) AS image(value)
      CROSS JOIN LATERAL (VALUES (image.value->>'url'), (image.value->>'thumbnailUrl')) AS ref(url)
      WHERE t.id = ${batch.taskId} AND ref.url IN (${urls})`;
    const retained = new Set(references.map(row => row.url));
    const deletes = await Promise.allSettled(keys
      .filter(key => !retained.has(`s3://${key}`))
      .map(key => storage.delete(key)));
    for (const result of deletes) if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length) throw new AggregateError(failures, "部分生成文件尚未清理");
}

export async function sweepGenerationOutputs(database: CleanupDatabase, storage: CleanupStorage, taskId?: string): Promise<void> {
  // Writers share-lock the batch while putting each pair of objects. Observe
  // task eligibility while holding the incompatible lock, before scheduling
  // the next check. No database connection is held during storage I/O.
  const due = await database.$queryRaw<ClaimedBatch[]>`
    WITH due AS (
      SELECT b.task_id, b.attempt_count, t.attempt_count AS task_attempt, t.status AS task_status
      FROM generation_output_batches b LEFT JOIN generation_tasks t ON t.id = b.task_id
      WHERE b.next_check_at <= CURRENT_TIMESTAMP
        ${taskId === undefined ? Prisma.empty : Prisma.sql`AND b.task_id = ${taskId}`}
      ORDER BY b.next_check_at, b.task_id, b.attempt_count
      LIMIT 32 FOR UPDATE OF b SKIP LOCKED
    )
    UPDATE generation_output_batches b SET next_check_at = CURRENT_TIMESTAMP + interval '1 minute'
    FROM due WHERE b.task_id = due.task_id AND b.attempt_count = due.attempt_count
    RETURNING b.task_id AS "taskId", b.attempt_count AS "attemptCount", b.user_id AS "userId",
      b.image_count AS "imageCount", b.next_check_at AS "nextCheckAt",
      due.task_attempt AS "taskAttempt", due.task_status::text AS "taskStatus"`;
  const failures: unknown[] = [];
  for (const batch of due) {
    const sameAttempt = batch.taskAttempt === batch.attemptCount;
    if ((sameAttempt && batch.taskStatus === "RUNNING") ||
        (batch.taskAttempt !== null && batch.taskAttempt < batch.attemptCount)) continue;
    try {
      if (!(sameAttempt && batch.taskStatus === "SUCCEEDED")) {
        await deleteUnpublishedKeys(database, storage, batch);
      }
      // A second sweeper may have renewed the claim after our storage call.
      await database.generationOutputBatch.deleteMany({
        where: { taskId: batch.taskId, attemptCount: batch.attemptCount, nextCheckAt: batch.nextCheckAt },
      });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "生成文件清理等待重试");
}
