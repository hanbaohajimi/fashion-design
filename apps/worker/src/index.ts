import "./instrument";

import {
  ArkSeedanceVideo,
  createAiRuntimeFromEnv,
  createAmuxClaudeClientFromEnv,
  amuxClaudeClientConfigFromEnv,
  visualSummaryJobId,
} from "@fashion/ai";
import { prisma } from "@fashion/db";
import {
  FITTING_ROOM_ORBIT_QUEUE,
  type FittingOrbitJob,
  COLLECTION_SIMILARITY_QUEUE_NAME,
  EXPORT_QUEUE_NAME,
  GENERATION_QUEUE_NAME,
  PLATFORM_NAME,
  THUMBNAIL_QUEUE_NAME,
  VISUAL_SUMMARY_QUEUE_NAME,
  VISUAL_SUMMARY_SCHEMA_VERSION,
  type CollectionSimilarityJobData,
  collectionSimilarityJobOptions,
  type ExportJobData,
  type GenerationJobData,
  type ThumbnailJobData,
  type VisualSummaryJobData,
  type VisualSummarySource,
} from "@fashion/shared";
import { Queue, Worker } from "bullmq";

import { ClipImageEmbedder } from "./clip-embedder";
import {
  createCollectionSimilarityProcessor,
  markCollectionSimilarityFailed,
} from "./processors/collection-similarity.processor";
import { createGenerationProcessor } from "./processors/generation.processor";
import { sweepGenerationOutputs } from "./processors/generation-output-cleanup";
import { createImageEditCleanupProcessor } from "./processors/image-edit-cleanup.processor";
import {
  IMAGE_EDIT_CLEANUP_QUEUE,
  createImageEditCleanupJobs,
  type ImageEditCleanupJobData,
} from "./queues/image-edit-cleanup.queue";
import { createImageTransformProcessor } from "./processors/image-transform.processor";
import { IMAGE_TRANSFORM_QUEUE, type ImageTransformJob } from "@fashion/shared";
import {
  cleanupExport,
  cleanupExpiredExports,
  createExportProcessor,
  validateExportFont,
  markExportFailed,
} from "./processors/export.processor";
import { bindLegacyThumbnailJob, createThumbnailProcessor, markThumbnailFailed } from "./processors/thumbnail.processor";
import { createVisualSummaryProcessor } from "./processors/visual-summary.processor";
import { createFittingRoomProcessor } from "./processors/fitting-room.processor";
import { S3ThumbnailStorage } from "./storage";
import { AmuxClaudeContentModerationService } from "./content-moderation.service";
import { captureWorkerException, flushWorkerSentry } from "./sentry.config";
import { createWorkerShutdown } from "./worker-shutdown";

