import { FileStatus, prisma } from "@fashion/db";
import { THUMBNAIL_FAILURE, thumbnailJobOptions, type ThumbnailJobData } from "@fashion/shared";
import { Queue, QueueEvents, UnrecoverableError, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { BullThumbnailJobs } from "./thumbnail-queue.service";
import { ThumbnailRecoveryService } from "./thumbnail-recovery.service";

it("从真实上传状态补回丢失的 Redis 任务，保持幂等并跳过终态和未确认上传", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: { email: `thumbnail-recovery-${suffix}@example.com` },
  });
  const queue = new Queue<ThumbnailJobData>(`thumbnail-recovery-${suffix}`, {
    connection: { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" },
  });
  const jobs = new BullThumbnailJobs();
  // Exercise the production adapter against a unique queue, never the user's queue.
  Object.assign(jobs, { queue });
  const database = {
    fileAsset: {
      findMany: (args: Parameters<typeof prisma.fileAsset.findMany>[0]) =>
        prisma.fileAsset.findMany({
          ...args,
          where: { ...args?.where, ownerId: user.id },
        }),
    },
  };
  const service = new ThumbnailRecoveryService(database as never, jobs);
  try {
    const old = new Date(Date.now() - 60_000);
    const statuses = [
      FileStatus.PROCESSING,
      FileStatus.PENDING,
      FileStatus.FAILED,
      FileStatus.READY,
    ];
    const files = await Promise.all(
      statuses.map((status, index) =>
        prisma.fileAsset.create({
          data: {
            ownerId: user.id,
            originalName: `${status}.png`,
            mimeType: "image/png",
            sizeBytes: 10,
            sha256: String(index).padStart(64, "0"),
            objectKey: `recovery-test/${suffix}/${index}`,
            status,
            completedAt: status === FileStatus.PENDING ? null : old,
          },
        }),
      ),
    );
    const file = files[0];
    if (!file) throw new Error("缺少测试上传");
    await service.run();
    await service.run();
    expect(await queue.getWaitingCount()).toBe(1);
    const jobId = thumbnailJobOptions(file.id, old).jobId;
    expect((await queue.getJob(jobId))?.data).toEqual({ fileId: file.id, completedAt: old.toISOString() });
    for (const skipped of files.slice(1))
      expect(await queue.getJob(thumbnailJobOptions(skipped.id, old).jobId)).toBeUndefined();
    await (await queue.getJob(jobId))?.remove();
    await service.run();
    expect(await queue.getWaitingCount()).toBe(1);
    await (await queue.getJob(jobId))?.remove();
    await prisma.fileAsset.update({
      where: { id: file.id },
      data: { status: FileStatus.READY },
    });
    await service.run();
    expect(await queue.getWaitingCount()).toBe(0);
    expect(await prisma.fileAsset.count({ where: { ownerId: user.id } })).toBe(
      4,
    );
  } finally {
    await service.onModuleDestroy();
    await queue.obliterate({ force: true });
    await jobs.onModuleDestroy();
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("Worker 终止回执丢失后恢复失败状态，相同上传不重派，新上传可以独立继续", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: `thumbnail-ended-${suffix}@example.invalid` } });
  const completedAt = new Date(Date.now() - 120_000);
  const file = await prisma.fileAsset.create({ data: { ownerId: user.id, originalName: "jacket.png", mimeType: "image/png",
    sizeBytes: 16, sha256: "c".repeat(64), objectKey: `recovery-test/${suffix}/source`, status: FileStatus.PROCESSING, completedAt } });
  const connection = { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
  const queue = new Queue<ThumbnailJobData>(`thumbnail-terminal-${suffix}`, { connection });
  const events = new QueueEvents(queue.name, { connection });
  const jobs = new BullThumbnailJobs();
  Object.assign(jobs, { queue });
  const service = new ThumbnailRecoveryService({ fileAsset: {
    findMany: () => prisma.fileAsset.findMany({ where: { id: file.id, status: FileStatus.PROCESSING }, select: { id: true, completedAt: true } }),
    updateMany: (args: Parameters<typeof prisma.fileAsset.updateMany>[0]) => prisma.fileAsset.updateMany(args),
  } } as never, jobs);
  let executions = 0;
  let worker: Worker<ThumbnailJobData> | undefined;
  try {
    await events.waitUntilReady();
    await service.run();
    const id = thumbnailJobOptions(file.id, completedAt).jobId;
    const initial = await queue.getJob(id);
    if (!initial) throw new Error("缺少缩略图任务");
    const historicReason = `source: bad seek in ${file.objectKey}; HEVC plugin`;
    worker = new Worker<ThumbnailJobData>(queue.name, async () => { executions++; throw new UnrecoverableError(historicReason); }, { connection });
    await expect(initial.waitUntilFinished(events, 10_000)).rejects.toThrow(historicReason);
    await worker.close();
    worker = undefined;
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({ status: "PROCESSING" });
    await service.run();
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({ status: "FAILED", errorMessage: THUMBNAIL_FAILURE.decode });
    await jobs.enqueue(file.id, completedAt);
    expect(await initial.getState()).toBe("failed");
    const next = new Date(completedAt.getTime() + 30_000);
    await prisma.fileAsset.update({ where: { id: file.id }, data: { status: "PROCESSING", completedAt: next, errorMessage: null } });
    await service.run();
    expect((await queue.getJob(thumbnailJobOptions(file.id, next).jobId))?.data).toEqual({ fileId: file.id, completedAt: next.toISOString() });
    expect(await queue.getWaitingCount()).toBe(1);
    expect(executions).toBe(1);
  } finally {
    await worker?.close();
    await events.close();
    await service.onModuleDestroy();
    await queue.obliterate({ force: true });
    await jobs.onModuleDestroy();
    await prisma.user.delete({ where: { id: user.id } });
  }
});
