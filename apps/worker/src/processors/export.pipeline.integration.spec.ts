import {
  DesignAssetOperation,
  ExportFormat,
  ExportQuality,
  ExportStatus,
  SimilarityAnalysisStatus,
  prisma,
} from "@fashion/db";
import { EXPORT_RETENTION_MS } from "@fashion/shared";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupExport, createExportProcessor } from "./export.processor";
import { S3ThumbnailStorage } from "../storage";

describe("真实对象存储导出流水线", () => {
  const suffix = randomUUID();
  const userId = `export-user-${suffix}`;
  const projectId = `export-project-${suffix}`;
  const assetId = `export-asset-${suffix}`;
  const collectionId = `export-collection-${suffix}`;
  const sourceKey = `thumbnails/export-tests/${suffix}/source.png`;
  let storage: S3ThumbnailStorage;

  async function frozenJob() {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, wsId: true } });
    const asset = await prisma.designAsset.create({ data: { projectId, rootAssetId: assetId, operation: "GENERATED", url: `s3://${sourceKey}` } });
    const series = await prisma.collection.create({ data: { name: "Frozen Series", projectId, heroAssetId: asset.id,
      looks: { create: { ordinal: 1, isHero: true, designAssetId: asset.id, garmentTypeLabel: "Wool coat" } } } });
    const job = await prisma.exportJob.create({ data: { collectionId: series.id, projectId, userId, format: "PDF", quality: "STANDARD", watermark: false,
      lookbookSnapshot: { version: 1, collectionId: series.id, collectionName: series.name, projectName: project.name, projectId,
        palette: [], looks: [{ ordinal: 1, garmentTypeLabel: "Wool coat", assetId: asset.id, url: asset.url }] } } });
    return { asset, series, job, project };
  }

  beforeAll(async () => {
    process.env.S3_ENDPOINT ??= "http://127.0.0.1:9000";
    process.env.S3_REGION ??= "us-east-1";
    process.env.S3_BUCKET ??= "fashion-assets";
    process.env.S3_ACCESS_KEY_ID ??= "fashion_minio";
    process.env.S3_SECRET_ACCESS_KEY ??= "fashion_minio_dev_secret";
    process.env.S3_FORCE_PATH_STYLE ??= "true";
    storage = new S3ThumbnailStorage();

    const source = await sharp({
      create: {
        background: "#c8bca8",
        channels: 3,
        height: 1_800,
        width: 2_400,
      },
    })
      .png()
      .toBuffer();
    await storage.put(sourceKey, source, "image/png");

    await prisma.user.create({
      data: {
        email: `export-${suffix}@example.com`,
        id: userId,
        ownedWorkspaces: {
          create: {
            name: "Export Test",
            projects: {
              create: {
                id: projectId,
                name: "Export Project",
                designAssets: {
                  create: {
                    id: assetId,
                    operation: DesignAssetOperation.GENERATED,
                    rootAssetId: assetId,
                    url: `s3://${sourceKey}`,
                    width: 2_400,
                    height: 1_800,
                  },
                },
              },
            },
          },
        },
      },
    });
    await prisma.collection.create({
      data: {
        dna: {
          create: {
            fabrics: ["wool"],
            moodWords: ["quiet"],
            palette: [
              { hex: "#24313A", name: "Ink" },
              { hex: "#D8C9B4", name: "Sand" },
            ],
            referenceFileIds: [],
            silhouettes: ["cocoon"],
          },
        },
        heroAssetId: assetId,
        id: collectionId,
        looks: {
          create: {
            analysisStatus: SimilarityAnalysisStatus.READY,
            designAssetId: assetId,
            isHero: true,
            ordinal: 1,
          },
        },
        name: "静谧结构 / Quiet Structure",
        projectId,
      },
    });
  });

  afterAll(async () => {
    const jobs = await prisma.exportJob.findMany({
      where: { userId },
      select: { objectKey: true },
    });
    await Promise.all(
      jobs.flatMap((job) =>
        job.objectKey ? [storage.delete(job.objectKey)] : [],
      ),
    );
    await storage.delete(sourceKey);
    await prisma.user.delete({ where: { id: userId } });
  });

  it("在真实 S3 兼容存储中生成 PNG、JPG、PDF 并可重新读取", async () => {
    const processExport = createExportProcessor({
      database: prisma,
      storage,
    });
    const requests = [
      {
        designAssetId: assetId,
        format: ExportFormat.PNG,
        maxEdge: 1_600,
        quality: ExportQuality.STANDARD,
        watermark: false,
      },
      {
        designAssetId: assetId,
        format: ExportFormat.JPG,
        maxEdge: null,
        quality: ExportQuality.HIGH,
        watermark: false,
      },
      {
        collectionId,
        format: ExportFormat.PDF,
        maxEdge: 1_600,
        quality: ExportQuality.STANDARD,
        watermark: false,
      },
    ] as const;
    const created = await Promise.all(
      requests.map((request) =>
        prisma.exportJob.create({
          data: {
            ...request,
            projectId,
            status: ExportStatus.QUEUED,
            userId,
          },
        }),
      ),
    );

    const results = [];
    for (const exportJob of created) {
      results.push(await processExport(exportJob.id));
    }
    const [png, jpg, pdf] = await Promise.all(
      results.map((result) => storage.get(result.objectKey)),
    );
    if (!png || !jpg || !pdf) {
      throw new Error("三种导出格式未全部生成");
    }

    expect(await sharp(png).metadata()).toMatchObject({
      format: "png",
      width: 1_600,
    });
    expect(await sharp(jpg).metadata()).toMatchObject({
      format: "jpeg",
      width: 2_400,
    });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    if (process.env.TRIAL_E2E === "1") {
      const directory = resolve("../../output/trial-runtime");
      await mkdir(directory, { recursive: true });
      await writeFile(resolve(directory, "lookbook.pdf"), pdf);
    }

    for (const [index, exportJob] of created.entries()) {
      await cleanupExport(
        prisma,
        storage,
        exportJob.id,
        results[index]?.objectKey,
        new Date(Date.now() + 25 * 60 * 60 * 1_000),
      );
    }
    expect(
      await prisma.exportJob.count({
        where: { id: { in: created.map((job) => job.id) }, objectKey: null },
      }),
    ).toBe(3);
  });

  it("一次暂存失败后同编号恢复并交付原文件；重复投递不再次渲染", async () => {
    const job = await prisma.exportJob.create({ data: {
      userId, projectId, designAssetId: assetId, format: "PNG", quality: "STANDARD", maxEdge: 256, watermark: false,
    } });
    const put = vi.spyOn(storage, "putTemporary").mockRejectedValueOnce(new Error("模拟临时连接中断"));
    try {
      const process = createExportProcessor({ database: prisma, storage });
      await expect(process(job.id, { willRetry: true })).rejects.toThrow("模拟临时连接中断");
      await expect(prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).resolves.toMatchObject({
        status: "QUEUED", completedAt: null, objectKey: null, errorCode: null,
      });
      const result = await process(job.id);
      await expect(sharp(await storage.get(result.objectKey)).metadata()).resolves.toMatchObject({ format: "png", width: 256 });
      await expect(process(job.id)).resolves.toEqual(result);
      expect(put).toHaveBeenCalledTimes(2);

      const failed = await prisma.exportJob.create({ data: {
        userId, projectId, designAssetId: assetId, format: "PNG", quality: "STANDARD", watermark: false,
        status: "FAILED", completedAt: new Date(), errorCode: "EXPORT_TIMEOUT",
      } });
      await expect(process(failed.id)).rejects.toMatchObject({ code: "EXPORT_LEASE_UNAVAILABLE" });
      expect(put).toHaveBeenCalledTimes(2);
    } finally { put.mockRestore(); }
  });

  it("同一系列更名后分别保存两次 Lookbook，重放旧任务仍取得旧文件名与原始字节", async () => {
    const previous = await prisma.collection.findUniqueOrThrow({ where: { id: collectionId }, select: { name: true } });
    const processor = createExportProcessor({ database: prisma, storage });
    const make = async () => {
      const job = await prisma.exportJob.create({ data: {
        collectionId, projectId, userId, format: "PDF", quality: "STANDARD", watermark: false,
      } });
      const receipt = await processor(job.id);
      const saved = await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } });
      return { job, receipt, saved, bytes: await storage.get(receipt.objectKey) };
    };
    try {
      await prisma.collection.update({ where: { id: collectionId }, data: { name: "候鸟秋冬" } });
      const old = await make();
      await prisma.collection.update({ where: { id: collectionId }, data: { name: "候鸟春夏" } });
      const next = await make();
      expect(old.saved.fileName).toMatch(/^候鸟秋冬-lookbook-/u);
      expect(next.saved.fileName).toMatch(/^候鸟春夏-lookbook-/u);
      for (const { job, saved } of [old, next]) {
        const fingerprint = createHash("sha256").update(job.id).digest("hex").slice(0, 8);
        const utc = job.createdAt.toISOString().slice(0, 19).replace(/[-:]/gu, "") + "Z";
        expect(saved.fileName?.endsWith(`-${utc}-${fingerprint}.pdf`)).toBe(true);
      }
      expect(old.bytes.subarray(0, 5).toString()).toBe("%PDF-");
      expect(next.bytes.equals(old.bytes)).toBe(false);
      await expect(processor(old.job.id)).resolves.toEqual(old.receipt);
      expect((await prisma.exportJob.findUniqueOrThrow({ where: { id: old.job.id } })).fileName).toBe(old.saved.fileName);
      expect(await storage.get(old.receipt.objectKey)).toEqual(old.bytes);
    } finally {
      await prisma.collection.update({ where: { id: collectionId }, data: { name: previous.name } });
    }
  });

  it("删除系列并替换资产当前图源后，已受理的快照仍读取其原始私有对象", async () => {
    const { asset, series, job } = await frozenJob();
    await prisma.collection.delete({ where: { id: series.id } });
    await prisma.designAsset.update({ where: { id: asset.id }, data: { url: `s3://unavailable/${randomUUID()}` } });
    expect(await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ collectionId: null });
    const get = vi.spyOn(storage, "get");
    try {
      const result = await createExportProcessor({ database: prisma, storage })(job.id);
      expect(get).toHaveBeenCalledExactlyOnceWith(sourceKey);
      expect(await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
        status: "SUCCEEDED", fileName: expect.stringMatching(/^Frozen Series-lookbook-/u),
      });
      expect((await storage.get(result.objectKey)).subarray(0, 5).toString()).toBe("%PDF-");
    } finally { get.mockRestore(); }
  });

  it.each(["asset", "project", "owner"] as const)("渲染完成到发布间 %s 归属或可见性改变，禁止交付并回收暂存对象", async change => {
    const { asset, job, project } = await frozenJob();
    const alternate = await prisma.project.create({ data: { wsId: project.wsId, name: "Ownership test" } });
    const stranger = await prisma.user.create({ data: { email: `snapshot-${randomUUID()}@example.invalid` } });
    let writtenKey: string | undefined;
    const renderer = createExportProcessor({ database: prisma, storage: {
      get: key => storage.get(key),
      delete: key => storage.delete(key),
      async putTemporary(key, bytes, mime) {
        await storage.putTemporary(key, bytes, mime);
        writtenKey = key;
        if (change === "asset") await prisma.designAsset.update({ where: { id: asset.id }, data: { projectId: alternate.id } });
        if (change === "project") await prisma.project.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
        if (change === "owner") await prisma.workspace.update({ where: { id: project.wsId }, data: { ownerId: stranger.id } });
      },
    } });
    try {
      await expect(renderer(job.id)).rejects.toMatchObject({ code: "EXPORT_LOOK_SOURCE_UNAVAILABLE" });
      expect(await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "FAILED", objectKey: null, fileName: null });
      if (!writtenKey) throw new Error("测试未到达暂存完成时的发布边界");
      await expect(storage.get(writtenKey)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    } finally {
      await prisma.workspace.update({ where: { id: project.wsId }, data: { ownerId: userId } });
      await prisma.project.update({ where: { id: projectId }, data: { deletedAt: null } });
      await prisma.designAsset.update({ where: { id: asset.id }, data: { projectId } });
      await prisma.project.delete({ where: { id: alternate.id } });
      await prisma.user.delete({ where: { id: stranger.id } });
      if (writtenKey) await storage.delete(writtenKey);
    }
  });

  it.each([
    [30_000, null],
    [60_000, "EXPORT_LEASE_LOST"],
    [300_000, "EXPORT_TIMEOUT"],
  ] as const)("发布真实等待款图行锁后，按推进 %i 毫秒的时钟判断交付", async (elapsed, errorCode) => {
    const { asset, job } = await frozenJob();
    const started = Date.now();
    let clock = started;
    const render = createExportProcessor({ database: prisma, storage, now: () => new Date(clock) });
    let settled: Promise<{ receipt?: Awaited<ReturnType<typeof render>>; error?: unknown }> | undefined;
    try {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM design_assets WHERE id = ${asset.id} FOR UPDATE`;
        const [holder] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        if (!holder) throw new Error("未取得持锁连接编号");
        settled = render(job.id).then(receipt => ({ receipt }), error => ({ error }));
        await expect.poll(async () => {
          const [row] = await prisma.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity WHERE ${holder.pid}::integer = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `;
          return row?.waiting;
        }, { interval: 20, timeout: 3_000 }).toBe(true);
        clock = started + elapsed;
      });
      const outcome = await settled;
      const saved = await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } });
      if (errorCode) {
        expect(outcome?.error).toMatchObject({ code: errorCode });
        expect(saved).toMatchObject({ status: "FAILED", errorCode, objectKey: null, expiresAt: null });
      } else {
        expect(saved).toMatchObject({ status: "SUCCEEDED", completedAt: new Date(clock), expiresAt: new Date(clock + EXPORT_RETENTION_MS) });
        expect(outcome?.receipt).toEqual({ objectKey: saved.objectKey, expiresAt: saved.expiresAt });
      }
    } finally {
      await settled;
    }
  });
});