function redisConnection() {
  return { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
}

const storage = new S3ThumbnailStorage();
const imageEditCleanupQueue = new Queue<ImageEditCleanupJobData>(IMAGE_EDIT_CLEANUP_QUEUE, { connection: redisConnection() });
const imageEditCleanupWorker = new Worker<ImageEditCleanupJobData>(IMAGE_EDIT_CLEANUP_QUEUE,
  createImageEditCleanupProcessor({ database: prisma, storage }),
  { connection: redisConnection(), concurrency: 1, lockDuration: 30_000, maxStalledCount: 2 });
imageEditCleanupWorker.on("error", (error) => captureWorkerException(error, { phase: "failed", queue: IMAGE_EDIT_CLEANUP_QUEUE }));
imageEditCleanupWorker.on("failed", (_job, error) => captureWorkerException(error, { phase: "failed", queue: IMAGE_EDIT_CLEANUP_QUEUE }));
imageEditCleanupQueue.on("error", (error) => captureWorkerException(error, { phase: "failed", queue: IMAGE_EDIT_CLEANUP_QUEUE }));
const imageTransformWorker = new Worker<ImageTransformJob>(IMAGE_TRANSFORM_QUEUE, createImageTransformProcessor(prisma, storage), { connection: redisConnection(), concurrency: 2 });
imageTransformWorker.on("error", (error) => captureWorkerException(error, { phase: "failed", queue: IMAGE_TRANSFORM_QUEUE }));
const amuxClaude = createAmuxClaudeClientFromEnv();
const fittingQueue = new Queue<FittingOrbitJob>(FITTING_ROOM_ORBIT_QUEUE, { connection: redisConnection() });
const processFittingRoom = createFittingRoomProcessor(prisma, storage, new ArkSeedanceVideo(), amuxClaude, fittingQueue);
const fittingWorker = new Worker<FittingOrbitJob>(FITTING_ROOM_ORBIT_QUEUE,
  job => processFittingRoom(job.data),
  { connection: redisConnection(), concurrency: 2, lockDuration: 60_000, maxStalledCount: 2 });
fittingWorker.on("error", error => captureWorkerException(error, { phase: "failed", queue: FITTING_ROOM_ORBIT_QUEUE }));
fittingWorker.on("failed", (_job, error) => captureWorkerException(error, { phase: "failed", queue: FITTING_ROOM_ORBIT_QUEUE }));
fittingQueue.on("error", error => captureWorkerException(error, { phase: "failed", queue: FITTING_ROOM_ORBIT_QUEUE }));
const exportQueue = new Queue<ExportJobData>(EXPORT_QUEUE_NAME, {
  connection: redisConnection(),
});
const processExport = createExportProcessor({
  database: prisma,
  storage,
});
const visualSummaryQueue = new Queue<VisualSummaryJobData>(VISUAL_SUMMARY_QUEUE_NAME, {
  connection: redisConnection(),
});
const visualSummaryJobs = {
  async enqueue(source: VisualSummarySource) {
    const data: VisualSummaryJobData = { source, model: amuxClaudeClientConfigFromEnv().model,
      schemaVersion: VISUAL_SUMMARY_SCHEMA_VERSION };
    await visualSummaryQueue.add("describe", data, {
      attempts: 3, backoff: { type: "exponential", delay: 2_000 },
      jobId: visualSummaryJobId(data),
      removeOnComplete: { age: 7 * 24 * 60 * 60 },
      removeOnFail: { age: 30 * 24 * 60 * 60 },
    });
  },
};
const processVisualSummary = createVisualSummaryProcessor({ database: prisma, storage, client: amuxClaude });
const processThumbnail = createThumbnailProcessor({
  database: prisma,
  storage,
  visualSummaryJobs,
});
const collectionSimilarityQueue = new Queue<CollectionSimilarityJobData>(
  COLLECTION_SIMILARITY_QUEUE_NAME,
  { connection: redisConnection() },
);
const processCollectionSimilarity = createCollectionSimilarityProcessor({
  database: prisma,
  embedder: new ClipImageEmbedder(storage),
});
const processGeneration = createGenerationProcessor({
  ai: createAiRuntimeFromEnv(),
  database: prisma,
  moderator: new AmuxClaudeContentModerationService(amuxClaude),
  storage,
  imageInputCleanup: createImageEditCleanupJobs(imageEditCleanupQueue),
  visualSummaryJobs,
  similarityJobs: {
    async enqueue(collectionId, designAssetId) {
      const data = { collectionId, designAssetId };
      await collectionSimilarityQueue.add(
        "analyze-collection",
        data,
        collectionSimilarityJobOptions(data),
      );
    },
  },
});
const thumbnailWorker = new Worker<ThumbnailJobData>(
  THUMBNAIL_QUEUE_NAME,
  async (job) => {
    const completedAt = job.data.completedAt ?? await bindLegacyThumbnailJob(prisma, job);
    if (completedAt) await processThumbnail(job.data.fileId, completedAt);
  },
  {
    concurrency: 2,
    connection: redisConnection(),
  },
);
const visualSummaryWorker = new Worker<VisualSummaryJobData>(VISUAL_SUMMARY_QUEUE_NAME,
  async (job) => processVisualSummary(job.data),
  { concurrency: 2, connection: redisConnection(), lockDuration: 120_000, maxStalledCount: 1 });
const generationWorker = new Worker<GenerationJobData>(
  GENERATION_QUEUE_NAME,
  async (job, _token, signal) => processGeneration(job, signal),
  {
    concurrency: 2,
    connection: redisConnection(),
    lockDuration: 30_000,
    maxStalledCount: 1,
    stalledInterval: 30_000,
  },
);
const collectionSimilarityWorker = new Worker<CollectionSimilarityJobData>(
  COLLECTION_SIMILARITY_QUEUE_NAME,
  async (job) => processCollectionSimilarity(job.data),
  {
    concurrency: 1,
    connection: redisConnection(),
    lockDuration: 120_000,
    maxStalledCount: 1,
  },
);
const exportWorker = new Worker<ExportJobData>(
  EXPORT_QUEUE_NAME,
  async (job) => {
    if (job.data.action === "sweep") {
      await cleanupExpiredExports(prisma, storage);
      return;
    }
    if (job.data.action === "cleanup") {
      await cleanupExport(
        prisma,
        storage,
        job.data.exportId,
        job.data.objectKey,
      );
      return;
    }
    const willRetry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    const result = await processExport(job.data.exportId, { willRetry });
    await exportQueue.add(
      "cleanup",
      {
        action: "cleanup",
        exportId: job.data.exportId,
        objectKey: result.objectKey,
      },
      {
        delay: Math.max(result.expiresAt.getTime() - Date.now(), 0),
        attempts: 10,
        backoff: { delay: 60_000, type: "exponential" },
        jobId: `cleanup-${job.data.exportId}`,
        removeOnComplete: true,
        removeOnFail: { age: 30 * 24 * 60 * 60 },
      },
    );
  },
  {
    concurrency: 1,
    connection: redisConnection(),
    lockDuration: 120_000,
    maxStalledCount: 1,
  },
);
let outputSweepTimer: ReturnType<typeof setInterval> | undefined;
let outputSweepFlight: Promise<void> | undefined;
function checkGenerationOutputs() {
  outputSweepFlight ??= sweepGenerationOutputs(prisma, storage).catch((error: unknown) => {
    console.error("生成文件清理等待重试", error);
    captureWorkerException(error, { phase: "failed", queue: "generation" });
  }).finally(() => { outputSweepFlight = undefined; });
}
async function start(): Promise<void> {
  validateExportFont();
  outputSweepTimer = setInterval(checkGenerationOutputs, 15_000);
  outputSweepTimer.unref();
  checkGenerationOutputs();
  await fittingQueue.add("recover", { recover: true }, {
    repeat: { every: 5_000, key: "fitting-room-recovery" },
    removeOnComplete: true, removeOnFail: true,
  });
  await exportQueue.add(
    "sweep",
    { action: "sweep" },
    {
      jobId: "export-expiry-sweep",
      removeOnComplete: true,
      removeOnFail: { age: 30 * 24 * 60 * 60 },
      repeat: { every: 60 * 60 * 1_000 },
    },
  );
  await Promise.all([
    thumbnailWorker.waitUntilReady(),
    fittingWorker.waitUntilReady(),
    imageTransformWorker.waitUntilReady(),
    imageEditCleanupWorker.waitUntilReady(),
    visualSummaryWorker.waitUntilReady(),
    generationWorker.waitUntilReady(),
    collectionSimilarityWorker.waitUntilReady(),
    exportWorker.waitUntilReady(),
  ]);
  console.log(
    `${PLATFORM_NAME} Worker 已连接 Redis，生成、缩略图、图像变换、试衣间转台与视觉摘要并发数为 2，系列参考相似度、临时导出与图片编辑清理并发数为 1。`,
  );
}

const pendingFailureWrites = new Set<Promise<void>>();
function trackFailureWrite(write: Promise<void>): void {
  pendingFailureWrites.add(write);
  void write.finally(() => pendingFailureWrites.delete(write));
}

const closeResources = createWorkerShutdown(
  [imageTransformWorker, imageEditCleanupWorker, generationWorker, collectionSimilarityWorker,
    exportWorker, thumbnailWorker, fittingWorker, visualSummaryWorker, {
      async close() { clearInterval(outputSweepTimer); await outputSweepFlight; },
    }],
  [imageEditCleanupQueue, exportQueue, collectionSimilarityQueue, fittingQueue, visualSummaryQueue],
  async () => {
    try {
      await Promise.all(pendingFailureWrites);
      await prisma.$disconnect();
    } finally {
      await flushWorkerSentry();
    }
  },
);

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  console.log(`收到 ${signal}，正在关闭 Worker。`);
  try {
    await closeResources();
  } catch (error) {
    console.error("关闭 Worker 失败：", error);
    process.exit(1);
  }
  process.exit(0);
}

