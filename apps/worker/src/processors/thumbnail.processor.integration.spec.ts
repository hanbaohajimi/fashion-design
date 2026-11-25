import { prisma } from "@fashion/db";
import { THUMBNAIL_FAILURE, thumbnailJobOptions, type ThumbnailJobData } from "@fashion/shared";
import { Queue, QueueEvents, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { expect, it } from "vitest";
import { S3ThumbnailStorage } from "../storage";
import { createThumbnailProcessor, markThumbnailFailed } from "./thumbnail.processor";

it("私有原图暂时读不到时保持处理中，同一任务自动重试并交付两种可解码预览", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: `thumbnail-attempt-${suffix}@example.invalid` } });
  const completedAt = new Date();
  const storage = new S3ThumbnailStorage();
  const original = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#315f78" } }).png().toBuffer();
  const file = await prisma.fileAsset.create({ data: { ownerId: user.id, originalName: "外套.png", mimeType: "image/png",
    sha256: "b".repeat(64), sizeBytes: original.length, objectKey: `test/thumbnail-attempt/${suffix}/source`, completedAt, status: "PROCESSING" } });
  const connection = { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
  const queue = new Queue<ThumbnailJobData>(`thumbnail-attempt-${suffix}`, { connection });
  const events = new QueueEvents(queue.name, { connection });
  const keys = new Set([file.objectKey]);
  const intermediate: Array<number | undefined> = [];
  const writes: Promise<void>[] = [];
  let worker: Worker<ThumbnailJobData> | undefined;
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await storage.put(file.objectKey, original, "image/png");
    const process = createThumbnailProcessor({ database: prisma, storage: {
      get: async key => {
        if (++reads === 1) throw new Error("暂时无法读取测试存储");
        await held;
        return storage.get(key);
      },
      put: async (key, body, mime) => { keys.add(key); await storage.put(key, body, mime); },
      delete: key => storage.delete(key),
    } });
    await events.waitUntilReady();
    worker = new Worker<ThumbnailJobData>(queue.name, job => process(job.data.fileId, job.data.completedAt), { connection });
    worker.on("failed", (job, error) => {
      if (!job) return;
      intermediate.push(job.finishedOn);
      writes.push(markThumbnailFailed(prisma, job, error));
    });
    const data = { fileId: file.id, completedAt: completedAt.toISOString() };
    const job = await queue.add("generate", data, thumbnailJobOptions(file.id, completedAt));
    await expect.poll(() => intermediate.length).toBe(1);
    await Promise.all(writes);
    expect(intermediate).toEqual([undefined]);
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({ status: "PROCESSING", errorMessage: null });
    release();
    await job.waitUntilFinished(events, 10_000);
    const ready = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(ready).toMatchObject({ status: "READY", width: 600, height: 800, completedAt });
    if (!ready.thumbnail256Key || !ready.thumbnail1024Key) throw new Error("缺少缩略图");
    for (const [key, height] of [[ready.thumbnail256Key, 256], [ready.thumbnail1024Key, 800]] as const) {
      expect(await sharp(await storage.get(key)).metadata()).toMatchObject({ format: "webp", height });
    }
    expect(await storage.get(file.objectKey)).toEqual(original);
    expect(reads).toBe(2);
    expect((await queue.getJob(job.id ?? ""))?.attemptsMade).toBe(2);
  } finally {
    release();
    await worker?.close();
    await Promise.all(writes);
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await Promise.all([...keys].map(key => storage.delete(key)));
    await prisma.user.delete({ where: { id: user.id } });
  }
}, 20_000);

it("真实 PNG 头可读但像素数据损坏时只尝试一次，并发布可读失败回执", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: `thumbnail-corrupt-${suffix}@example.invalid` } });
  const completedAt = new Date();
  const png = await sharp({ create: { width: 160, height: 320, channels: 3, background: "#814b5a" } }).png().toBuffer();
  const original = png.subarray(0, Math.floor(png.length / 2));
  expect(await sharp(original).metadata()).toMatchObject({ width: 160, height: 320 });
  const file = await prisma.fileAsset.create({ data: { ownerId: user.id, originalName: "损坏的小样.png", mimeType: "image/png",
    sha256: "d".repeat(64), sizeBytes: original.length, objectKey: `test/thumbnail-corrupt/${suffix}/source`, completedAt, status: "PROCESSING" } });
  const storage = new S3ThumbnailStorage();
  const connection = { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
  const queue = new Queue<ThumbnailJobData>(`thumbnail-corrupt-${suffix}`, { connection });
  const events = new QueueEvents(queue.name, { connection });
  const processThumbnail = createThumbnailProcessor({ database: prisma, storage });
  const worker = new Worker<ThumbnailJobData>(queue.name, job => processThumbnail(job.data.fileId, job.data.completedAt), { connection });
  const writes: Promise<void>[] = [];
  worker.on("failed", (job, error) => { if (job) writes.push(markThumbnailFailed(prisma, job, error)); });
  try {
    await storage.put(file.objectKey, original, "image/png");
    await events.waitUntilReady();
    const options = thumbnailJobOptions(file.id, completedAt);
    expect(options.attempts).toBeGreaterThan(1);
    const job = await queue.add("generate", { fileId: file.id, completedAt: completedAt.toISOString() }, options);
    await expect(job.waitUntilFinished(events, 10_000)).rejects.toThrow(THUMBNAIL_FAILURE.decode);
    await expect.poll(() => writes.length).toBe(1);
    await Promise.all(writes);
    expect(await queue.getJob(options.jobId)).toMatchObject({ attemptsMade: 1, failedReason: THUMBNAIL_FAILURE.decode });
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({
      status: "FAILED", completedAt, errorMessage: THUMBNAIL_FAILURE.decode, thumbnail256Key: null, thumbnail1024Key: null,
    });
  } finally {
    await worker.close();
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await storage.delete(file.objectKey);
    await prisma.user.delete({ where: { id: user.id } });
  }
}, 20_000);
