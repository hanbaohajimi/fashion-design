import { prisma, type Prisma } from "@fashion/db";
import type { GenerationJobData } from "@fashion/shared";
import { DelayedError, Worker } from "bullmq";
import sharp from "sharp";
import { createGenerationProcessor } from "../../src/processors/generation.processor";
import { sweepGenerationOutputs } from "../../src/processors/generation-output-cleanup";
import { S3ThumbnailStorage } from "../../src/storage";

const [action, queueName = "", taskId = ""] = process.argv.slice(2);
if (!queueName?.startsWith("generation-output-test-") || !taskId) throw new Error("缺少隔离任务编号");

async function main() {
  const storage = new S3ThumbnailStorage();
  if (action === "sweep") {
    await sweepGenerationOutputs(prisma, storage, taskId);
    await prisma.$disconnect();
    return;
  }
  if (action !== "commit" && action !== "rollback" && action !== "resume") throw new Error("未知测试操作");

  let publicationAttempted = false;
  let readbackUnavailable = false;
  const database = {
    designAsset: prisma.designAsset, fileAsset: prisma.fileAsset, collectionLook: prisma.collectionLook,
    generationTask: prisma.generationTask, generationOutputBatch: prisma.generationOutputBatch,
    async $transaction<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>, options?: { timeout?: number; maxWait?: number }) {
      let publishing = false;
      const result = await prisma.$transaction(async tx => {
        const value = await callback(tx);
        if (value === "succeeded" && (await tx.generationTask.findUniqueOrThrow({ where: { id: taskId } })).status === "SUCCEEDED") {
          publishing = true;
          publicationAttempted = true;
          if (action === "rollback") throw new Error("发布事务在提交前断开");
        }
        return value;
      }, options);
      if (publishing) throw new Error("发布已提交，回执丢失");
      return result;
    },
    async $queryRaw<T>(...args: Parameters<typeof prisma.$queryRaw>) {
      if (publicationAttempted) {
        readbackUnavailable = true;
        throw new Error("提交结果暂时不可查询");
      }
      return prisma.$queryRaw<T>(...args);
    },
  };
  const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: "green" } }).png().toBuffer();
  const handle = { provider: "local", providerJobId: queueName, model: "recovery-fixture", taskType: "t2i" as const,
    submittedAt: new Date().toISOString() };
  const processor = createGenerationProcessor({
    ai: {
      submit: async () => {
        if (action === "resume") throw new Error("恢复流程重复提交了模型任务");
        return handle;
      },
      getStatus: async () => ({ status: "completed" }),
      getResult: async job => ({
        job, images: [1, 2].map(() => ({ url: `data:image/png;base64,${png.toString("base64")}` })),
      }),
    },
    database: action === "resume" ? prisma : database as unknown as typeof prisma,
    storage, moderator: { moderate: async () => ({ status: "approved", categories: [] }) },
  });
  const worker = new Worker<GenerationJobData>(queueName, async (job, _token, signal) => {
    if (job.data.taskId !== taskId) throw new Error("收到非测试任务");
    try {
      return await processor(job, signal);
    } catch (error) {
      if (error instanceof DelayedError && publicationAttempted && readbackUnavailable) {
        // The job is already durably delayed. The parent kills this process here.
        await worker.pause(true);
        process.send?.({ event: "lost-ack", pid: process.pid });
      }
      throw error;
    }
  }, { connection: { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" } });
  await new Promise<void>((resolve, reject) => {
    worker.on("error", reject);
    worker.on("failed", (_job, error) => reject(error));
    worker.on("completed", () => resolve());
  }).finally(() => worker.close());
  await prisma.$disconnect();
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
