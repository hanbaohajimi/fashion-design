import { ProjectAccessPolicy } from "../studio/project-access.policy";
import {
  ExportFormat,
  ExportAspect,
  ExportQuality,
  ExportStatus,
  Prisma,
  appendWorkflowOutbox,
  type PrismaClient,
} from "@fashion/db";
import { EXPORT_RETENTION_MS, STANDARD_EXPORT_MAX_EDGE } from "@fashion/shared";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash } from "node:crypto";

import type { CreateExportInput } from "./exports.schemas";
import type { ExportJobs } from "./export-queue.service";
import type { FileStorage } from "../files/storage.service";
import { deliveryRecord, ExportDelivery } from "./export-delivery";
import { captureLookbook } from "./lookbook-snapshot";

export const EXPORTS_DB = Symbol("EXPORTS_DB");
export const EXPORT_JOBS = Symbol("EXPORT_JOBS");
export const EXPORT_STORAGE = Symbol("EXPORT_STORAGE");

const MIME_BY_FORMAT = {
  [ExportFormat.JPG]: "image/jpeg",
  [ExportFormat.PDF]: "application/pdf",
  [ExportFormat.PNG]: "image/png",
  [ExportFormat.WEBP]: "image/webp",
} as const;

@Injectable()
export class ExportsService {
  private readonly delivery: ExportDelivery;

  constructor(
    @Inject(EXPORTS_DB) private readonly database: PrismaClient,
    @Inject(EXPORT_JOBS) private readonly jobs: ExportJobs,
    @Inject(EXPORT_STORAGE) storage: FileStorage,
    @Inject(ProjectAccessPolicy)
    private readonly access: ProjectAccessPolicy = new ProjectAccessPolicy(database),
  ) {
    this.delivery = new ExportDelivery(database, this.access, storage);
  }

