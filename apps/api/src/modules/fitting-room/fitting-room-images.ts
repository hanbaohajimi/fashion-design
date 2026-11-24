import { DesignAssetOperation, Prisma, type FittingModel, type PrismaClient } from "@fashion/db";
import { fittingFigure } from "@fashion/ai";
import {
  FITTING_ROOM_FIGURE_VERSION, FITTING_ROOM_ORIGIN,
  fittingProjectImageSchema,
  privateStorageObjectKey,
  type FittingAccountModel,
  type FittingBoundModel,
  type FittingImageView,
  type FittingModelBind,
  type FittingModelPreview,
  type FittingModelSave,
  type FittingPage,
  type FittingProjectImage,
} from "@fashion/shared";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { S3FileStorage, isObjectNotFoundError } from "../files/storage.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { visibleStudioAssets } from "../studio/studio-asset-visibility";
import { fittingModelPresets, type FittingModelPreset } from "./fitting-model-presets";

export const FITTING_ROOM_DB = Symbol("FITTING_ROOM_DB");
const PAGE_SIZE = 24;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MODEL_TOOL = "fitting-room-model";
const IMPORT_TOOL = "fitting-room-reference";
const DEFAULT_SOURCE_VERSION = "senzhi-default-v1";
const DEFAULT_MODEL_URL = "/api/fitting-room/models/default/preview";
export const fittingFigureUrl = (projectId: string, id: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/fitting-room/figures/${encodeURIComponent(id)}`;
const digest = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const order = [{ createdAt: "desc" }, { id: "desc" }] as const;

export function fittingStorageKey(url: string): string | null {
  return privateStorageObjectKey(url, {
    endpoint: process.env.S3_ENDPOINT,
    bucket: process.env.S3_BUCKET,
    cdnOrigin: process.env.ASSET_CDN_ORIGIN,
  });
}

type SourceImage = { key: string; name: string; parentAssetId?: string };
type Cursor = { id: string; createdAt: Date };
type ModelParameters = { source?: FittingProjectImage; accountModelId?: string; presetModelId?: string };

function page<T extends { id: string }>(items: T[]): FittingPage<T> {
  return {
    items: items.slice(0, PAGE_SIZE),
    nextCursor: items.length > PAGE_SIZE ? items[PAGE_SIZE - 1]?.id ?? null : null,
  };
}
const assetView = (id: string, name: string): FittingImageView => ({
  kind: "asset", id, name, url: `/api/design-assets/${id}/content`,
  thumbnailUrl: `/api/design-assets/${id}/thumbnail`,
});
const fileView = (id: string, name: string): FittingImageView => ({
  kind: "file", id, name, url: `/api/files/${id}/content`,
  thumbnailUrl: `/api/files/${id}/thumbnail/256`,
});
const runwayView = (projectId: string, id: string, name: string): FittingImageView => {
  const url = `/api/projects/${projectId}/runway/media/${id}/content`;
  return { kind: "runway", id, name, url, thumbnailUrl: url };
};
const generatedRunway: Prisma.RunwayMediaWhereInput = {
  OR: [
    { source: { equals: Prisma.AnyNull } },
    { source: { path: ["input"], equals: Prisma.AnyNull } },
    { NOT: { source: { path: ["input"], equals: true } } },
  ],
};

@Injectable()
export class FittingRoomImages {
  private readonly pendingFigures = new Map<string, Promise<{ bytes: Buffer; mimeType: string }>>();
  constructor(
    @Inject(FITTING_ROOM_DB) private readonly db: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
    @Inject(S3FileStorage) private readonly storage: S3FileStorage,
  ) {}

  async requireEdit(userId: string, projectId: string, tx?: Prisma.TransactionClient) {
    const permission = await this.access.require(userId, projectId, tx);
    if (permission.archived || !permission.capabilities.edit) throw new ConflictException("当前项目仅可查看试衣记录");
    return permission;
  }

  defaultModel(projectId: string): FittingBoundModel {
    return { id: digest(projectId, DEFAULT_SOURCE_VERSION), name: "默认模特",
      url: "/api/fitting-room/models/default/figure", thumbnailUrl: DEFAULT_MODEL_URL };
  }

  readDefault(): Promise<Buffer> {
    return readFile(resolve(__dirname, "../../../assets/fitting-room/default-model.webp"));
  }

  readDefaultFigure(): Promise<Buffer> {
    return readFile(resolve(__dirname, "../../../assets/fitting-room/default-figure.webp"));
  }

  presetModels(): FittingModelPreview[] {
    return fittingModelPresets.map(({ id, name }) => ({
      id, name, thumbnailUrl: `/api/fitting-room/models/${id}/preview?thumbnail=1`,
    }));
  }

  private readPreset(preset: FittingModelPreset, thumbnail = false): Promise<Buffer> {
    const suffix = thumbnail ? "-thumbnail.webp" : ".webp";
    return readFile(resolve(__dirname, "../../../assets/fitting-room/presets", preset.id + suffix));
  }

  async figure(userId: string, projectId: string, id: string) {
    await this.access.require(userId, projectId);
    const row = await this.db.designAsset.findFirst({
      where: { id, projectId, archivedAt: null },
      select: { url: true, generationTaskId: true, designStep: { select: { tool: true } } },
    });
    const source = row && fittingStorageKey(row.url);
    if (!row || !source) throw new NotFoundException("找不到这张试衣图");
    if (row.designStep?.tool !== MODEL_TOOL) {
      const run = row.generationTaskId && await this.db.wardrobeTryOn.findFirst({
        where: { projectId, taskId: row.generationTaskId, snapshot: { outfit: { origin: FITTING_ROOM_ORIGIN } } },
        select: { id: true },
      });
      if (!run) throw new NotFoundException("找不到这张试衣图");
    }
    return this.cachedFigure(`projects/${projectId}/${id}`, async () => fittingFigure((await this.readObject(source)).bytes));
  }

  cachedFigure(path: string, render: () => Promise<Buffer>) {
    const key = `fitting-room/figures/${FITTING_ROOM_FIGURE_VERSION}/${path}.webp`;
    const found = this.pendingFigures.get(key);
    if (found) return found;
    const task = (async () => {
      try { return await this.readObject(key); }
      catch (error) { if (!isObjectNotFoundError(error)) throw error; }
      const bytes = await render();
      await this.put(key, bytes);
      return { bytes, mimeType: "image/webp" };
    })().finally(() => this.pendingFigures.delete(key));
    this.pendingFigures.set(key, task);
    return task;
  }

  private projectAssets(projectId: string): Prisma.DesignAssetWhereInput {
    return {
      AND: [visibleStudioAssets(projectId), {
        archivedAt: null,
        OR: [
          { designStep: { is: null } },
          { designStep: { is: { tool: { notIn: [MODEL_TOOL, IMPORT_TOOL, "fitting-room-crop"] } } } },
        ],
      }],
    };
  }

  private async projectFiles(ownerId: string, projectId: string): Promise<Prisma.FileAssetWhereInput> {
    const references = await this.db.workflowNode.findMany({
      where: { projectId, kind: "asset", type: "reference_image" },
      select: { payload: true },
    });
    const ids = references.flatMap(({ payload }) =>
      payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.fileAssetId === "string"
        ? [payload.fileAssetId] : []);
    return {
      ownerId, status: "READY", mimeType: { startsWith: "image/" },
      OR: [
        { id: { in: ids } },
        { boardElements: { some: { projectId, deletedAt: null } } },
        { designAssets: { some: { projectId, archivedAt: null } } },
      ],
    };
  }

  async projectImages(userId: string, projectId: string, kind: FittingProjectImage["kind"], usage: "model" | "garment", cursor?: string) {
    const { ownerId } = await this.access.require(userId, projectId);
    const paging = { orderBy: [...order], take: PAGE_SIZE + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) };
    if (kind === "asset") {
      const assets = await this.db.designAsset.findMany({ where: this.projectAssets(projectId), ...paging,
        select: { id: true, designStep: { select: { intent: true } } } });
      return page(assets.map(asset => assetView(asset.id, asset.designStep?.intent.trim().slice(0, 72) || "项目图片")));
    }
    if (kind === "file") {
      const files = await this.db.fileAsset.findMany({ where: await this.projectFiles(ownerId, projectId), ...paging,
        select: { id: true, originalName: true } });
      return page(files.map(file => fileView(file.id, file.originalName)));
    }
    const media = await this.db.runwayMedia.findMany({ where: {
      projectId, kind: usage === "model" ? "model" : "cloth", mimeType: { startsWith: "image/" },
    }, ...paging, select: { id: true, originalName: true } });
    return page(media.map(image => runwayView(projectId, image.id, image.originalName)));
  }

  private async source(userId: string, projectId: string, source: FittingProjectImage): Promise<SourceImage> {
    const { ownerId } = await this.access.require(userId, projectId);
    if (source.kind === "asset") {
      const asset = await this.db.designAsset.findFirst({
        where: { id: source.id, ...this.projectAssets(projectId) },
        select: { id: true, url: true, designStep: { select: { intent: true } } },
      });
      const key = asset && fittingStorageKey(asset.url);
      if (asset && key) return { key, name: asset.designStep?.intent.trim().slice(0, 72) || "项目图片", parentAssetId: asset.id };
    } else if (source.kind === "file") {
      const file = await this.db.fileAsset.findFirst({ where: { id: source.id, ...await this.projectFiles(ownerId, projectId) } });
      if (file) return { key: file.objectKey, name: file.originalName };
    } else {
      const image = await this.db.runwayMedia.findFirst({
        where: { id: source.id, projectId, kind: { in: ["model", "cloth"] }, mimeType: { startsWith: "image/" } },
      });
      if (image) return { key: image.objectKey, name: image.originalName };
    }
    throw new NotFoundException("项目中找不到可用的来源图片");
  }

  async projectImage(userId: string, projectId: string, input: FittingProjectImage): Promise<FittingImageView> {
    const source = await this.source(userId, projectId, input);
    if (input.kind === "asset") return assetView(input.id, source.name);
    if (input.kind === "file") return fileView(input.id, source.name);
    return runwayView(projectId, input.id, source.name);
  }


  async readObject(key: string, maxBytes = MAX_IMAGE_BYTES) {
    const head = await this.storage.head(key);
    if (head.contentLength <= 0 || head.contentLength > maxBytes) throw new BadRequestException("文件为空或超过读取大小");
    const bytes = Buffer.from(await this.storage.readPrefix(key, head.contentLength));
    if (bytes.length !== head.contentLength) throw new Error("读取的文件内容不完整");
    return { bytes, mimeType: head.contentType ?? "application/octet-stream" };
  }

  private async normalize(image: Buffer) {
    try {
      return await sharp(image, { limitInputPixels: 35_000_000 })
        .autoOrient().resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 94 }).toBuffer({ resolveWithObject: true });
    } catch {
      throw new BadRequestException("图片无法解码，请选择清晰的 JPEG、PNG 或 WebP 图片");
    }
  }

  private put(key: string, bytes: Buffer) {
    return this.storage.uploadBuffer(key, bytes, "image/webp", createHash("sha256").update(bytes).digest("base64"));
  }

  private readBound(projectId: string, id: string) {
    return this.db.designAsset.findFirst({
      where: { id, projectId, archivedAt: null, designStep: { is: { tool: MODEL_TOOL } } },
      select: { designStep: { select: { inputSnapshot: true, intent: true } } },
    });
  }

  async boundModel(userId: string, projectId: string, id: string): Promise<FittingBoundModel> {
    await this.access.require(userId, projectId);
    const initial = this.defaultModel(projectId);
    if (id === initial.id) return initial;
    const row = await this.readBound(projectId, id);
    const step = row?.designStep;
    if (!step) throw new NotFoundException("所选模特已不可用，请重新选择");
    const stored = (step.inputSnapshot as { parameters?: Partial<ModelParameters> } | null)?.parameters;
    const source = fittingProjectImageSchema.safeParse(stored?.source);
    return {
      ...assetView(id, step.intent), name: step.intent, url: fittingFigureUrl(projectId, id),
      ...(stored?.accountModelId ? { accountModelId: stored.accountModelId } : {}),
      ...(stored?.presetModelId ? { presetModelId: stored.presetModelId } : {}),
      ...(source.success ? { source: source.data } : {}),
    };
  }

  private async storeProjectImage(
    userId: string, projectId: string, id: string, tool: string, name: string, bytes: Buffer,
    parameters: ModelParameters,
    parentAssetId?: string,
  ) {
    const image = await this.normalize(bytes);
    const key = `fitting-room/projects/${projectId}/${id}.webp`;
    await this.put(key, image.data);
    await this.db.$transaction(async tx => {
      await this.requireEdit(userId, projectId, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${id}))`;
      await tx.designAsset.upsert({
        where: { id }, update: {},
        create: {
          id, projectId, operation: DesignAssetOperation.IMPORTED, rootAssetId: id,
          ...(parentAssetId ? { parentAssetId } : {}),
          width: image.info.width, height: image.info.height,
          url: `s3://${key}`, thumbnailUrl: `s3://${key}`,
          designStep: { create: {
            projectId, actor: "fitting-room", tool, intent: name,
            inputSnapshot: JSON.parse(JSON.stringify({ version: 1, sources: [], parameters })) as Prisma.InputJsonValue,
          } },
        },
      });
    });
  }

  async garmentAsset(userId: string, projectId: string, input: FittingProjectImage) {
    await this.requireEdit(userId, projectId);
    const source = await this.source(userId, projectId, input);
    if (source.parentAssetId) {
      const asset = await this.db.designAsset.findUniqueOrThrow({ where: { id: source.parentAssetId }, select: { url: true } });
      if (asset.url.startsWith("s3://")) return source.parentAssetId;
    }
    const id = digest(projectId, IMPORT_TOOL, input.kind, input.id);
    if (!await this.db.designAsset.findUnique({ where: { id } })) {
      await this.storeProjectImage(userId, projectId, id, IMPORT_TOOL, source.name,
        (await this.readObject(source.key)).bytes, { source: input }, source.parentAssetId);
    }
    return id;
  }

  private modelView(row: Pick<FittingModel, "id" | "name">): FittingAccountModel {
    const url = `/api/fitting-room/models/${row.id}/preview`;
    return { id: row.id, name: row.name, url, thumbnailUrl: `${url}?thumbnail=1` };
  }

  private async generatedModel(userId: string, sourceId: string) {
    const image = await this.db.runwayMedia.findFirst({
      where: { id: sourceId, kind: "model", mimeType: { startsWith: "image/" }, run: { userId },
        project: this.access.readableWhere(userId), AND: [generatedRunway] },
      select: { id: true, projectId: true, originalName: true, objectKey: true },
    });
    if (!image) throw new NotFoundException("这张生成模特图已不可用");
    return image;
  }

  async models(userId: string, cursor?: string): Promise<FittingPage<FittingAccountModel>> {
    let boundary: Cursor | undefined;
    if (cursor) {
      const owner = { ownerId: userId };
      const entry = cursor.startsWith("runway:")
        ? await this.db.runwayMedia.findFirst({ where: { id: cursor.slice(7), run: { userId } }, select: { createdAt: true } })
        : await this.db.fittingModel.findFirst({ where: { id: cursor, ...owner }, select: { createdAt: true } });
      if (!entry) throw new BadRequestException("模特列表已更新，请重新读取");
      boundary = { id: cursor, createdAt: entry.createdAt };
    }
    const sources = await this.db.fittingModel.findMany({ where: { ownerId: userId, sourceKind: "runway" }, select: { sourceId: true } });
    const notLater = boundary ? { createdAt: { lte: boundary.createdAt } } : {};
    const [saved, runway] = await Promise.all([
      this.db.fittingModel.findMany({ where: { ownerId: userId, archivedAt: null, ...notLater,
        ...(boundary && !boundary.id.startsWith("runway:") ? { OR: [
          { createdAt: { lt: boundary.createdAt } }, { createdAt: boundary.createdAt, id: { lt: boundary.id } },
        ] } : {}),
      }, orderBy: [...order], take: PAGE_SIZE + 1 }),
      this.db.runwayMedia.findMany({ where: {
        kind: "model", mimeType: { startsWith: "image/" }, run: { userId },
        project: this.access.readableWhere(userId), id: { notIn: sources.map(row => row.sourceId) }, ...notLater,
        AND: [generatedRunway, ...(boundary?.id.startsWith("runway:") ? [{ OR: [
          { createdAt: { lt: boundary.createdAt } }, { createdAt: boundary.createdAt, id: { lt: boundary.id.slice(7) } },
        ] }] : boundary ? [{ createdAt: { lt: boundary.createdAt } }] : [])],
      }, orderBy: [...order], take: PAGE_SIZE + 1 }),
    ]);
    return page([
      ...saved.map(row => ({ ...this.modelView(row), createdAt: row.createdAt })),
      ...runway.map(row => {
        const view = runwayView(row.projectId, row.id, row.originalName);
        return { id: `runway:${row.id}`, name: view.name, url: view.url, thumbnailUrl: view.thumbnailUrl, createdAt: row.createdAt };
      }),
    ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .map(({ id, name, url, thumbnailUrl }) => ({ id, name, url, thumbnailUrl })));
  }

  async saveModel(userId: string, input: FittingModelSave) {
    await this.requireEdit(userId, input.projectId);
    const source = await this.source(userId, input.projectId, input.source);
    return this.modelView(await this.persistModel(userId, input.source, source.key, input.name ?? source.name, true));
  }

  private async persistModel(userId: string, source: FittingProjectImage, key: string, name: string, restore = false) {
    const id = digest(userId, source.kind, source.id);
    const previous = await this.db.fittingModel.findUnique({ where: { id } });
    if (previous) {
      if (restore && previous.archivedAt) return this.db.fittingModel.update({ where: { id }, data: { archivedAt: null } });
      return previous;
    }
    const { data } = await this.normalize((await this.readObject(key)).bytes);
    const base = `fitting-room/accounts/${userId}/${id}`;
    const objectKey = `${base}/model.webp`;
    const thumbnailKey = `${base}/thumbnail.webp`;
    const thumbnail = await sharp(data).resize({ height: 256, withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    await Promise.all([this.put(objectKey, data), this.put(thumbnailKey, thumbnail)]);
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${id}))`;
      return tx.fittingModel.upsert({
        where: { id }, update: {}, create: {
          id, ownerId: userId, name: name.trim().slice(0, 120) || "我的模特",
          objectKey, thumbnailKey, sourceKind: source.kind, sourceId: source.id,
        },
      });
    });
  }

  async archiveModel(userId: string, id: string) {
    if (id.startsWith("runway:")) {
      const image = await this.generatedModel(userId, id.slice(7));
      const row = await this.persistModel(userId, { kind: "runway", id: image.id }, image.objectKey, image.originalName);
      id = row.id;
    }
    const result = await this.db.fittingModel.updateMany({
      where: { id, ownerId: userId }, data: { archivedAt: new Date() },
    });
    if (!result.count) throw new NotFoundException("找不到账号中的模特");
  }

  async modelImage(userId: string, id: string, thumbnail: boolean) {
    const preset = fittingModelPresets.find(entry => entry.id === id);
    if (preset) return { bytes: await this.readPreset(preset, thumbnail), mimeType: "image/webp" };
    const row = await this.db.fittingModel.findFirst({ where: { id, ownerId: userId, archivedAt: null } });
    if (!row) throw new NotFoundException("找不到账号中的模特");
    return this.readObject(thumbnail ? row.thumbnailKey : row.objectKey);
  }

  async bind(userId: string, projectId: string, model: FittingModelBind["model"]): Promise<FittingBoundModel> {
    await this.requireEdit(userId, projectId);
    if (model.kind === "default") {
      const view = this.defaultModel(projectId);
      if (!await this.readBound(projectId, view.id)) {
        await this.storeProjectImage(userId, projectId, view.id, MODEL_TOOL, view.name, await this.readDefault(), {});
      }
      return view;
    }
    if (model.kind === "preset") {
      const preset = fittingModelPresets.find(entry => entry.id === model.id);
      if (!preset) throw new NotFoundException("所选内置模特已不可用，请重新选择");
      const id = digest(projectId, MODEL_TOOL, "preset", preset.id);
      if (!await this.readBound(projectId, id)) {
        await this.storeProjectImage(userId, projectId, id, MODEL_TOOL, preset.name,
          await this.readPreset(preset), { presetModelId: preset.id });
      }
      return this.boundModel(userId, projectId, id);
    }
    if (model.kind === "account") {
      let id = model.id;
      if (id.startsWith("runway:")) {
        const source = await this.generatedModel(userId, id.slice(7));
        const row = await this.persistModel(userId, { id: source.id, kind: "runway" }, source.objectKey, source.originalName);
        id = row.id;
      }
      const entry = await this.db.fittingModel.findFirst({ where: { id, ownerId: userId, archivedAt: null } });
      if (!entry) throw new NotFoundException("找不到账号中的模特");
      const boundId = digest(projectId, MODEL_TOOL, "account", id);
      if (!await this.readBound(projectId, boundId)) {
        await this.storeProjectImage(userId, projectId, boundId, MODEL_TOOL, entry.name,
          (await this.readObject(entry.objectKey)).bytes, { accountModelId: id });
      }
      return this.boundModel(userId, projectId, boundId);
    }
    const source = await this.source(userId, projectId, model);
    const id = digest(projectId, MODEL_TOOL, model.kind, model.id);
    if (!await this.readBound(projectId, id)) {
      await this.storeProjectImage(userId, projectId, id, MODEL_TOOL, source.name,
        (await this.readObject(source.key)).bytes, { source: model }, source.parentAssetId);
    }
    return this.boundModel(userId, projectId, id);
  }
}
