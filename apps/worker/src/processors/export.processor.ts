import {
  ExportAspect,
  ExportFormat,
  ExportStatus,
  appendWorkflowOutbox,
  type Prisma,
  type PrismaClient,
} from "@fashion/db";
import { EXPORT_RETENTION_MS, PLATFORM_NAME, exportNameStem, lookbookSnapshotSchema, readLookbookPalette, type LookbookSnapshotV1 } from "@fashion/shared";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import PDFDocument from "pdfkit";
import { openUprightImage } from "@fashion/image";

import type { ExportStorage, ThumbnailStorage } from "../storage";

interface PaletteColor {
  readonly hex: string;
  readonly name: string;
}
interface ExportProcessorDependencies {
  readonly database: PrismaClient;
  readonly download?: (url: string) => Promise<Buffer>;
  readonly now?: () => Date;
  readonly storage: ExportStorage & Partial<ThumbnailStorage>;
}

const renderFields = {
  id: true, userId: true, projectId: true, createdAt: true, format: true, aspect: true, maxEdge: true,
  designAssetId: true, collectionId: true, lookbookSnapshot: true,
  designAsset: { select: { projectId: true, url: true } },
  collection: { select: { projectId: true } },
  project: { select: { name: true, deletedAt: true, workspace: { select: { ownerId: true } } } },
} satisfies Prisma.ExportJobSelect;

async function renderJob(
  database: PrismaClient,
  job: Prisma.ExportJobGetPayload<{ select: typeof renderFields }>,
  download: (url: string) => Promise<Buffer>,
): Promise<Awaited<ReturnType<typeof renderImage>> & { snapshot?: LookbookSnapshotV1 }> {
  if (job.project.deletedAt || job.project.workspace.ownerId !== job.userId) {
    throw exportFailure("EXPORT_PROJECT_UNAVAILABLE", "当前项目已不可用于导出");
  }
  if ((job.designAsset && job.designAsset.projectId !== job.projectId) ||
      (job.collection && job.collection.projectId !== job.projectId)) {
    throw exportFailure("EXPORT_SOURCE_PROJECT_MISMATCH", "导出来源与项目不一致，请重新选择款图或系列");
  }
  if (job.lookbookSnapshot !== null) {
    const parsed = lookbookSnapshotSchema.safeParse(job.lookbookSnapshot);
    if (!parsed.success || job.format !== ExportFormat.PDF || job.designAssetId !== null) {
      throw exportFailure("EXPORT_SNAPSHOT_INVALID", "系列导出记录不完整，请重新导出");
    }
    const snapshot = parsed.data;
    // A deleted collection clears the FK. Its accepted snapshot still belongs to this project.
    if (snapshot.projectId !== job.projectId || (job.collectionId !== null && snapshot.collectionId !== job.collectionId)) {
      throw exportFailure("EXPORT_SOURCE_PROJECT_MISMATCH", "导出记录与当前项目或系列不一致，请重新导出");
    }
    const owned = await database.designAsset.count({ where: {
      id: { in: snapshot.looks.map(look => look.assetId) }, projectId: job.projectId,
    } });
    if (owned !== snapshot.looks.length) {
      throw exportFailure("EXPORT_LOOK_SOURCE_UNAVAILABLE", "受理时的款图已不可用于当前项目，请重新导出");
    }
    const rendered = await renderLookbook({ ...job, collection: {
      name: snapshot.collectionName, dna: { palette: snapshot.palette },
      looks: snapshot.looks.map(look => ({ ordinal: look.ordinal, garmentTypeLabel: look.garmentTypeLabel, designAsset: { url: look.url } })),
    } }, download, { projectName: snapshot.projectName });
    return { ...rendered, snapshot };
  }
  const metadata = { projectName: job.project.name };
  if (job.collectionId === null) return renderImage(job, download, metadata);

  // Jobs accepted before snapshots were introduced keep the original live-series rendering path.
  const collection = await database.collection.findUnique({ where: { id: job.collectionId, projectId: job.projectId }, select: {
    name: true, dna: { select: { palette: true } }, looks: { orderBy: { ordinal: "asc" },
      select: { ordinal: true, garmentTypeLabel: true, designAsset: { select: { projectId: true, url: true } } } },
  } });
  if (collection?.looks.some(look => look.designAsset.projectId !== job.projectId)) {
    throw exportFailure("EXPORT_SOURCE_PROJECT_MISMATCH", "导出来源与项目不一致，请重新选择款图或系列");
  }
  return renderLookbook({ ...job, collection }, download, metadata);
}

