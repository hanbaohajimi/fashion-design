import { DesignAssetOperation, ExportFormat, ExportStatus, Prisma, type PrismaClient } from "@fashion/db";
import { Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { exportNameSearchAlternatives, type GeneratedFileDomain, type ProjectGeneratedFile, type ProjectGeneratedFilePage } from "@fashion/shared";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { S3FileStorage, storedAssetObjectKey } from "../files/storage.service";
import { ExportDelivery } from "../exports/export-delivery";
import { visibleStudioAssets } from "../studio/studio-asset-visibility";
import { findProjectMediaSnapshot } from "../runway/project-canvas-media";
import { decodeGeneratedFileCursor, fileView, generatedFileBoundary, mediaLabels, mergeGeneratedFiles, operationLabels, type GeneratedFileQuery } from "./generated-file-query";

export const PROJECT_GENERATED_FILES_DB = Symbol("PROJECT_GENERATED_FILES_DB");

const liveRunwayRun = { modelSnapshot: { path: ["mode"], equals: "live" } } satisfies Prisma.RunwayRunWhereInput;

@Injectable()
export class ProjectGeneratedFilesService {
  private readonly exportDelivery: ExportDelivery;

  constructor(@Inject(PROJECT_GENERATED_FILES_DB) private readonly db: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
    @Inject(S3FileStorage) private readonly storage: S3FileStorage) {
    this.exportDelivery = new ExportDelivery(db, access, storage);
  }

  async list(userId: string, projectId: string, input: GeneratedFileQuery): Promise<ProjectGeneratedFilePage> {
    await this.access.require(userId, projectId);
    const cursor = decodeGeneratedFileCursor(input.cursor, projectId, input);
    const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }], take = input.limit + 1;
    const q = input.q;
    const contains = { contains: q.replace(/[\\%_]/gu, "\\$&"), mode: "insensitive" as const };
    const assetWhere: Prisma.DesignAssetWhereInput = { AND: [visibleStudioAssets(projectId), { operation: { not: DesignAssetOperation.IMPORTED } },
      generatedFileBoundary(cursor, "asset"), ...(q ? [{ OR: [{ id: contains }, { designStep: { is: { intent: contains } } },
        { operation: { in: Object.entries(operationLabels).filter(([, label]) => label.includes(q)).map(([key]) => key as DesignAssetOperation) } }] }] : [])] };
    const mediaWhere: Prisma.RunwayMediaWhereInput = { projectId, run: liveRunwayRun, AND: [generatedFileBoundary(cursor, "runway"),
      { OR: [{ source: { equals: Prisma.AnyNull } }, { source: { path: ["input"], equals: Prisma.AnyNull } }, { NOT: { source: { path: ["input"], equals: true } } }] },
      ...(input.kind === "all" ? [] : [{ mimeType: { startsWith: `${input.kind}/` } }]),
      ...(q ? [{ OR: [{ id: contains }, { originalName: contains }, { run: { show: { title: contains } } }, { kind: { in: Object.entries(mediaLabels).filter(([, label]) => label.includes(q)).map(([kind]) => kind) } }] }] : [])] };
    const snapshotsWhere: Prisma.ProjectMediaSnapshotWhereInput = {
      projectId,
      AND: [
        generatedFileBoundary(cursor, "runway"),
        ...(input.kind === "all" ? [] : [{ mimeType: { startsWith: `${input.kind}/` } }]),
        ...(q ? [{ OR: [
          { id: contains }, { originalName: contains },
          { kind: { in: Object.entries(mediaLabels).filter(([, label]) => label.includes(q)).map(([kind]) => kind) } },
        ] }] : []),
      ],
    };
    const matchingFallbackFormats = Object.values(ExportFormat).filter(format => `${format} 导出文件`.toLowerCase().includes(q.toLowerCase()));
    const exportWhere: Prisma.ExportJobWhereInput = { projectId, status: { in: [ExportStatus.SUCCEEDED, ExportStatus.EXPIRED] },
      AND: [generatedFileBoundary(cursor, "export"), ...(input.kind === "document" ? [{ format: "PDF" as const }] : input.kind === "image" ? [{ format: { in: ["PNG" as const, "JPG" as const, "WEBP" as const] } }] : []),
        ...(q && !"导出文件".includes(q) ? [{ OR: [
          { id: contains }, { fileName: contains }, { collection: { name: contains } },
          ...exportNameSearchAlternatives(q).map(name => ({ fileName: { contains: name.replace(/[\\%_]/gu, "\\$&"), mode: "insensitive" as const } })),
          ...(matchingFallbackFormats.length ? [{ OR: [{ fileName: null }, { fileName: "" }], format: { in: matchingFallbackFormats } }] : []),
        ] }] : [])] };
    const [assets, media, snapshots, exports] = await Promise.all([
      ["all", "image"].includes(input.kind) ? this.db.designAsset.findMany({ where: assetWhere, orderBy, take, select: { id: true, operation: true, createdAt: true, archivedAt: true, width: true, height: true, designStep: { select: { intent: true } } } }) : [],
      input.kind !== "document" ? this.db.runwayMedia.findMany({ where: mediaWhere, orderBy, take, select: { id: true, kind: true, mimeType: true, createdAt: true, width: true, height: true, durationMs: true, sizeBytes: true, originalName: true, runId: true, run: { select: { showId: true, show: { select: { title: true, archived: true } } } } } }) : [],
      ["all", "video", "audio"].includes(input.kind) ? this.db.projectMediaSnapshot.findMany({
        where: snapshotsWhere, orderBy, take,
        select: { id: true, kind: true, mimeType: true, createdAt: true, width: true, height: true, durationMs: true, sizeBytes: true, originalName: true },
      }) : [],
      ["all", "image", "document"].includes(input.kind) ? this.db.exportJob.findMany({ where: exportWhere, orderBy, take, select: { id: true, createdAt: true, expiresAt: true, status: true, fileName: true, mimeType: true, sizeBytes: true, format: true, objectKey: true, designAssetId: true, collectionId: true } }) : [],
    ]);
    const base = `/${encodeURIComponent(projectId)}`;
    const rows: ProjectGeneratedFile[] = [
      ...assets.map(row => ({ ...fileView("asset", row.id, row.createdAt), title: row.designStep?.intent.trim().slice(0, 160) || operationLabels[row.operation] || "生成图片",
        operation: operationLabels[row.operation] ?? "生成图片", archived: Boolean(row.archivedAt), width: row.width, height: row.height,
        previewUrl: `/api/design-assets/${encodeURIComponent(row.id)}/thumbnail`, contentUrl: `/api/design-assets/${encodeURIComponent(row.id)}/content` })),
      ...media.map(row => ({ ...fileView("runway", row.id, row.createdAt), kind: row.mimeType.startsWith("video/") ? "video" as const : row.mimeType.startsWith("audio/") ? "audio" as const : "image" as const,
        title: `${row.run.show.title} ${mediaLabels[row.kind] ?? row.kind}`, operation: mediaLabels[row.kind] ?? row.kind, mimeType: row.mimeType,
        archived: row.run.show.archived, width: row.width, height: row.height, sizeBytes: row.sizeBytes, durationMs: row.durationMs,
        previewUrl: row.mimeType.startsWith("image/") ? `/api/projects/${encodeURIComponent(projectId)}/runway/media/${encodeURIComponent(row.id)}/content` : null,
        contentUrl: `/api/projects/${encodeURIComponent(projectId)}/runway/media/${encodeURIComponent(row.id)}/content`,
        sourceHref: `${base}/studio?tab=runway&showId=${encodeURIComponent(row.run.showId)}&runId=${encodeURIComponent(row.runId)}` })),
      ...snapshots.map(row => ({
        ...fileView("runway", row.id, row.createdAt), kind: row.mimeType.startsWith("video/") ? "video" as const : "audio" as const,
        title: row.originalName, operation: mediaLabels[row.kind] ?? row.kind, mimeType: row.mimeType,
        width: row.width, height: row.height, sizeBytes: row.sizeBytes, durationMs: row.durationMs,
        contentUrl: `/api/projects/${encodeURIComponent(projectId)}/runway/media/${encodeURIComponent(row.id)}/content`,
      })),
      ...exports.map(row => {
        const expired = row.status === "EXPIRED" || Boolean(row.expiresAt && row.expiresAt.getTime() <= Date.now());
        const ready = !expired && Boolean(row.objectKey && row.expiresAt && row.fileName);
        return { ...fileView("export", row.id, row.createdAt), kind: row.format === "PDF" ? "document" as const : "image" as const, title: row.fileName || `${row.format} 导出文件`, operation: "导出文件",
          status: expired ? "expired" as const : ready ? "ready" as const : "unavailable" as const, mimeType: row.mimeType, sizeBytes: row.sizeBytes, expiresAt: row.expiresAt?.toISOString() ?? null,
          contentUrl: ready ? `/api/exports/${encodeURIComponent(row.id)}/content` : null, sourceHref: row.designAssetId ? `${base}?assetId=${encodeURIComponent(row.designAssetId)}` : row.collectionId ? `${base}?collectionId=${encodeURIComponent(row.collectionId)}` : null };
      }),
    ];
    const result = mergeGeneratedFiles(rows, projectId, input);
    const fileIds = result.items.filter(row => row.domain !== "export").map(row => row.id);
    if (!fileIds.length) return result;
    const nodes = await this.db.$queryRaw<{ fileId: string; nodeId: string }[]>`
      SELECT DISTINCT ON (link.file_id) link.file_id AS "fileId", n.id AS "nodeId"
      FROM workflow_nodes n CROSS JOIN LATERAL (VALUES
        (CASE WHEN jsonb_typeof(n.payload->'assetId') = 'string' THEN 'asset:' || (n.payload->>'assetId') END),
        (CASE WHEN n.type = 'media' AND jsonb_typeof(n.payload->'mediaId') = 'string' THEN 'runway:' || (n.payload->>'mediaId') END)
      ) AS link(file_id)
      WHERE n.project_id = ${projectId} AND n.kind = 'asset' AND link.file_id IN (${Prisma.join(fileIds)})
      ORDER BY link.file_id, n.created_at, n.id`;
    const nodeIds = new Map(nodes.map(node => [node.fileId, node.nodeId]));
    for (const item of result.items) item.nodeId = nodeIds.get(item.id) ?? null;
    return result;
  }

  async download(userId: string, projectId: string, domain: GeneratedFileDomain, id: string) {
    if (domain === "export") return this.exportDelivery.download(userId, id, { projectId });
    await this.access.require(userId, projectId);
    let key: string, fileName: string;
    if (domain === "asset") {
      const asset = await this.db.designAsset.findFirst({ where: { AND: [visibleStudioAssets(projectId), { id, operation: { not: DesignAssetOperation.IMPORTED } }] } });
      if (!asset) throw new NotFoundException("生成文件不存在或不可访问");
      const storedKey = storedAssetObjectKey(asset.url);
      if (!storedKey) throw new NotFoundException("历史外部图片未保存在项目中，暂不能下载原文件。");
      key = storedKey;
      const head = await this.fileHead(key);
      const extension: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/avif": "avif", "image/heic": "heic", "image/heif": "heif" };
      fileName = `${operationLabels[asset.operation] ?? "生成图片"}-${id}.${extension[head.contentType ?? ""] ?? "bin"}`;
    } else {
      const generated = await this.db.runwayMedia.findFirst({ where: { id, projectId, run: liveRunwayRun } });
      const media = generated ?? await findProjectMediaSnapshot(this.db, projectId, id);
      if (!media || (generated?.source as Record<string, unknown>)?.input === true) throw new NotFoundException("生成文件不存在或不可访问");
      key = media.objectKey;
      fileName = media.originalName;
      await this.fileHead(key, media.sizeBytes);
    }
    await this.access.require(userId, projectId);
    try {
      return { url: await this.storage.createDownloadUrl(key, 60, fileName), fileName };
    } catch {
      throw new ServiceUnavailableException("文件暂时无法读取，请稍后重试；生成记录仍已保留。");
    }
  }

  private async fileHead(key: string, expectedSize?: number) {
    try {
      const head = await this.storage.head(key);
      if (head.contentLength < 1 || (expectedSize !== undefined && head.contentLength !== expectedSize)) throw new Error("File size mismatch");
      return head;
    }
    catch { throw new ServiceUnavailableException("文件暂时无法读取，请稍后重试；生成记录仍已保留。"); }
  }
}
