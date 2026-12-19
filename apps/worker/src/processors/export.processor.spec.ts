import { ExportAspect, ExportFormat, ExportQuality, ExportStatus } from "@fashion/db";
import type { LookbookSnapshotV1 } from "@fashion/shared";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFullResolutionHeicPanel, readHeicPanel } from "../../tests/fixtures/heic-panel";

import {
  cleanupExport,
  cleanupExpiredExports,
  createExportProcessor,
} from "./export.processor";

function exportRecord(overrides: Record<string, unknown> = {}) {
  return {
    collection: null,
    collectionId: null,
    completedAt: null,
    createdAt: new Date("2026-07-28T08:00:00.000Z"),
    designAsset: { projectId: "project-a", url: "https://asset.test/look.png" },
    designAssetId: "asset-a",
    errorCode: null,
    errorMessage: null,
    expiresAt: null,
    fileName: null,
    format: ExportFormat.PNG,
    lookbookSnapshot: null,
    aspect: ExportAspect.ORIGINAL,
    id: "export-a",
    maxEdge: 1_600,
    mimeType: null,
    objectKey: null,
    projectId: "project-a",
    project: { name: "Project", deletedAt: null, workspace: { ownerId: "user-a" } },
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

describe("export processor", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const database = {
    designAsset: { count: vi.fn() },
    collection: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    workflowOutbox: {
      upsert: vi.fn().mockResolvedValue({ id: "cleanup-event" }),
      update: vi.fn(),
    },
    exportJob: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    studioDocument: { findUnique: vi.fn(), findFirst: vi.fn() },
  };
  const storage = {
    delete: vi.fn(),
    putTemporary: vi.fn(),
  };
  const source = sharp({
    create: {
      background: "#d9cab5",
      channels: 3,
      height: 1_800,
      width: 2_400,
    },
  })
    .png()
    .toBuffer();

  beforeEach(() => {
    vi.clearAllMocks();
    storage.delete.mockResolvedValue(undefined);
    database.exportJob.update.mockResolvedValue(exportRecord());
    database.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(database),
    );
    database.exportJob.updateMany.mockResolvedValue({ count: 1 });
    database.studioDocument.findUnique.mockResolvedValue(null);
  });

  function mockLegacyCollection(collection: Record<string, unknown>) {
    database.exportJob.findUnique.mockResolvedValue(exportRecord({ format: ExportFormat.PDF,
      collectionId: "collection-a", collection: { projectId: collection.projectId }, designAssetId: null, designAsset: null }));
    database.collection.findUnique.mockResolvedValue(collection);
  }

  const snapshot = {
    version: 1, projectId: "project-a", projectName: "Original Studio",
    collectionId: "series-a", collectionName: "Original Book",
    palette: [{ name: "Indigo", hex: "#24374F" }],
    looks: [
      { assetId: "original-1", url: "s3://fixtures/published-coat", ordinal: 1, garmentTypeLabel: "Coat" },
      { assetId: "original-3", url: "s3://fixtures/published-vest", ordinal: 3, garmentTypeLabel: "Vest" },
    ],
  } satisfies LookbookSnapshotV1;

  function frozenRecord(overrides: Record<string, unknown> = {}) {
    return exportRecord({ format: ExportFormat.PDF, designAssetId: null, designAsset: null, collectionId: snapshot.collectionId,
      collection: { projectId: snapshot.projectId }, lookbookSnapshot: snapshot, ...overrides });
  }

  it("暂存失败并删除原系列后，重试仍交付受理时的图源、排款、文字与色板", async () => {
    const draw = vi.spyOn(PDFDocument.prototype, "text");
    const get = vi.fn(async () => source);
    database.designAsset.count.mockResolvedValue(2);
    database.$queryRaw.mockResolvedValueOnce([{ id: "original-1" }, { id: "original-3" }]);
    database.exportJob.findUnique.mockResolvedValueOnce(frozenRecord())
      .mockResolvedValueOnce({ objectKey: null, status: "QUEUED" })
      .mockResolvedValueOnce(frozenRecord({ collection: null, collectionId: null }));
    storage.putTemporary.mockRejectedValueOnce(new Error("暂存中断"));
    const render = createExportProcessor({ database: database as never, storage: { ...storage, get } });
    await expect(render("export-a", { willRetry: true })).rejects.toThrow("暂存中断");
    expect(database.exportJob.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "QUEUED" }) }));
    draw.mockClear();
    await render("export-a");
    expect(get.mock.calls).toEqual([["fixtures/published-coat"], ["fixtures/published-vest"], ["fixtures/published-coat"], ["fixtures/published-vest"]]);
    const text = draw.mock.calls.map(call => call[0]);
    for (const printed of ["Original Studio", "Original Book", "Indigo", "#24374F", "Coat", "Vest", "LOOK 01", "LOOK 03"]) {
      expect(text).toContain(printed);
    }
    expect(text).not.toContain("Project");
    expect(database.exportJob.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "SUCCEEDED", fileName: expect.stringMatching(/^Original Book-lookbook-/u) }),
    }));
    expect(database.collection.findUnique).not.toHaveBeenCalled();
    expect(database.designAsset.count).toHaveBeenCalledWith({ where: { id: { in: ["original-1", "original-3"] }, projectId: "project-a" } });
  });

  it.each([
    ["快照不完整", { lookbookSnapshot: { ...snapshot, version: 2 } }, "EXPORT_SNAPSHOT_INVALID"],
    ["记录与格式不匹配", { format: ExportFormat.JPG }, "EXPORT_SNAPSHOT_INVALID"],
    ["单图任务误带系列记录", { designAssetId: "asset-a" }, "EXPORT_SNAPSHOT_INVALID"],
    ["快照属于其他项目", { lookbookSnapshot: { ...snapshot, projectId: "other" } }, "EXPORT_SOURCE_PROJECT_MISMATCH"],
    ["仍绑定的系列与快照不符", { collectionId: "other-series" }, "EXPORT_SOURCE_PROJECT_MISMATCH"],
    ["项目删除", { project: { deletedAt: new Date(), workspace: { ownerId: "user-a" } } }, "EXPORT_PROJECT_UNAVAILABLE"],
    ["项目访问权变化", { project: { deletedAt: null, workspace: { ownerId: "another-owner" } } }, "EXPORT_PROJECT_UNAVAILABLE"],
    ["快照款图已删除或更改归属", {}, "EXPORT_LOOK_SOURCE_UNAVAILABLE"],
  ] as const)("%s 时终止交付，禁止回退最新系列或读取图片", async (_name, overrides, code) => {
    const get = vi.fn(), download = vi.fn();
    database.exportJob.findUnique.mockResolvedValue(frozenRecord(overrides));
    database.designAsset.count.mockResolvedValue(1);
    const render = createExportProcessor({ database: database as never, download, storage: { ...storage, get } });
    await expect(render("export-a")).rejects.toMatchObject({ code });
    expect(database.collection.findUnique).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(storage.putTemporary).not.toHaveBeenCalled();
  });

  it("fails the entire PDF when any required Look image cannot be read", async () => {
    mockLegacyCollection({ projectId: "project-a", name: "Collection", dna: null,
      looks: [{ ordinal: 1, designAsset: { projectId: "project-a", url: "broken" } }] });
    const processExport = createExportProcessor({
      database: database as never,
      storage,
      download: async () => {
        throw new Error("private-storage-secret");
      },
    });
    await expect(processExport("export-a")).rejects.toMatchObject({
      code: "EXPORT_LOOK_IMAGE_UNAVAILABLE",
    });
    expect(storage.putTemporary).not.toHaveBeenCalled();
  });

  it.each(["asset", "collection", "look"] as const)("导出前核对 %s 的项目归属，异常时不会开始读取图片", async kind => {
    const privateAsset = (projectId: string) => ({ projectId, url: "s3://fixtures/private" });
    if (kind === "asset") database.exportJob.findUnique.mockResolvedValue(exportRecord({ designAsset: privateAsset("project-b") }));
    else mockLegacyCollection({
        projectId: kind === "collection" ? "project-b" : "project-a", name: "系列",
        looks: [
          { ordinal: 1, designAsset: privateAsset("project-a") },
          { ordinal: 2, designAsset: privateAsset(kind === "look" ? "project-b" : "project-a") },
        ],
    });
    const get = vi.fn(), download = vi.fn();
    const render = createExportProcessor({ database: database as never, download, storage: { ...storage, get } });
    await expect(render("export-a")).rejects.toMatchObject({ code: "EXPORT_SOURCE_PROJECT_MISMATCH" });
    expect(get).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(storage.putTemporary).not.toHaveBeenCalled();
    expect(database.exportJob.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: ExportStatus.FAILED, errorCode: "EXPORT_SOURCE_PROJECT_MISMATCH" }),
    }));
  });

  it("rejects an empty collection", async () => {
    mockLegacyCollection({ projectId: "project-a", name: "Empty", dna: null, looks: [] });
    await expect(
      createExportProcessor({ database: database as never, storage })(
        "export-a",
      ),
    ).rejects.toMatchObject({ code: "EXPORT_COLLECTION_EMPTY" });
  });

  it("never removes Chinese text when the configured font is unavailable", async () => {
    vi.stubEnv("EXPORT_PDF_FONT_PATH", "missing-trial-font.ttf");
    const image = await source;
    mockLegacyCollection({ projectId: "project-a", name: "中文系列", dna: null,
      looks: [{ ordinal: 1, designAsset: { projectId: "project-a", url: "image" } }] });
    await expect(
      createExportProcessor({
        database: database as never,
        storage,
        download: async () => image,
      })("export-a"),
    ).rejects.toMatchObject({ code: "EXPORT_FONT_UNAVAILABLE" });
    expect(storage.putTemporary).not.toHaveBeenCalled();
  });

  const latinFont = [
    "C:/Windows/Fonts/arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
  ].find(existsSync);
  it.skipIf(!latinFont)(
    "rejects a loadable font whose glyphs cannot represent the Chinese title",
    async () => {
      if (!latinFont) throw new Error("Latin font fixture is unavailable");
      vi.stubEnv("EXPORT_PDF_FONT_PATH", latinFont);
      const image = await source;
      mockLegacyCollection({ projectId: "project-a", name: "中文系列", dna: null,
        looks: [{ ordinal: 1, designAsset: { projectId: "project-a", url: "image" } }] });
      await expect(
        createExportProcessor({
          database: database as never,
          storage,
          download: async () => image,
        })("export-a"),
      ).rejects.toMatchObject({ code: "EXPORT_FONT_UNAVAILABLE" });
      expect(storage.putTemporary).not.toHaveBeenCalled();
    },
  );

  it("refuses a renderer that no longer owns the lease", async () => {
    database.exportJob.updateMany.mockResolvedValueOnce({ count: 0 });
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({ status: ExportStatus.RUNNING }),
    );
    await expect(
      createExportProcessor({ database: database as never, storage })(
        "export-a",
      ),
    ).rejects.toMatchObject({ code: "EXPORT_LEASE_UNAVAILABLE" });
    expect(storage.putTemporary).not.toHaveBeenCalled();
  });

  it("对象上传期间心跳失败时，上传返回后不发布并清理本次对象", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      database.exportJob.findUnique.mockResolvedValue(exportRecord());
      database.exportJob.updateMany.mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error("心跳连接中断"));
      storage.putTemporary.mockImplementationOnce(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      const render = createExportProcessor({ database: database as never, storage, download: async () => source });
      await expect(render("export-a", { willRetry: true })).rejects.toMatchObject({ code: "EXPORT_TIMEOUT" });
      expect(database.exportJob.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: "QUEUED", leaseToken: null, completedAt: null }),
      }));
      expect(database.$queryRaw).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledExactlyOnceWith(storage.putTemporary.mock.calls[0]?.[0]);
    } finally { vi.useRealTimers(); }
  });

  it.each([true, false])("暂存失败时按剩余尝试决定回执终态（可重试=%s）", async (willRetry) => {
    database.exportJob.findUnique.mockResolvedValue(exportRecord());
    storage.putTemporary.mockRejectedValueOnce(new Error("temporary write failed"));
    const process = createExportProcessor({ database: database as never, storage, download: async () => source });
    await expect(process("export-a", { willRetry })).rejects.toThrow("temporary write failed");
    expect(database.exportJob.updateMany).toHaveBeenLastCalledWith({
      where: { id: "export-a", leaseToken: expect.any(String), status: "RUNNING" },
      data: {
        status: willRetry ? "QUEUED" : "FAILED", completedAt: willRetry ? null : expect.any(Date),
        errorCode: willRetry ? null : "EXPORT_RENDER_FAILED", errorMessage: willRetry ? null : "temporary write failed",
        leaseToken: null, leaseExpiresAt: null,
      },
    });
  });

  it("旧任务即使记录了 watermark=true 也输出无水印 PNG", async () => {
    database.exportJob.findUnique.mockResolvedValue(exportRecord());
    const processExport = createExportProcessor({
      database: database as never,
      download: async () => source,
      now: () => new Date("2026-07-28T08:00:00.000Z"),
      storage,
    });

    await processExport("export-a");

    const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    const metadata = await sharp(output).metadata();
    const corner = await sharp(output)
      .extract({
        height: 120,
        left: (metadata.width ?? 1_600) - 520,
        top: (metadata.height ?? 1_200) - 120,
        width: 520,
      })
      .stats();
    expect(metadata).toMatchObject({ format: "png", width: 1_600 });
    expect(corner.channels.every((channel) => channel.min > 160)).toBe(true);
    expect(storage.putTemporary).toHaveBeenCalledWith(
      expect.stringMatching(/^temporary\/exports\/user-a\/export-a-.*\.png$/u),
      expect.any(Buffer),
      "image/png",
    );
  });

  it("高清 JPG 保持原图长边且不叠加水印", async () => {
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({
        format: ExportFormat.JPG,
        maxEdge: null,
        quality: ExportQuality.HIGH,
        watermark: false,
      }),
    );
    const processExport = createExportProcessor({
      database: database as never,
      download: async () => source,
      storage,
    });

    await processExport("export-a");

    const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    expect(await sharp(output).metadata()).toMatchObject({
      format: "jpeg",
      width: 2_400,
    });
  });

  it("固定比例导出按主体注意力裁切并保留标准长边", async () => {
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({ aspect: ExportAspect.SQUARE }),
    );
    const processExport = createExportProcessor({
      database: database as never,
      download: async () => source,
      storage,
    });

    await processExport("export-a");

    const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    expect(await sharp(output).metadata()).toMatchObject({
      format: "png",
      width: 1_600,
      height: 1_600,
    });
  });

  it("单图 PDF 使用打印页并保留当前比例裁切", async () => {
    const pdfEnd = vi.spyOn(PDFDocument.prototype, "end");
    database.exportJob.findUnique.mockResolvedValue(
      exportRecord({ aspect: ExportAspect.PORTRAIT, format: ExportFormat.PDF }),
    );
    const processExport = createExportProcessor({
      database: database as never,
      download: async () => source,
      storage,
    });

    await processExport("export-a");

    expect(pdfEnd.mock.contexts[0]).toMatchObject({ info: { Creator: "Atelier服装设计系统" } });
    const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    expect(output.subarray(0, 5).toString()).toBe("%PDF-");
    expect(storage.putTemporary).toHaveBeenCalledWith(
      expect.stringMatching(/\.pdf$/u),
      expect.any(Buffer),
      "application/pdf",
    );
  });

  it.each([ExportFormat.PNG, ExportFormat.WEBP, ExportFormat.JPG, ExportFormat.PDF])(
    "HEIC 原图交付为 %s 时按显示方向输出，透明款图按格式保留或铺底",
    async format => {
      database.exportJob.findUnique.mockResolvedValue(exportRecord({ format, maxEdge: null }));
      const embedded = vi.spyOn(PDFDocument.prototype, "image");
      await createExportProcessor({ database: database as never, download: readHeicPanel, storage })("export-a");
      const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
      let raster = output;
      if (format === ExportFormat.PDF) {
        expect(output.subarray(0, 5).toString()).toBe("%PDF-");
        expect(output.toString("latin1")).toContain("/SMask ");
        const embeddedPng = embedded.mock.calls[0]?.[0];
        if (!Buffer.isBuffer(embeddedPng)) throw new Error("缺少 PDF 嵌入的款图");
        raster = embeddedPng;
      }
      const expectedFormat = { PNG: "png", WEBP: "webp", JPG: "jpeg", PDF: "png" }[format];
      expect(await sharp(raster).metadata()).toMatchObject({ format: expectedFormat, width: 160, height: 320 });
      const { data, info } = await sharp(raster).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4));
      expect(pixel(40, 80)[2]).toBeGreaterThan(180);
      expect(pixel(120, 80)[0]).toBeGreaterThan(180);
      const green = pixel(120, 240);
      expect(green[1]).toBeGreaterThan(150);
      expect(green[3]).toBe(format === ExportFormat.JPG ? 255 : 128);
    },
  );

  it.each([ExportFormat.PNG, ExportFormat.PDF])("高清 %s 保留超出预览分辨率的 HEIC 细纹", async format => {
    database.exportJob.findUnique.mockResolvedValue(exportRecord({ format, maxEdge: null, quality: ExportQuality.HIGH }));
    const placed = vi.spyOn(PDFDocument.prototype, "image");
    await createExportProcessor({ database: database as never, download: readFullResolutionHeicPanel, storage })("export-a");
    const image = format === ExportFormat.PDF ? placed.mock.calls[0]?.[0] : storage.putTemporary.mock.calls[0]?.[1];
    if (!Buffer.isBuffer(image)) throw new Error("未取得高清导出像素");
    const { info, data } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([864, 1536]);
    const thread = (row: number) => data.readUInt8((row * info.width + 760) * 4 + 1);
    expect(thread(191)).toBeGreaterThan(205);
    expect(thread(192)).toBeLessThan(60);
    expect(thread(193)).toBeLessThan(60);
    expect(thread(194)).toBeGreaterThan(205);
  });

  it.each([
    [ExportAspect.ORIGINAL, 48, 80],
    [ExportAspect.LANDSCAPE, 80, 45],
  ] as const)("透明 WebP 按 EXIF 方向导出 %s PDF，嵌入像素与裁切结果一致", async (aspect, width, height) => {
    // The camera stored an 80 × 48 landscape raster that is displayed upright.
    const rgba = Buffer.alloc(80 * 48 * 4);
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 80; x++) {
        const offset = (y * 80 + x) * 4;
        rgba.set([x < 40 ? 240 : 0, x >= 40 ? 200 : 0, y >= 24 ? 180 : 0, y >= 24 ? 128 : 255], offset);
      }
    }
    const webp = await sharp(rgba, { raw: { channels: 4, width: 80, height: 48 } })
      .withMetadata({ orientation: 6 }).webp({ lossless: true }).toBuffer();
    database.exportJob.findUnique.mockResolvedValue(exportRecord({ aspect, format: ExportFormat.PDF }));
    const placed = vi.spyOn(PDFDocument.prototype, "image");
    await createExportProcessor({ database: database as never, download: async () => webp, storage })("export-a");

    const pdf = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    expect(pdf.toString("latin1")).toContain("/SMask ");
    expect(pdf.toString("latin1")).toContain(width > height
      ? "/MediaBox [0 0 841.89 595.28]" : "/MediaBox [0 0 595.28 841.89]");
    const embedded = placed.mock.calls[0]?.[0];
    if (!Buffer.isBuffer(embedded)) throw new Error("PDF 缺少内嵌的款图");
    expect(await sharp(embedded).metadata()).toMatchObject({ format: "png", width, height, hasAlpha: true });
    // Explicitly rotate the source pixels clockwise before computing the reference crop.
    const upright = await sharp(webp).rotate(90).png().toBuffer();
    const reference = aspect === ExportAspect.ORIGINAL ? upright
      : await sharp(upright).resize({ width, height, fit: "cover", position: "attention" }).png().toBuffer();
    expect((await sharp(embedded).raw().toBuffer()).equals(await sharp(reference).raw().toBuffer())).toBe(true);
  });

  it.skipIf(!latinFont)("单图 PDF 也检查项目名所需的中文字形", async () => {
    vi.stubEnv("EXPORT_PDF_FONT_PATH", latinFont);
    database.exportJob.findUnique.mockResolvedValue(exportRecord({ format: ExportFormat.PDF,
      project: { name: "剪裁研究", deletedAt: null, workspace: { ownerId: "user-a" } } }));
    const render = createExportProcessor({ database: database as never, storage, download: async () => source });
    await expect(render("export-a")).rejects.toMatchObject({ code: "EXPORT_FONT_UNAVAILABLE" });
    expect(storage.putTemporary).not.toHaveBeenCalled();
  });


  it("Lookbook PDF 含系列 Look 网格并输出 PDF", async () => {
    const pdfEnd = vi.spyOn(PDFDocument.prototype, "end");
    mockLegacyCollection({
          projectId: "project-a",
          dna: {
            palette: [
              { hex: "#112233", name: "墨蓝" },
              { hex: "#c8a978", name: "沙金" },
            ],
          },
          looks: [
            {
              designAsset: { projectId: "project-a", url: "https://asset.test/1.png" },
              ordinal: 1,
            },
            {
              designAsset: { projectId: "project-a", url: "https://asset.test/2.png" },
              ordinal: 2,
            },
            {
              designAsset: { projectId: "project-a", url: "https://asset.test/3.png" },
              ordinal: 3,
            },
          ],
          name: "静谧结构",
    });
    const processExport = createExportProcessor({
      database: database as never,
      download: async () => source,
      storage,
    });

    await processExport("export-a");

    expect(pdfEnd.mock.contexts[0]).toMatchObject({ info: { Creator: "Atelier服装设计系统" } });
    const output = storage.putTemporary.mock.calls[0]?.[1] as Buffer;
    expect(output.subarray(0, 5).toString()).toBe("%PDF-");
    expect(output.byteLength).toBeGreaterThan(5_000);
    expect(output.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(
      2,
    );
    expect(storage.putTemporary).toHaveBeenCalledWith(
      expect.stringMatching(/^temporary\/exports\/user-a\/export-a-.*\.pdf$/u),
      expect.any(Buffer),
      "application/pdf",
    );
  });

  it("清理任务删除临时对象并标记过期", async () => {
    database.exportJob.findUnique.mockResolvedValue({
      expiresAt: new Date("2026-07-28T07:00:00.000Z"),
      objectKey: "temporary/exports/user-a/export-a.png",
      status: ExportStatus.SUCCEEDED,
    });

    await cleanupExport(
      database as never,
      storage,
      "export-a",
      undefined,
      new Date("2026-07-28T08:00:00.000Z"),
    );

    expect(storage.delete).toHaveBeenCalledWith(
      "temporary/exports/user-a/export-a.png",
    );
    expect(database.exportJob.updateMany).toHaveBeenCalledWith({
      where: {
        id: "export-a",
        objectKey: "temporary/exports/user-a/export-a.png",
        status: ExportStatus.SUCCEEDED,
        expiresAt: new Date("2026-07-28T07:00:00.000Z"),
      },
      data: { objectKey: null, status: ExportStatus.EXPIRED },
    });
  });

  it.each([ExportStatus.SUCCEEDED, ExportStatus.EXPIRED])(
    "旧租约的清理消息只删除旧对象，不影响当前 %s 导出",
    async (status) => {
      database.exportJob.findUnique.mockResolvedValue({
        expiresAt: new Date("2026-07-28T09:00:00.000Z"),
        objectKey: "temporary/exports/user-a/new-lease.png",
        status,
      });

      await cleanupExport(
        database as never,
        storage,
        "export-a",
        "temporary/exports/user-a/old-lease.png",
        new Date("2026-07-28T08:00:00.000Z"),
      );

      expect(storage.delete).toHaveBeenCalledExactlyOnceWith(
        "temporary/exports/user-a/old-lease.png",
      );
      expect(database.exportJob.updateMany).not.toHaveBeenCalled();
      expect(database.exportJob.update).not.toHaveBeenCalled();
    },
  );

  it.each([ExportStatus.QUEUED, ExportStatus.RUNNING, ExportStatus.FAILED])(
    "旧对象清理不会将重试中的 %s 导出标记过期",
    async (status) => {
      database.exportJob.findUnique.mockResolvedValue({
        expiresAt: null,
        objectKey: null,
        status,
      });

      await cleanupExport(
        database as never,
        storage,
        "export-a",
        "temporary/exports/user-a/old-lease.png",
      );

      expect(storage.delete).toHaveBeenCalledExactlyOnceWith(
        "temporary/exports/user-a/old-lease.png",
      );
      expect(database.exportJob.updateMany).not.toHaveBeenCalled();
      expect(database.exportJob.update).not.toHaveBeenCalled();
    },
  );

  it.each([ExportStatus.QUEUED, ExportStatus.RUNNING, ExportStatus.FAILED])(
    "未绑定对象的清理任务不会结束 %s 导出",
    async (status) => {
      database.exportJob.findUnique.mockResolvedValue({
        expiresAt: null,
        objectKey: null,
        status,
      });

      await cleanupExport(database as never, storage, "export-a");

      expect(storage.delete).not.toHaveBeenCalled();
      expect(database.exportJob.updateMany).not.toHaveBeenCalled();
      expect(database.exportJob.update).not.toHaveBeenCalled();
    },
  );

  it("同一对象未到保留期限时继续保留下载文件", async () => {
    const objectKey = "temporary/exports/user-a/export-a.png";
    database.exportJob.findUnique.mockResolvedValue({
      expiresAt: new Date("2026-07-28T09:00:00.000Z"),
      objectKey,
      status: ExportStatus.SUCCEEDED,
    });

    await cleanupExport(
      database as never,
      storage,
      "export-a",
      objectKey,
      new Date("2026-07-28T08:00:00.000Z"),
    );

    expect(storage.delete).not.toHaveBeenCalled();
    expect(database.exportJob.updateMany).not.toHaveBeenCalled();
  });

  it("对象删除失败时保留数据库引用，重试可继续清理", async () => {
    const objectKey = "temporary/exports/user-a/export-a.png";
    database.exportJob.findUnique.mockResolvedValue({
      expiresAt: new Date("2026-07-28T07:00:00.000Z"),
      objectKey,
      status: ExportStatus.SUCCEEDED,
    });
    storage.delete.mockRejectedValueOnce(new Error("存储暂时不可用"));

    await expect(
      cleanupExport(database as never, storage, "export-a"),
    ).rejects.toThrow("存储暂时不可用");
    expect(database.exportJob.updateMany).not.toHaveBeenCalled();

    await cleanupExport(database as never, storage, "export-a");
    expect(storage.delete).toHaveBeenCalledTimes(2);
    expect(database.exportJob.updateMany).toHaveBeenCalledOnce();
  });

  it("等待对象删除时记录被替换，不会清空新导出的引用", async () => {
    const oldKey = "temporary/exports/user-a/old-lease.png";
    const newKey = "temporary/exports/user-a/new-lease.png";
    let current = {
      expiresAt: new Date("2026-07-28T07:00:00.000Z"),
      objectKey: oldKey as string | null,
      status: ExportStatus.SUCCEEDED as ExportStatus,
    };
    database.exportJob.findUnique.mockImplementationOnce(async () => ({
      ...current,
    }));
    storage.delete.mockImplementationOnce(async () => {
      current = {
        expiresAt: new Date("2026-07-29T08:00:00.000Z"),
        objectKey: newKey,
        status: ExportStatus.SUCCEEDED,
      };
    });
    database.exportJob.update.mockImplementation(async ({ data }) => {
      current = { ...current, ...data };
      return current;
    });
    database.exportJob.updateMany.mockImplementationOnce(
      async ({ where, data }) => {
        if (
          where.objectKey !== current.objectKey ||
          where.status !== current.status ||
          where.expiresAt.getTime() !== current.expiresAt.getTime()
        ) {
          return { count: 0 };
        }
        current = { ...current, ...data };
        return { count: 1 };
      },
    );

    await cleanupExport(
      database as never,
      storage,
      "export-a",
      oldKey,
      new Date("2026-07-28T08:00:00.000Z"),
    );

    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(oldKey);
    expect(current).toEqual({
      expiresAt: new Date("2026-07-29T08:00:00.000Z"),
      objectKey: newKey,
      status: ExportStatus.SUCCEEDED,
    });
  });

  it("导出记录已删除时仍可回收消息中绑定的孤立对象", async () => {
    database.exportJob.findUnique.mockResolvedValue(null);

    await cleanupExport(
      database as never,
      storage,
      "export-a",
      "temporary/exports/user-a/deleted-export.png",
    );

    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(
      "temporary/exports/user-a/deleted-export.png",
    );
    expect(database.exportJob.updateMany).not.toHaveBeenCalled();
  });

  it("过期扫描会兜底清理已标记过期但仍残留的对象", async () => {
    database.exportJob.findMany.mockResolvedValue([
      {
        id: "export-a",
        objectKey: "temporary/exports/user-a/export-a.png",
      },
    ]);
    database.exportJob.findUnique.mockResolvedValue({
      expiresAt: new Date("2026-07-28T07:00:00.000Z"),
      objectKey: "temporary/exports/user-a/export-a.png",
      status: ExportStatus.EXPIRED,
    });

    const count = await cleanupExpiredExports(
      database as never,
      storage,
      new Date("2026-07-28T08:00:00.000Z"),
    );

    expect(count).toBe(1);
    expect(storage.delete).toHaveBeenCalledOnce();
  });
});