export function createExportProcessor({
  database,
  download = downloadUrl,
  now = () => new Date(),
  storage,
}: ExportProcessorDependencies) {
  return async (
    exportId: string,
    { willRetry = false }: { willRetry?: boolean } = {},
  ): Promise<{ expiresAt: Date; objectKey: string }> => {
    const leaseToken = randomUUID();
    const started = now();
    const deadline = started.getTime() + 5 * 60_000;
    const claimed = await database.exportJob.updateMany({
      where: {
        id: exportId,
        OR: [
          { status: ExportStatus.QUEUED },
          {
            status: ExportStatus.RUNNING,
            OR: [
              { leaseExpiresAt: { lte: started } },
              {
                leaseExpiresAt: null,
                updatedAt: { lt: new Date(started.getTime() - 60_000) },
              },
            ],
          },
        ],
      },
      data: {
        errorCode: null,
        errorMessage: null,
        completedAt: null,
        startedAt: started,
        status: ExportStatus.RUNNING,
        leaseToken,
        leaseExpiresAt: new Date(started.getTime() + 60_000),
      },
    });
    if (!claimed.count) {
      const current = await database.exportJob.findUnique({
        where: { id: exportId },
      });
      if (
        current?.status === ExportStatus.SUCCEEDED &&
        current.objectKey &&
        current.expiresAt
      )
        return { objectKey: current.objectKey, expiresAt: current.expiresAt };
      throw exportFailure(
        "EXPORT_LEASE_UNAVAILABLE",
        "导出任务已由其他执行处理或已结束",
      );
    }
    let leaseLost = false;
    let heartbeatFlight: Promise<unknown> | undefined;
    const heartbeat = setInterval(() => {
      if (heartbeatFlight) return;
      heartbeatFlight = database.exportJob
        .updateMany({
          where: { id: exportId, leaseToken, status: ExportStatus.RUNNING },
          data: {
            leaseExpiresAt: new Date(
              Math.min(deadline, now().getTime() + 60_000),
            ),
          },
        })
        .then((result) => {
          if (!result.count) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        })
        .finally(() => {
          heartbeatFlight = undefined;
        });
    }, 20_000);
    heartbeat.unref();
    const checkDeadline = () => {
      const time = now();
      if (leaseLost || time.getTime() >= deadline) throw exportFailure("EXPORT_TIMEOUT", "导出超过处理期限，请重试");
      return time;
    };
    let writtenKey: string | undefined;

    try {
      const exportJob = await database.exportJob.findUnique({
        where: { id: exportId },
        select: renderFields,
      });
      if (!exportJob) {
        throw exportFailure("EXPORT_NOT_FOUND", "导出任务不存在或已被清理");
      }
      const downloadSource = (stored: string) => downloadStored(stored, storage, download);
      const rendered = await renderJob(database, exportJob, downloadSource);
      const extension = exportJob.format.toLowerCase();
      checkDeadline();
      const objectKey = `temporary/exports/${exportJob.userId}/${exportJob.id}-${leaseToken}.${extension}`;
      writtenKey = objectKey;
      await database.$transaction((tx) =>
        appendWorkflowOutbox(tx, {
          projectId: exportJob.projectId,
          eventKey: `export:${exportJob.id}:${leaseToken}:cleanup`,
          eventType: "export.cleanup",
          payload: { exportId: exportJob.id, objectKey },
        }).then((event) =>
          tx.workflowOutbox.update({
            where: { id: event.id },
            data: {
              availableAt: new Date(now().getTime() + EXPORT_RETENTION_MS),
            },
          }),
        ),
      );
      await storage.putTemporary(objectKey, rendered.body, rendered.mimeType);
      clearInterval(heartbeat);
      await heartbeatFlight;
      checkDeadline();
      const { snapshot } = rendered;
      return await database.$transaction(async tx => {
        // Hold ownership stable only while publishing. Decoding and storage writes are already complete.
        if (snapshot) {
          const assets = await tx.$queryRaw<{ id: string }[]>`
            SELECT a.id FROM design_assets a
            JOIN projects p ON p.id = a.project_id
            JOIN workspaces w ON w.id = p.ws_id
            WHERE a.project_id = ${snapshot.projectId} AND p.deleted_at IS NULL AND w.owner_id = ${exportJob.userId}
              AND a.id = ANY(${snapshot.looks.map(look => look.assetId)}::text[])
            ORDER BY a.id FOR SHARE OF a, p, w
          `;
          if (assets.length !== snapshot.looks.length) {
            throw exportFailure("EXPORT_LOOK_SOURCE_UNAVAILABLE", "受理时的款图已不可用于当前项目，请重新导出");
          }
        }
        // Either lock may wait. Check the lease against the clock after both have been acquired.
        await tx.$queryRaw`SELECT id FROM export_jobs WHERE id = ${exportJob.id} FOR UPDATE`;
        const completedAt = checkDeadline();
        const expiresAt = new Date(completedAt.getTime() + EXPORT_RETENTION_MS);
        const committed = await tx.exportJob.updateMany({
          where: {
            id: exportJob.id, leaseToken, status: ExportStatus.RUNNING, leaseExpiresAt: { gt: completedAt },
            project: { deletedAt: null, workspace: { ownerId: exportJob.userId } },
            ...(snapshot && { designAssetId: null, OR: [
              { collectionId: null },
              { collectionId: snapshot.collectionId, collection: { projectId: snapshot.projectId } },
            ] }),
          },
          data: {
            completedAt, expiresAt, fileName: rendered.fileName, mimeType: rendered.mimeType,
            objectKey, sizeBytes: rendered.body.byteLength, status: ExportStatus.SUCCEEDED,
            leaseToken: null, leaseExpiresAt: null,
          },
        });
        if (!committed.count) throw exportFailure("EXPORT_LEASE_LOST", "导出执行已被恢复任务替代");
        return { expiresAt, objectKey };
      });
    } catch (error) {
      const failure = toExportFailure(error);
      await database.exportJob
        .updateMany({
          where: { id: exportId, leaseToken, status: ExportStatus.RUNNING },
          data: {
            completedAt: willRetry ? null : now(),
            errorCode: willRetry ? null : failure.code,
            errorMessage: willRetry ? null : failure.message,
            status: willRetry ? ExportStatus.QUEUED : ExportStatus.FAILED,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        })
        .catch(() => undefined);
      // Unique per-lease keys prevent an old renderer from deleting or overwriting a newer result.
      if (writtenKey) {
        const current = await database.exportJob
          .findUnique({
            where: { id: exportId },
            select: { objectKey: true, status: true },
          })
          .catch(() => null);
        if (current && current.objectKey !== writtenKey)
          await storage.delete(writtenKey).catch(() => undefined);
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
      await heartbeatFlight;
    }
  };
}

async function downloadStored(
  stored: string,
  storage: Partial<ThumbnailStorage>,
  download: (url: string) => Promise<Buffer>,
): Promise<Buffer> {
  if (!stored.startsWith("s3://")) return download(stored);
  if (!storage.get) {
    throw exportFailure("EXPORT_STORAGE_UNAVAILABLE", "无法读取私有设计资产");
  }
  return storage.get(stored.slice("s3://".length));
}

export async function cleanupExport(
  database: PrismaClient,
  storage: ExportStorage,
  exportId: string,
  scheduledObjectKey?: string,
  now = new Date(),
): Promise<void> {
  const exportJob = await database.exportJob.findUnique({
    where: { id: exportId },
    select: { expiresAt: true, objectKey: true, status: true },
  });
  if (!exportJob) {
    if (scheduledObjectKey) await storage.delete(scheduledObjectKey);
    return;
  }
  // Cleanup messages belong to a particular render lease. A retry may have
  // produced a different object since this message was scheduled.
  if (scheduledObjectKey && scheduledObjectKey !== exportJob.objectKey) {
    await storage.delete(scheduledObjectKey);
    return;
  }
  if (
    exportJob.status !== ExportStatus.SUCCEEDED &&
    exportJob.status !== ExportStatus.EXPIRED
  ) {
    return;
  }
  if (
    exportJob.status !== ExportStatus.EXPIRED &&
    (!exportJob.expiresAt || exportJob.expiresAt > now)
  ) {
    return;
  }
  const objectKey = exportJob.objectKey;
  if (objectKey) {
    await storage.delete(objectKey);
  }
  // Keep the reference until deletion succeeds, and do not overwrite a newer
  // result (or a deleted record) while waiting for object storage.
  await database.exportJob.updateMany({
    where: {
      id: exportId,
      objectKey,
      status: exportJob.status,
      expiresAt: exportJob.expiresAt,
    },
    data: {
      objectKey: null,
      status: ExportStatus.EXPIRED,
    },
  });
}

export async function cleanupExpiredExports(
  database: PrismaClient,
  storage: ExportStorage,
  now = new Date(),
): Promise<number> {
  const expired = await database.exportJob.findMany({
    where: {
      expiresAt: { lte: now },
      objectKey: { not: null },
      status: { in: [ExportStatus.SUCCEEDED, ExportStatus.EXPIRED] },
    },
    select: { id: true, objectKey: true },
    take: 100,
  });
  const results = await Promise.allSettled(
    expired.map((exportJob) =>
      cleanupExport(
        database,
        storage,
        exportJob.id,
        exportJob.objectKey ?? undefined,
        now,
      ),
    ),
  );
  return results.filter((result) => result.status === "fulfilled").length;
}

export async function markExportFailed(
  database: PrismaClient,
  exportId: string,
  message: string,
): Promise<void> {
  await database.exportJob.updateMany({
    where: {
      id: exportId,
      status: { in: [ExportStatus.QUEUED, ExportStatus.RUNNING] },
      OR: [{ leaseToken: null }, { leaseExpiresAt: { lte: new Date() } }],
    },
    data: {
      completedAt: new Date(),
      errorCode: "EXPORT_RENDER_FAILED",
      errorMessage: message.slice(0, 1_000),
      leaseToken: null,
      leaseExpiresAt: null,
      status: ExportStatus.FAILED,
    },
  });
}

async function renderImage(
  exportJob: {
    readonly designAsset: { readonly url: string } | null;
    readonly aspect?: ExportAspect;
    readonly format: ExportFormat;
    readonly id: string;
    readonly maxEdge: number | null;
    readonly project?: { readonly name: string } | null;
  },
  download: (url: string) => Promise<Buffer>,
  metadata: {

    readonly projectName?: string | null;
  } = {},
) {
  if (!exportJob.designAsset) {
    throw exportFailure("EXPORT_ASSET_MISSING", "待导出的原始 Look 已不存在");
  }
  const source = await download(exportJob.designAsset.url);
  const aspect = exportJob.aspect ?? ExportAspect.ORIGINAL;
  const sourceInfo = await openUprightImage(source,
    aspect === ExportAspect.ORIGINAL && exportJob.maxEdge ? { maxEdge: exportJob.maxEdge } : {});
  const { image } = sourceInfo;
  if (aspect !== ExportAspect.ORIGINAL) {
    const sourceEdge = Math.max(sourceInfo.width, sourceInfo.height);
    const maxEdge = Math.min(exportJob.maxEdge ?? sourceEdge, sourceEdge);
    const target = aspectDimensions(maxEdge, aspect);
    if (sourceInfo.orientation && sourceInfo.orientation !== 1) {
      // Pin attention cropping and interpolation to the displayed image axes.
      image.extract({ left: 0, top: 0, width: sourceInfo.width, height: sourceInfo.height });
    }
    image.resize({ ...target, fit: "cover", position: "attention" });
  }

  const format = exportJob.format;
  if (format === ExportFormat.PDF) {
    // PDFKit supports only JPEG and PNG. Keep the JPEG stream compact and preserve
    // the decoded pixels and transparency of other source formats in a PNG.
    const embedded = sourceInfo.format === "jpeg"
      ? image.jpeg({ chromaSubsampling: "4:4:4", quality: 92 })
      : image.png();
    const { data, info } = await embedded.toBuffer({ resolveWithObject: true });
    return renderSingleImagePdf(data, info, exportJob.id, metadata);
  }
  const body =
    format === ExportFormat.PNG
      ? await image.png({ compressionLevel: 9 }).toBuffer()
      : format === ExportFormat.WEBP
        ? await image.webp({ quality: 92 }).toBuffer()
      : await image
          .flatten({ background: "#f5f2eb" })
          .jpeg({ chromaSubsampling: "4:4:4", quality: 92 })
          .toBuffer();
  return {
    body,
    fileName: `${safeFileName(metadata.projectName ?? "look")}-look-${exportJob.id.slice(0, 8)}.${format.toLowerCase()}`,
    mimeType: format === ExportFormat.PNG
      ? "image/png"
      : format === ExportFormat.WEBP
        ? "image/webp"
        : "image/jpeg",
  };
}

async function renderSingleImagePdf(
  image: Buffer,
  dimensions: { readonly width: number; readonly height: number },
  exportId: string,
  metadata: {

    readonly projectName?: string | null;
  } = {},
) {
  const landscape = dimensions.width >= dimensions.height;
  const info = {
    Author: metadata.projectName || PLATFORM_NAME,
    Creator: PLATFORM_NAME,
    Title: `${metadata.projectName || "Look"} ${exportId.slice(0, 8)}`,
  };
  const document = new PDFDocument({
    info,
    layout: landscape ? "landscape" : "portrait",
    margin: 36,
    size: "A4",
  });
  const chunks: Buffer[] = [];
  const body = await new Promise<Buffer>((resolve, reject) => {
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    let top = 36;
    const project = printField(metadata.projectName);
    if (project) {
      document.font(useCjkFont(document, project)).fontSize(9).fillColor("#5e615e").text(project, 36, 22, {
        align: "center",
        width: document.page.width - 72,
      });
      top = Math.max(54, document.y + 12);
    }
    document.image(image, 36, top, {
      align: "center",
      fit: [document.page.width - 72, document.page.height - top - 36],
      valign: "center",
    });
    document.end();
  });
  return {
    body,
    fileName: `${safeFileName(metadata.projectName ?? "look")}-look-${exportId.slice(0, 8)}.pdf`,
    mimeType: "application/pdf",
  };
}

function aspectDimensions(maxEdge: number, aspect: ExportAspect) {
  if (aspect === ExportAspect.SQUARE) return { width: maxEdge, height: maxEdge };
  const shortEdge = Math.max(1, Math.round(maxEdge * 9 / 16));
  return aspect === ExportAspect.LANDSCAPE
    ? { width: maxEdge, height: shortEdge }
    : { width: shortEdge, height: maxEdge };
}

export async function renderLookbook(
  exportJob: {
    readonly createdAt: Date;
    readonly collection: {
      readonly dna: { readonly palette: unknown } | null;
      readonly looks: readonly {
        readonly designAsset: { readonly url: string };
        readonly garmentTypeLabel: string | null;
        readonly ordinal: number;
      }[];
      readonly name: string;
    } | null;
    readonly id: string;
  },
  download: (url: string) => Promise<Buffer>,
  metadata: {

    readonly projectName?: string | null;
  } = {},
) {
  if (!exportJob.collection) {
    throw exportFailure("EXPORT_COLLECTION_MISSING", "待导出的系列已不存在");
  }
  const collection = exportJob.collection;
  if (!collection.looks.length)
    throw exportFailure("EXPORT_COLLECTION_EMPTY", "系列尚无可导出的 Look");
  const looks: { image: Buffer; ordinal: number; garmentTypeLabel: string | null }[] = [];
  for (let start = 0; start < collection.looks.length; start += 2) {
    const images = await Promise.all(
      collection.looks.slice(start, start + 2).map(async (look) => {
        try {
          const source = await download(look.designAsset.url);
          const upright = await openUprightImage(source, { fitInside: { width: 1_200, height: 1_600 } });
          const image = await upright.image
            .flatten({ background: "#f5f2eb" })
            .jpeg({ quality: 90 })
            .toBuffer();
          return { image, ordinal: look.ordinal, garmentTypeLabel: look.garmentTypeLabel };
        } catch {
          throw exportFailure(
            "EXPORT_LOOK_IMAGE_UNAVAILABLE",
            `LOOK ${look.ordinal} 图片无法读取或解码，请检查原图后重新导出`,
          );
        }
      }),
    );
    looks.push(...images);
  }
  const body = await createLookbookPdf({
    collectionName: collection.name,
    looks,
    palette: readLookbookPalette(collection.dna?.palette),
    ...(metadata.projectName !== undefined ? { projectName: metadata.projectName } : {}),
  });
  return {
    body,
    fileName: lookbookFileName(collection.name, exportJob.id, exportJob.createdAt),
    mimeType: "application/pdf",
  };
}

async function createLookbookPdf(input: {

  readonly collectionName: string;
  readonly looks: readonly {
    readonly garmentTypeLabel: string | null;
    readonly image: Buffer;
    readonly ordinal: number;
  }[];
  readonly palette: readonly PaletteColor[];
  readonly projectName?: string | null;
}): Promise<Buffer> {
  const document = new PDFDocument({
    autoFirstPage: false,
    bufferPages: true,
    info: {
      Author: input.projectName || PLATFORM_NAME,
      Creator: PLATFORM_NAME,
      Subject: "Collection Lookbook",
      Title: input.collectionName,
    },
    layout: "landscape",
    margin: 42,
    size: "A4",
  });
  const title = printField(input.collectionName);
  const project = printField(input.projectName);
  const palette = input.palette.map(color => ({ ...color, name: printField(color.name) }));
  const bodyFont = useCjkFont(document, [
    title, project, ...input.looks.map(look => printField(look.garmentTypeLabel)),
    ...(palette.length ? palette.map(color => color.name) : ["尚未填写色板"]),
  ].join(""));
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });

  document.addPage();
  const margin = 42;
  const contentWidth = document.page.width - margin * 2;
  const right = margin + contentWidth;
  const footerY = document.page.height - 43;
  const cover = input.looks[0]?.image;
  const sideBySide = Boolean(cover) && palette.length <= 4;
  // A short palette fits beside the hero. Preserve the full-width swatch rows
  // for larger palettes and allow their long labels to flow onto a following page.
  const coverTop = 72;
  const coverHeight = sideBySide ? footerY - coverTop - 27 : 164;
  const coverWidth = sideBySide ? Math.round(contentWidth * 0.46) : 112;
  const titleWidth = contentWidth - (cover ? coverWidth + 36 : 0);
  document.font("Helvetica").fontSize(10).fillColor("#403E39")
    .text("COLLECTION / LOOKBOOK", margin, 37, { characterSpacing: 1.6, lineBreak: false });
  const count = `${String(input.looks.length).padStart(2, "0")} LOOKS`;
  document.fontSize(9).text(count, right - document.widthOfString(count), 38, { lineBreak: false });
  divider(document, margin, right, 59);
  document.font(bodyFont).fillColor("#191B19");
  fitHeading(document, title, titleWidth, sideBySide ? 158 : 110, 29);
  document.text(title, margin, 82, { width: titleWidth, lineGap: 1 });
  if (project) {
    const projectY = document.y + 11;
    document.fontSize(10).fillColor("#575B55").text(project, margin, projectY, { width: titleWidth, lineGap: 2 });
  }
  const paletteTop = Math.max(sideBySide ? footerY - 184 : 253, document.y + 26);
  if (cover) document.image(cover, right - coverWidth, coverTop, { fit: [coverWidth, coverHeight], align: "center", valign: "center" });
  drawPalette(document, bodyFont, palette, margin, paletteTop, sideBySide ? titleWidth : contentWidth, footerY,
    sideBySide ? Math.max(1, palette.length) : 6);

  const looksPerPage = 4;
  const gutter = 14;
  for (let start = 0; start < input.looks.length; start += looksPerPage) {
    document.addPage();
    const spread = input.looks.slice(start, start + looksPerPage);
    const width = (contentWidth - gutter * (spread.length - 1)) / spread.length;
    const labelOptions = { width, lineGap: 1 };
    document.font(bodyFont).fontSize(10);
    const labelHeight = spread.reduce((largest, look) =>
      Math.max(largest, document.heightOfString(printField(look.garmentTypeLabel), labelOptions)), 0);
    const headingWidth = contentWidth - 120;
    document.font(bodyFont).fillColor("#20221F");
    fitHeading(document, title, headingWidth, 47, 13);
    document.text(title, margin, 34, { width: headingWidth, lineGap: 1 });
    const ruleY = Math.max(59, document.y + 11);
    const range = `LOOKS ${String(start + 1).padStart(2, "0")}-${String(start + spread.length).padStart(2, "0")}`;
    document.font("Helvetica").fontSize(9).fillColor("#565A54");
    document.text(range, right - document.widthOfString(range), 37, { lineBreak: false });
    divider(document, margin, right, ruleY);

    const artTop = ruleY + 17;
    const available = footerY - 26 - labelHeight - 19 - artTop;
    const height = Math.min(width * 1.86, available);
    const y = artTop + Math.max(0, (available - height) / 2);
    spread.forEach((look, column) => {
      const x = margin + column * (width + gutter);
      document.rect(x, y, width, height).fill("#F0EEE9");
      document.image(look.image, x, y, { fit: [width, height], align: "center", valign: "center" });
      document.font("Helvetica").fontSize(8).fillColor("#50554E")
        .text(`LOOK ${String(look.ordinal).padStart(2, "0")}`, x, y + height + 10, { characterSpacing: 1, lineBreak: false });
      document.font(bodyFont).fontSize(10).fillColor("#20221F")
        .text(printField(look.garmentTypeLabel), x, y + height + 25, labelOptions);
    });
  }

  const pages = document.bufferedPageRange();
  for (let page = pages.start; page < pages.start + pages.count; page++) {
    document.switchToPage(page);
    divider(document, margin, right, footerY - 11);
    const number = `${String(page + 1).padStart(2, "0")} / ${String(pages.count).padStart(2, "0")}`;
    document.font("Helvetica").fontSize(8).fillColor("#63665F")
      .text(number, right - document.widthOfString(number), footerY, { lineBreak: false });
  }
  document.end();
  return finished;
}

