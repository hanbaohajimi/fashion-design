import { ExportAspect, ExportFormat, ExportQuality, ExportStatus } from "@fashion/db";
import { ForbiddenException } from "@nestjs/common";
import type { ProjectAccessPolicy } from "../studio/project-access.policy";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExportsService } from "./exports.service";

function exportRecord(overrides: Record<string, unknown> = {}) {
  return {
    collectionId: null,
    completedAt: null,
    createdAt: new Date("2026-07-28T08:00:00.000Z"),
    designAssetId: "asset-a",
    errorCode: null,
    errorMessage: null,
    expiresAt: null,
    fileName: null,
    format: ExportFormat.PNG,
    id: "export-a",
    maxEdge: 1_600,
    mimeType: null,
    objectKey: null,
    projectId: "project-a",
    quality: ExportQuality.STANDARD,
    sizeBytes: null,
    startedAt: null,
    status: ExportStatus.QUEUED,
    updatedAt: new Date("2026-07-28T08:00:00.000Z"),
    userId: "user-a",
    watermark: true,
    ...overrides,
  };
}

describe("ExportsService", () => {
  const database = {
    project: { findUnique: vi.fn().mockResolvedValue({ deletedAt: null, workspace: { ownerId: "user-a" } }) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    workflowOutbox: { upsert: vi.fn() },
    collection: { findUnique: vi.fn() },
    designAsset: { findUnique: vi.fn() },
    exportJob: {
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    studioDocument: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  const jobs = { enqueue: vi.fn() };
  const storage = {
    createDownloadUrl: vi.fn(),
    createUploadUrl: vi.fn(),
    delete: vi.fn(),
    head: vi.fn(),
    publicUrl: vi.fn(),
    readPrefix: vi.fn(),
  };
  const service = new ExportsService(database as never, jobs, storage);

  beforeEach(() => {
    vi.clearAllMocks();
    database.$transaction.mockImplementation(
      (operation: (tx: unknown) => unknown) => operation(database),
    );
    jobs.enqueue.mockResolvedValue(undefined);
    storage.head.mockResolvedValue({ contentLength: 1200 });
    database.exportJob.updateMany.mockResolvedValue({ count: 1 });
    database.user.findUnique.mockResolvedValue({ id: "user-a" });
    database.designAsset.findUnique.mockResolvedValue({
      projectId: "project-a",
      project: {
        deletedAt: null,
        workspace: { ownerId: "user-a" },
      },
    });
    database.collection.findUnique.mockResolvedValue({
      projectId: "project-a",
      project: {
        deletedAt: null,
        workspace: { ownerId: "user-a" },
      },
    });
    database.studioDocument.findFirst.mockResolvedValue({ id: "brand-r1" });
    database.$queryRaw.mockResolvedValue([{
      projectName: "秋冬项目", collectionName: "羊毛外套", heroProjectId: "project-a",
      palette: [{ hex: "#112233" }, { hex: "invalid" }],
      looks: [{ projectId: "project-a", assetId: "asset-a", url: "s3://private/asset-a", ordinal: 1, garmentTypeLabel: "外套" }],
    }]);
    database.exportJob.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        exportRecord({
          designAssetId: null,
          ...data,
          id: "export-a",
          createdAt: new Date("2026-07-28T08:00:00.000Z"),
        }),
    );
  });

  it("导出能力不再包含套餐或水印限制", async () => {
    await expect(service.capabilities("user-a")).resolves.toEqual({
      downloadLinkHours: 24,
    });
  });

  it.each(["冬季样衣-lookbook.pdf", "冬季样衣-lookbook-20261124T023000Z-a12cda22.pdf"])(
    "系列更名后仍按完成时记录的文件名交付 PDF：%s", async fileName => {
      const objectKey = "temporary/exports/lookbooks/old.pdf";
      database.collection.findUnique.mockResolvedValue({ name: "春夏成衣新系列" });
      database.exportJob.findUnique.mockResolvedValue(exportRecord({ collectionId: "series", designAssetId: null,
        format: ExportFormat.PDF, quality: ExportQuality.STANDARD, status: ExportStatus.SUCCEEDED,
        fileName, objectKey, sizeBytes: 1200, expiresAt: new Date(Date.now() + 120_000) }));
      storage.createDownloadUrl.mockResolvedValue("https://example.invalid/old.pdf");
      expect((await service.get("user-a", "export-a")).fileName).toBe(fileName);
      await expect(service.downloadUrl("user-a", "export-a")).resolves.toBe("https://example.invalid/old.pdf");
      expect(storage.createDownloadUrl).toHaveBeenCalledExactlyOnceWith(objectKey, 60, fileName);
      expect(database.collection.findUnique).not.toHaveBeenCalled();
    },
  );

  it("后台尚未清理时，历史列表仍按实际期限展示已过期导出", async () => {
    database.exportJob.findMany.mockResolvedValue([
      exportRecord({ id: "expired", status: ExportStatus.SUCCEEDED, expiresAt: new Date(Date.now() - 1_000) }),
      exportRecord({ id: "available", status: ExportStatus.SUCCEEDED, expiresAt: new Date(Date.now() + 60_000), objectKey: "a.png", fileName: "a.png" }),
      exportRecord({ id: "failed", status: ExportStatus.FAILED, expiresAt: new Date(0) }),
    ]);
    database.exportJob.count.mockResolvedValue(3);
    const result = await service.list("user-a", {
      projectId: "project-a", sourceType: "asset", sourceId: "asset-a", page: 1, limit: 20,
    });
    expect(result.items.map((item) => item.status)).toEqual(["expired", "succeeded", "failed"]);
    expect(database.exportJob.update).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("persists dispatch before attempting Redis and remains queued when Redis is unavailable", async () => {
    jobs.enqueue.mockRejectedValueOnce(new Error("Redis offline"));
    const result = await service.create("user-a", {
      sourceType: "asset",
      assetId: "asset-a",
      format: "png",
      quality: "standard",
    });
    expect(result.status).toBe("queued");
    expect(database.workflowOutbox.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ eventType: "export.dispatch" }),
      }),
    );
    expect(
      database.workflowOutbox.upsert.mock.invocationCallOrder[0],
    ).toBeLessThan(jobs.enqueue.mock.invocationCallOrder[0] ?? 0);
  });

  it("replays one request key and rejects different parameters", async () => {
    database.exportJob.findUnique.mockResolvedValueOnce(null);
    const input = {
      sourceType: "asset",
      assetId: "asset-a",
      format: "png",
      quality: "standard",
    } as const;
    await service.create("user-a", input, "request-key");
    const created = database.exportJob.create.mock.calls[0]?.[0].data;
    database.exportJob.findUnique.mockResolvedValue(exportRecord(created));
    await service.create("user-a", input, "request-key");
    expect(database.exportJob.create).toHaveBeenCalledTimes(1);
    await expect(
      service.create("user-a", { ...input, format: "jpg" }, "request-key"),
    ).rejects.toThrow("该导出编号已用于不同参数");
  });

  it("标准单图统一使用标准尺寸且不加水印", async () => {
    const result = await service.create("user-a", {
      assetId: "asset-a",
      format: "png",
      quality: "standard",
      sourceType: "asset",
    });

    expect(result).toMatchObject({
      format: "png",
      maxEdge: 2_048,
      status: "queued",
    });
    expect(result).not.toHaveProperty("watermark");
    expect(database.exportJob.create).toHaveBeenCalledWith({
      omit: { lookbookSnapshot: true },
      data: expect.objectContaining({
        designAssetId: "asset-a",
        maxEdge: 2_048,
        watermark: false,
      }),
    });
    expect(jobs.enqueue).toHaveBeenCalledWith("export-a");
  });

  it("所有用户均可导出原图高清且不加水印", async () => {
    const result = await service.create("user-a", {
      assetId: "asset-a",
      format: "jpg",
      quality: "high",
      sourceType: "asset",
    });

    expect(result).toMatchObject({
      format: "jpg",
      maxEdge: null,
      quality: "high",
    });
    expect(database.exportJob.create).toHaveBeenCalledWith({
      omit: { lookbookSnapshot: true },
      data: expect.objectContaining({ maxEdge: null, watermark: false }),
    });
  });

  it("保存单图固定比例并让历史回执携带同一规格", async () => {
    const result = await service.create("user-a", {
      assetId: "asset-a",
      aspect: "square",
      format: "png",
      quality: "standard",
      sourceType: "asset",
    });

    expect(result).toMatchObject({ aspect: "square" });
    expect(database.exportJob.create).toHaveBeenCalledWith({
      omit: { lookbookSnapshot: true },
      data: expect.objectContaining({ aspect: ExportAspect.SQUARE }),
    });
  });


  it("系列 PDF 统一不加水印", async () => {
    database.exportJob.create.mockResolvedValueOnce(exportRecord({ designAssetId: null, collectionId: "collection-a",
      format: ExportFormat.PDF, maxEdge: 2_048, lookbookVersion: { collectionName: "羊毛外套", lookCount: 1 } }));
    const result = await service.create("user-a", {
      collectionId: "collection-a",
      format: "pdf",
      quality: "standard",
      sourceType: "collection",
    });

    expect(result).toMatchObject({ format: "pdf", maxEdge: 2_048, lookbookVersion: { collectionName: "羊毛外套", lookCount: 1 } });
    expect(result).not.toHaveProperty("lookbookSnapshot");
    expect(JSON.stringify(result)).not.toContain("s3://");
    expect(result).not.toHaveProperty("watermark");
    expect(database.exportJob.create).toHaveBeenCalledWith({
      omit: { lookbookSnapshot: true },
      data: expect.objectContaining({
        collectionId: "collection-a",
        lookbookSnapshot: { version: 1, projectId: "project-a", projectName: "秋冬项目", collectionId: "collection-a",
          collectionName: "羊毛外套", palette: [{ hex: "#112233", name: "" }],
          looks: [{ assetId: "asset-a", url: "s3://private/asset-a", ordinal: 1, garmentTypeLabel: "外套" }] },
        watermark: false,
      }),
    });
  });

  it("成功任务返回稳定的认证下载入口且不提前签发存储链接", async () => {
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() + 86_400_000),
        fileName: "look.png",
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
      }),
    );
    const result = await service.get("user-a", "export-a");
    expect(result.downloadUrl).toBe("/api/exports/export-a/content");
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it.each(["objectKey", "fileName", "expiresAt"])("历史回执缺 %s 时可重新导出并保留已有文件", async (field) => {
    const row = exportRecord({ status: ExportStatus.SUCCEEDED, objectKey: "a.png", fileName: "a.png",
      expiresAt: new Date(Date.now() + 60_000), [field]: null });
    database.exportJob.findUnique.mockResolvedValue(row);
    database.exportJob.findMany.mockResolvedValue([row]);
    database.exportJob.count.mockResolvedValue(1);
    const query = { projectId: "project-a", sourceType: "asset" as const, sourceId: "asset-a", page: 1, limit: 10 };
    const unavailable = { status: "expired", error: { code: "EXPORT_FILE_UNAVAILABLE" } };
    await expect(service.list("user-a", query)).resolves.toMatchObject({ items: [unavailable] });
    await expect(service.get("user-a", "export-a")).resolves.toMatchObject({ ...unavailable, downloadUrl: null, retryAllowed: true });
    await expect(service.downloadUrl("user-a", "export-a")).rejects.toMatchObject({ status: 410, response: { code: "EXPORT_FILE_UNAVAILABLE" } });
    expect(storage.head).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(database.exportJob.updateMany).not.toHaveBeenCalled();
  });

  it("保留期仍为24小时，每次下载仅签发最多60秒的存储地址", async () => {
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() + 86_400_000),
        fileName: "look.png",
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
      }),
    );
    storage.createDownloadUrl.mockResolvedValue(
      "https://download.test/short-signature",
    );
    await expect(service.downloadUrl("user-a", "export-a")).resolves.toBe(
      "https://download.test/short-signature",
    );
    expect(storage.createDownloadUrl).toHaveBeenCalledWith(
      "temporary/exports/user-a/export-a.png",
      60,
      "look.png",
    );
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() + 5_000),
        fileName: "look.png",
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
      }),
    );
    await service.downloadUrl("user-a", "export-a");
    const seconds = storage.createDownloadUrl.mock.calls[1]?.[1];
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(5);
  });

  it("已取得的认证入口在成员撤销后不能签出新下载地址", async () => {
    const access = { require: vi.fn().mockResolvedValue({}) };
    const team = new ExportsService(
      database as never,
      jobs,
      storage,
      access as unknown as ProjectAccessPolicy,
    );
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() + 86_400_000),
        fileName: "look.png",
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
      }),
    );
    expect((await team.get("member", "export-a")).downloadUrl).toBe(
      "/api/exports/export-a/content",
    );
    access.require.mockRejectedValue(new ForbiddenException("member revoked"));
    await expect(team.downloadUrl("member", "export-a")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(access.require).toHaveBeenLastCalledWith(
      "member",
      "project-a",
    );
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    expect(storage.head).not.toHaveBeenCalled();
  });

  it.each(["missing", "empty", "truncated"])("对象%s时拒绝签名，按原文件标记可重新导出", async (kind) => {
    const expiresAt = new Date(Date.now() + 60_000);
    const objectKey = "temporary/exports/a.png";
    database.exportJob.findUnique.mockResolvedValue(exportRecord({
      status: ExportStatus.SUCCEEDED, objectKey, fileName: "a.png", expiresAt, sizeBytes: 1200,
    }));
    if (kind === "missing") storage.head.mockRejectedValueOnce(Object.assign(new Error(), { name: "NotFound" }));
    else storage.head.mockResolvedValueOnce({ contentLength: kind === "empty" ? 0 : 42 });
    await expect(service.downloadUrl("user-a", "export-a")).rejects.toMatchObject({
      status: 410, response: { code: "EXPORT_FILE_UNAVAILABLE" },
    });
    expect(database.exportJob.updateMany).toHaveBeenCalledWith({
      where: { id: "export-a", projectId: "project-a", status: "SUCCEEDED", expiresAt, objectKey },
      data: expect.objectContaining({ status: "EXPIRED", errorCode: "EXPORT_FILE_UNAVAILABLE" }),
    });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("对象核验期间撤销访问权时不签发临时下载地址", async () => {
    const requireProject = vi.fn().mockResolvedValueOnce({}).mockRejectedValue(new ForbiddenException());
    const checked = new ExportsService(database as never, jobs, storage,
      { require: requireProject } as unknown as ProjectAccessPolicy);
    database.exportJob.findUnique.mockResolvedValue(exportRecord({
      status: ExportStatus.SUCCEEDED, objectKey: "a.png", fileName: "a.png", expiresAt: new Date(Date.now() + 60_000),
    }));
    await expect(checked.downloadUrl("owner", "export-a")).rejects.toMatchObject({ status: 403 });
    expect(storage.head).toHaveBeenCalledOnce();
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it.each(["read", "sign"])("存储%s暂时不可用时保留任务，重试可使用原记录", async (stage) => {
    database.exportJob.findUnique.mockResolvedValue(exportRecord({
      status: ExportStatus.SUCCEEDED, objectKey: "a.png", fileName: "a.png", expiresAt: new Date(Date.now() + 60_000),
    }));
    (stage === "read" ? storage.head : storage.createDownloadUrl).mockRejectedValueOnce(new Error("temporary"));
    await expect(service.downloadUrl("user-a", "export-a")).rejects.toMatchObject({
      status: 503, response: { code: "EXPORT_STORAGE_UNAVAILABLE" },
    });
    storage.createDownloadUrl.mockResolvedValue("https://download.test/original");
    await expect(service.downloadUrl("user-a", "export-a")).resolves.toBe("https://download.test/original");
    expect(database.exportJob.updateMany).not.toHaveBeenCalled();
  });

  it("对象核验期间到期时不签发越过保留期的下载地址", async () => {
    vi.useFakeTimers();
    try {
      const expiresAt = new Date(Date.now() + 3000);
      database.exportJob.findUnique.mockResolvedValue(exportRecord({
        status: ExportStatus.SUCCEEDED, objectKey: "a.png", fileName: "a.png", expiresAt,
      }));
      storage.head.mockImplementationOnce(async () => { vi.setSystemTime(expiresAt); return { contentLength: 1200 }; });
      await expect(service.downloadUrl("user-a", "export-a")).rejects.toMatchObject({ status: 410, response: { code: "EXPORT_EXPIRED" } });
      expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("未就绪或已过期的下载入口不会签名", async () => {
    database.exportJob.findUnique.mockResolvedValue(exportRecord());
    await expect(
      service.downloadUrl("user-a", "export-a"),
    ).rejects.toMatchObject({ status: 409 });
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() - 1_000),
        status: ExportStatus.SUCCEEDED,
        objectKey: "temporary/export-a.png",
        fileName: "look.png",
      }),
    );
    await expect(
      service.downloadUrl("user-a", "export-a"),
    ).rejects.toMatchObject({ status: 410 });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it("过期后不再签名并允许重新请求", async () => {
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        expiresAt: new Date(Date.now() - 1_000),
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
      }),
    );
    const result = await service.get("user-a", "export-a");

    expect(result).toMatchObject({
      downloadUrl: null,
      retryAllowed: true,
      status: "expired",
    });
    expect(database.exportJob.updateMany).toHaveBeenCalledWith({
      where: { id: "export-a", status: "SUCCEEDED", expiresAt: expect.any(Date), objectKey: "temporary/exports/user-a/export-a.png" },
      data: { status: "EXPIRED" },
    });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });
});