  async capabilities(userId: string) {
    const user = await this.database.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException({
        code: "USER_NOT_FOUND",
        message: "用户不存在",
      });
    }
    return {
      downloadLinkHours: EXPORT_RETENTION_MS / 3_600_000,
    };
  }

  async list(
    userId: string,
    input: {
      projectId: string;
      sourceType: "asset" | "collection";
      sourceId: string;
      page: number;
      limit: number;
    },
  ) {
    await this.access.require(userId, input.projectId);
    const where: Prisma.ExportJobWhereInput = {
      projectId: input.projectId,
      ...(input.sourceType === "asset"
        ? { designAssetId: input.sourceId }
        : { collectionId: input.sourceId }),
    };
    const [rows, total] = await Promise.all([
      this.database.exportJob.findMany({
        omit: { lookbookSnapshot: true },
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      this.database.exportJob.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page: input.page,
      hasMore: input.page * input.limit < total,
    };
  }

  async create(userId: string, input: CreateExportInput, requestKey?: string) {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const replay = async () => {
      if (!requestKey) return null;
      const previous = await this.database.exportJob.findUnique({
        omit: { lookbookSnapshot: true },
        where: { userId_requestKey: { userId, requestKey } },
      });
      if (previous && previous.requestFingerprint !== fingerprint)
        throw new ConflictException({
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "该导出编号已用于不同参数",
        });
      return previous;
    };
    const previous = await replay();
    if (previous) {
      await this.access.require(userId, previous.projectId);
      return this.toView(previous);
    }
    const user = await this.database.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException({
        code: "USER_NOT_FOUND",
        message: "用户不存在",
      });
    }
    const source =
      input.sourceType === "asset"
        ? await this.ownedAsset(userId, input.assetId)
        : await this.ownedCollection(userId, input.collectionId);
    const format = toFormat(input.format);
    const aspect = input.sourceType === "asset"
      ? toAspect(input.aspect)
      : ExportAspect.ORIGINAL;
    const quality =
      input.quality === "high" ? ExportQuality.HIGH : ExportQuality.STANDARD;
    const maxEdge =
      quality === ExportQuality.STANDARD ? STANDARD_EXPORT_MAX_EDGE : null;
    let exportJob;
    try {
      exportJob = await this.database.$transaction(async (tx) => {
        await this.access.require(userId, source.projectId, tx);
        const created = await tx.exportJob.create({
          omit: { lookbookSnapshot: true },
          data: {
            ...(input.sourceType === "asset"
              ? { designAssetId: input.assetId }
              : { collectionId: input.collectionId, lookbookSnapshot: await captureLookbook(tx, userId, source.projectId, input.collectionId) }),
            format,
            aspect,
            maxEdge,
            projectId: source.projectId,
            quality,
            userId,
            watermark: false,
            ...(requestKey
              ? { requestKey, requestFingerprint: fingerprint }
              : {}),
          },
        });
        await appendWorkflowOutbox(tx, {
          projectId: source.projectId,
          eventKey: `export:${created.id}:dispatch`,
          eventType: "export.dispatch",
          payload: { exportId: created.id },
        });
        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const concurrent = await replay();
        if (concurrent) {
          await this.access.require(userId, concurrent.projectId);
          return this.toView(concurrent);
        }
      }
      throw error;
    }
    await this.jobs.enqueue(exportJob.id).catch(() => undefined);
    return this.toView(exportJob);
  }

  async get(userId: string, exportId: string) {
    const exportJob = await this.delivery.readableJob(userId, exportId);
    const view = this.toView(exportJob);
    return {
      ...view,
      downloadUrl: view.status === "succeeded"
        ? "/api/exports/" + encodeURIComponent(exportJob.id) + "/content"
        : null,
      retryAllowed: view.status === "expired" || view.status === "failed",
    };
  }

  async downloadUrl(userId: string, exportId: string): Promise<string> {
    return (await this.delivery.download(userId, exportId)).url;
  }

  private async ownedAsset(userId: string, assetId: string) {
    const asset = await this.database.designAsset.findUnique({
      where: { id: assetId },
      select: {
        projectId: true,
        project: {
          select: {
            deletedAt: true,
            workspace: { select: { ownerId: true } },
          },
        },
      },
    });
    if (!asset || asset.project.deletedAt) {
      throw new NotFoundException({
        code: "EXPORT_ASSET_NOT_FOUND",
        message: "待导出的原始 Look 不存在",
      });
    }
    await this.access.require(userId, asset.projectId);
    return asset;
  }

  private async ownedCollection(userId: string, collectionId: string) {
    const collection = await this.database.collection.findUnique({
      where: { id: collectionId },
      select: {
        projectId: true,
        project: {
          select: {
            deletedAt: true,
            workspace: { select: { ownerId: true } },
          },
        },
      },
    });
    if (!collection || collection.project.deletedAt) {
      throw new NotFoundException({
        code: "EXPORT_COLLECTION_NOT_FOUND",
        message: "待导出的系列不存在",
      });
    }
    await this.access.require(userId, collection.projectId);
    return collection;
  }

  private toView(record: {
    readonly completedAt: Date | null;
    readonly createdAt: Date;
    readonly errorCode: string | null;
    readonly errorMessage: string | null;
    readonly expiresAt: Date | null;
    readonly fileName: string | null;
    readonly objectKey: string | null;
    readonly format: ExportFormat;
    readonly aspect?: ExportAspect;
    readonly id: string;
    readonly maxEdge: number | null;
    readonly lookbookVersion: Prisma.JsonValue | null;
    readonly mimeType: string | null;
    readonly quality: ExportQuality;
    readonly sizeBytes: number | null;
    readonly status: ExportStatus;
  }) {
    const exportJob = deliveryRecord(record);
    const version = exportJob.lookbookVersion;
    return {
      ...(version && typeof version === "object" && !Array.isArray(version) &&
        typeof version.collectionName === "string" && typeof version.lookCount === "number" && version.lookCount > 0
        ? { lookbookVersion: { collectionName: version.collectionName, lookCount: version.lookCount } } : {}),
      completedAt: exportJob.completedAt,
      createdAt: exportJob.createdAt,
      error: exportJob.errorMessage
        ? { code: exportJob.errorCode, message: exportJob.errorMessage }
        : null,
      expiresAt: exportJob.expiresAt,
      fileName: exportJob.fileName,
      format: exportJob.format.toLowerCase(),
      aspect: exportJob.aspect?.toLowerCase() ?? "original",
      id: exportJob.id,
      maxEdge: exportJob.maxEdge,
      mimeType: exportJob.mimeType ?? MIME_BY_FORMAT[exportJob.format],
      quality: exportJob.quality.toLowerCase(),
      sizeBytes: exportJob.sizeBytes,
      status: exportJob.status.toLowerCase(),
    };
  }
}

function toFormat(format: CreateExportInput["format"]): ExportFormat {
  return {
    jpg: ExportFormat.JPG,
    pdf: ExportFormat.PDF,
    png: ExportFormat.PNG,
    webp: ExportFormat.WEBP,
  }[format];
}

function toAspect(aspect: Extract<CreateExportInput, { sourceType: "asset" }>["aspect"] | undefined): ExportAspect {
  return {
    original: ExportAspect.ORIGINAL,
    square: ExportAspect.SQUARE,
    landscape: ExportAspect.LANDSCAPE,
    portrait: ExportAspect.PORTRAIT,
  }[aspect ?? "original"];
}