function printField(text: string | null | undefined) {
  return (text ?? "").replace(/\s+/gu, " ").trim();
}

function divider(document: PDFKit.PDFDocument, x: number, right: number, y: number) {
  document.moveTo(x, y).lineTo(right, y).lineWidth(0.5).strokeColor("#C6CAC1").stroke();
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function fitHeading(document: PDFKit.PDFDocument, text: string, width: number, height: number, size: number) {
  const options = { width, lineGap: 1 };
  document.fontSize(size);
  while (size > 10 && document.heightOfString(text, options) > height) document.fontSize(--size);
  const ending = [...graphemes.segment(text)].at(-2)?.index;
  if (!ending) return;
  const stem = text.slice(0, ending).trimEnd();
  const hasOrphan = () => document.heightOfString(text, options) - document.heightOfString(stem, options) > 1;
  if (!hasOrphan()) return;
  for (let smaller = size - 1; smaller >= Math.max(10, size - 2); smaller--) {
    document.fontSize(smaller);
    if (!hasOrphan()) return;
  }
  document.fontSize(size);
}

function drawPalette(
  document: PDFKit.PDFDocument,
  bodyFont: string,
  colors: readonly PaletteColor[],
  x: number,
  top: number,
  width: number,
  footer: number,
  columns: number,
): void {
  const heading = (y: number) => {
    document.font("Helvetica").fontSize(9).fillColor("#50554E")
      .text("DNA / COLOR PALETTE", x, y, { characterSpacing: 1.4, lineBreak: false });
    return y + 23;
  };
  let y = heading(top);
  if (!colors.length) {
    document.font(bodyFont).fontSize(11).fillColor("#525750").text("尚未填写色板", x, y);
    return;
  }
  const gutter = 12;
  const cell = Math.min(130, (width - gutter * (columns - 1)) / columns);
  const labelOptions = { width: cell, lineGap: 1 };
  for (let offset = 0; offset < colors.length; offset += columns) {
    const row = colors.slice(offset, offset + columns);
    document.font(bodyFont).fontSize(9);
    const labelHeight = Math.max(...row.map(color => color.name ? document.heightOfString(color.name, labelOptions) : 0));
    const codeOffset = 39 + labelHeight + 3;
    if (y + codeOffset + 12 > footer - 15) {
      document.addPage();
      y = heading(42);
    }
    row.forEach((color, column) => {
      const left = x + column * (cell + gutter);
      document.rect(left, y, cell, 31).fillAndStroke(color.hex, "#BDC1B9");
      if (color.name) document.font(bodyFont).fontSize(9).fillColor("#20221F").text(color.name, left, y + 38, labelOptions);
      document.font("Helvetica").fontSize(8).fillColor("#555A52")
        .text(color.hex.toUpperCase(), left, y + codeOffset, { lineBreak: false });
    });
    y += codeOffset + 28;
  }
}

function useCjkFont(document: PDFKit.PDFDocument, text = ""): string {
  const requiredCharacters = [
    ...new Set(
      [...text].filter((character) => (character.codePointAt(0) ?? 0) > 127),
    ),
  ];
  const configured = process.env.EXPORT_PDF_FONT_PATH?.trim();
  const candidates = configured
    ? [configured]
    : [
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/Deng.ttf",
        "C:/Windows/Fonts/msyh.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
      ].filter((candidate): candidate is string => Boolean(candidate));
  for (const [index, fontPath] of candidates.entries()) {
    if (!existsSync(fontPath)) continue;
    const fontName = `LookbookCJK${index}`;
    try {
      const family = process.env.EXPORT_PDF_FONT_FAMILY?.trim();
      if (family && /\.ttc$/iu.test(fontPath)) {
        document.registerFont(fontName, fontPath, family);
      } else {
        document.registerFont(fontName, fontPath);
      }
      document.font(fontName);
      // PDFKit's embedded font wraps fontkit; loading a Latin font alone is insufficient.
      const embedded = (
        document as PDFKit.PDFDocument & {
          _font?: {
            font?: { hasGlyphForCodePoint?: (codePoint: number) => boolean };
          };
        }
      )._font?.font;
      if (
        requiredCharacters.some(
          (character) =>
            !embedded?.hasGlyphForCodePoint?.(character.codePointAt(0) ?? 0),
        )
      )
        continue;
      return fontName;
    } catch {
      continue;
    }
  }
  document.font("Helvetica");
  if (requiredCharacters.length)
    throw exportFailure(
      "EXPORT_FONT_UNAVAILABLE",
      "导出字体无法完整显示所需文字，请配置支持相应字符的 EXPORT_PDF_FONT_PATH",
    );
  return "Helvetica";
}

export function validateExportFont(): void {
  const document = new PDFDocument({ autoFirstPage: false });
  useCjkFont(document, "服装设计中文");
  document.end();
}

function fileStem(value: string): string {
  return exportNameStem(value).replace(/ /gu, "-");
}

function safeFileName(value: string): string {
  return fileStem(value).slice(0, 80) || "collection";
}

function lookbookFileName(name: string, exportId: string, createdAt: Date): string {
  // Use the job's creation time, not the retry time. The short fingerprint
  // distinguishes files generated for the same collection in the same second.
  const fingerprint = createHash("sha256").update(exportId).digest("hex").slice(0, 8);
  const utc = createdAt.toISOString().slice(0, 19).replace(/[-:]/gu, "") + "Z";
  const suffix = `-lookbook-${utc}-${fingerprint}.pdf`;
  let title = exportNameStem(name) || "collection";
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(title)) title = "_" + title;
  // A filesystem component may hold only 255 UTF-8 bytes. Retain the final
  // collection qualifier as well as its opening words, without splitting glyphs.
  if (Buffer.byteLength(title + suffix) <= 255) return title + suffix;
  const segments = [...graphemes.segment(title)].map(part => part.segment);
  const budget = 255 - Buffer.byteLength("…" + suffix);
  let tail = "";
  for (let index = segments.length - 1; index >= 0; index--) {
    const candidate = segments[index] + tail;
    if (Buffer.byteLength(candidate) > Math.floor(budget / 4)) break;
    tail = candidate;
  }
  let head = "";
  for (const segment of segments) {
    if (Buffer.byteLength(head + segment + tail) > budget) break;
    head += segment;
  }
  return head + "…" + tail + suffix;
}

async function downloadUrl(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw exportFailure(
      "EXPORT_SOURCE_DOWNLOAD_FAILED",
      `原图读取失败（HTTP ${response.status}）`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

function exportFailure(
  code: string,
  message: string,
): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function toExportFailure(error: unknown): { code: string; message: string } {
  if (error instanceof Error) {
    return {
      code:
        "code" in error && typeof error.code === "string"
          ? error.code
          : "EXPORT_RENDER_FAILED",
      message: error.message.slice(0, 1_000),
    };
  }
  return { code: "EXPORT_RENDER_FAILED", message: "导出渲染失败" };
}
