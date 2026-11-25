import {
  Prisma,
  type StudioDocument,
} from "@fashion/db";
import {
  studioDocumentInputSchema,
  type StudioDocumentInput,
  type StudioDocumentView,
  type StudioSummary,
  type StudioAssetView,
} from "@fashion/shared";
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { visibleStudioAssets } from "./studio-asset-visibility";
import type { ZodType } from "zod";
import {
  ProjectAccessPolicy,
  STUDIO_DB,
  type StudioDatabase,
} from "./project-access.policy";

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const conflict = () =>
  new ConflictException({
    code: "REVISION_CONFLICT",
    message: "资料已更新，请刷新后基于最新版本提交",
  });
function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new BadRequestException({
      code: "INVALID_STUDIO_INPUT",
      message: result.error.issues.map((issue) => issue.message).join("；"),
    });
  return result.data;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
@Injectable()
export class StudioService {
  constructor(
    @Inject(STUDIO_DB) private readonly database: StudioDatabase,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
  ) {}

  private async assets(projectId: string): Promise<StudioAssetView[]> {
    const rows = await this.database.designAsset.findMany({
      where: visibleStudioAssets(projectId),
      select: { id: true, url: true, thumbnailUrl: true, sourceFile: { select: { originalName: true } } },
      orderBy: { createdAt: "desc" },
    });
    // Resolve short-lived storage signatures only when the image is requested.
    // Stable app URLs recheck project ownership when accessed.
    return rows.map((row) => {
      const base = "/api/design-assets/" + encodeURIComponent(row.id);
      return {
        id: row.id,
        ...(row.sourceFile?.originalName ? { name: row.sourceFile.originalName } : {}),
        url: base + "/content",
        thumbnailUrl: row.thumbnailUrl ? base + "/thumbnail" : null,
      };
    });
  }
  private documentView(rows: StudioDocument[]): StudioDocumentView {
    const first = rows[0];
    if (!first) throw new NotFoundException("资料不存在");
    return {
      id: first.documentId,
      type: first.type,
      version: first.revision,
      currentRevision: this.revisionView(first),
      revisions: rows.map((row) => this.revisionView(row)),
    };
  }
  private revisionView(row: StudioDocument) {
    const parsed = parse(studioDocumentInputSchema, {
      type: row.type,
      payload: row.payload,
      requestKey: "stored-document",
    });
    return {
      id: row.id,
      revision: row.revision,
      payload: parsed.payload,
      createdAt: row.createdAt.toISOString(),
      createdById: row.createdById,
    };
  }
  async summary(userId: string, projectId: string): Promise<StudioSummary> {
    const permission = await this.access.require(userId, projectId);
    const [docs, collections, assets] = await Promise.all([
      this.database.studioDocument.findMany({
        where: {
          projectId,
        },
        orderBy: [{ revision: "desc" }, { createdAt: "desc" }, { documentId: "asc" }],
      }),
      this.database.collection.findMany({
        where: { projectId },
        select: { id: true, name: true },
      }),
      this.assets(projectId),
    ]);
    const grouped = new Map<string, StudioDocument[]>();
    for (const doc of docs) {
      const group = grouped.get(doc.documentId) ?? [];
      group.push(doc);
      grouped.set(doc.documentId, group);
    }
    const views = Array.from(grouped.values()).map((rows) =>
      this.documentView(rows),
    );
    const ofType = (type: StudioDocumentInput["type"]) =>
      views.filter((view) => view.type === type);
    return {
      capabilities: permission.capabilities,
      slots: ofType("COLLECTION_SLOT"),
      samples: ofType("SAMPLE_ROUND"),
      comments: ofType("COMMENT"),
      patterns: ofType("PRINT_PATTERN"),
      collections,
      assets,
    };
  }

  private async mutate<T extends object>(
    userId: string,
    projectId: string,
    requestKey: string,
    operation: string,
    input: unknown,
    execute: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const fingerprint = createHash("sha256")
      .update(canonical({ operation, input }))
      .digest("hex");
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.database.$transaction(
          async (tx) => {
            await this.access.require(userId, projectId, tx);
            const existing = await tx.studioMutation.findUnique({
              where: {
                projectId_userId_requestKey: { projectId, userId, requestKey },
              },
            });
            if (existing) {
              if (existing.fingerprint !== fingerprint)
                throw new ConflictException({
                  code: "IDEMPOTENCY_KEY_REUSED",
                  message: "相同请求键不能用于不同操作或参数",
                });
              return existing.result as T;
            }
            const result = await execute(tx);
            await tx.studioMutation.create({
              data: {
                projectId,
                userId,
                requestKey,
                fingerprint,
                result: json(result),
              },
            });
            return result;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === "P2034" || error.code === "P2002")
        ) {
          if (attempt < 2) continue;
          throw conflict();
        }
        throw error;
      }
    }
    throw conflict();
  }
  private async assertAssets(
    tx: Prisma.TransactionClient,
    projectId: string,
    assetIds: string[],
  ) {
    const ids = [...new Set(assetIds)];
    if (!ids.length) return;
    const count = await tx.designAsset.count({
      where: { id: { in: ids }, projectId },
    });
    if (count !== ids.length)
      throw new BadRequestException({
        code: "ASSET_PROJECT_MISMATCH",
        message: "图片不存在或不属于此项目",
      });
  }
  async saveDocument(userId: string, projectId: string, body: unknown) {
    const input = parse(studioDocumentInputSchema, body);
    const result = await this.mutate(
      userId,
      projectId,
      input.requestKey,
      "save-document",
      input,
      async (tx) => {
        if (input.type !== "COLLECTION_SLOT")
          throw new GoneException("该功能已停用");
        const previous = input.documentId
          ? await tx.studioDocument.findFirst({
              where: { documentId: input.documentId, projectId },
              orderBy: { revision: "desc" },
            })
          : null;
        if (
          input.documentId &&
          (!previous || previous.revision !== input.expectedVersion)
        )
          throw conflict();
        if (previous && previous.type !== input.type)
          throw new BadRequestException("不能更换资料类型");

        const collection = await tx.collection.findFirst({
          where: { id: input.payload.collectionId, projectId },
        });
        if (!collection)
          throw new BadRequestException("系列不存在或不属于项目");

        const { assetId, status } = input.payload;
        if (assetId) await this.assertAssets(tx, projectId, [assetId]);
        if (status === "DONE" && !assetId)
          throw new BadRequestException("完成的规划位置需要关联设计图片");

        const documentId = previous?.documentId ?? randomUUID();
        await tx.studioDocument.create({
          data: {
            documentId,
            projectId,
            ownerId: previous?.ownerId ?? userId,
            createdById: userId,
            type: input.type,
            revision: (previous?.revision ?? 0) + 1,
            payload: json(input.payload),
            collectionId: collection.id,
          },
        });
        return { id: documentId };
      },
    );
    return this.documentView(
      await this.database.studioDocument.findMany({
        where: { documentId: result.id, projectId },
        orderBy: { revision: "desc" },
      }),
    );
  }
}