thumbnailWorker.on("failed", (job, error) => {
  console.error(`缩略图任务 ${job?.id ?? "unknown"} 失败：`, error);
  captureWorkerException(error, { phase: "failed", queue: "thumbnail" });
  if (job) trackFailureWrite(markThumbnailFailed(prisma, job, error).catch(cause => {
    captureWorkerException(cause, { phase: "fallback", queue: "thumbnail" });
  }));
});
visualSummaryWorker.on("failed", (job, error) => {
  console.error(`视觉摘要任务 ${job?.id ?? "unknown"} 失败：`, error);
  captureWorkerException(error, { phase: "failed", queue: "visual-summary" });
});
generationWorker.on("failed", (job, error) => {
  console.error(`生成任务 ${job?.id ?? "unknown"} 失败：`, error);
  captureWorkerException(error, { phase: "failed", queue: "generation" });
});
collectionSimilarityWorker.on("failed", (job, error) => {
  console.error(`系列参考相似度任务 ${job?.id ?? "unknown"} 失败：`, error);
  captureWorkerException(error, {
    phase: "failed",
    queue: "collection-similarity",
  });
  if (job) {
    trackFailureWrite(markCollectionSimilarityFailed(prisma, job).catch(
      (fallbackError) => {
        console.error("系列参考相似度失败状态写入失败：", fallbackError);
        captureWorkerException(fallbackError, {
          phase: "fallback",
          queue: "collection-similarity",
        });
      },
    ));
  }
});
exportWorker.on("failed", (job, error) => {
  console.error(`导出任务 ${job?.id ?? "unknown"} 失败：`, error);
  captureWorkerException(error, { phase: "failed", queue: "export" });
  if (
    job?.data.action === "render" &&
    job.attemptsMade >= (job.opts.attempts ?? 1)
  ) {
    trackFailureWrite(markExportFailed(prisma, job.data.exportId, error.message).catch(
      (fallbackError) => {
        console.error("导出任务最终失败状态写入失败：", fallbackError);
        captureWorkerException(fallbackError, {
          phase: "fallback",
          queue: "export",
        });
      },
    ));
  }
});

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void start().catch(async (error: unknown) => {
  console.error("Worker 启动失败：无法连接 Redis 或对象存储配置无效。", error);
  captureWorkerException(error, { phase: "bootstrap", queue: "worker" });
  process.exitCode = 1;
  await closeResources().catch((closeError: unknown) => console.error("关闭 Worker 失败：", closeError));
});
