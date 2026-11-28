import { ProjectAccessPolicy } from "../studio/project-access.policy";
import {
  CollectionVariationAxis,
  GenerationTaskStatus,
  Prisma,
  appendGenerationTerminalOutbox,
  type PrismaClient,
} from "@fashion/db";
import { generationImageInputLimitError, type AiGenerationRequest } from "@fashion/ai";
import type { DesignStepSnapshot, GenerationTaskEvent } from "@fashion/shared";
import { privateStorageObjectKey } from "@fashion/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { withoutMaterialPurpose } from "@fashion/shared";

import type { CreateCollectionLookInput } from "../collections/collections.schemas";
import type { CompiledGenInput } from "./compiler/compiler.types";
import { S3FileStorage } from "../files/storage.service";
import { requireProjectFile } from "../files/project-file-access";
import { captureGenerationImageSources } from "./generation-image-sources";
import {
  ContextCompilerService,
  type ContextCompilerOptions,
} from "./compiler/context-compiler.service";
import {
  generationCreateRequestSchema,
  type GenerationCreateRequest,
  type GenerationListQuery,
} from "./generation.schemas";

export const GENERATION_DB = Symbol("GENERATION_DB");
export const GENERATION_JOBS = Symbol("GENERATION_JOBS");
const PRESENTATION_POLICY_VERSION = 1;
const GARMENT_ONLY_POSITIVE_CONSTRAINT =
  "Presentation constraint, highest priority: create a garment-only design or product image. " +
  "Show the garment without any human wearer. Use an isolated garment, flat lay, hanger, " +
  "dress form, ghost mannequin, or technical fashion illustration as appropriate. " +
  "Do not use on-model, try-on, portrait, runway-model, or lifestyle-model presentation.";
const GARMENT_ONLY_NEGATIVE_TERMS = [
  "human",
  "person",
  "people",
  "fashion model",
  "wearer",
  "model wearing garment",
  "try-on",
  "on-body clothing",
  "portrait",
  "face",
  "head",
  "hands",
  "arms",
  "legs",
  "visible skin",
  "runway model",
  "lifestyle fashion photography",
] as const;

type PresentationMode = "garment_only" | "on_model" | "preserve_source";

interface PresentationPolicy {
  readonly matchedSignals: readonly string[];
  readonly mode: PresentationMode;
  readonly version: typeof PRESENTATION_POLICY_VERSION;
}

type GenerationDatabase = Pick<PrismaClient, "$transaction" | "designAsset" | "fileAsset" | "generationTask" | "project">;

export interface GenerationJobs {
  enqueue(taskId: string, userId: string): Promise<void>;
  cancel(taskId: string): Promise<void>;
}

export interface GenerationTaskView {
  readonly id: string;
  readonly status: Lowercase<keyof typeof GenerationTaskStatus>;
  readonly taskType: string;
  readonly request: GenerationCreateRequest | null;
  readonly compiledPrompt: unknown;
  readonly output: unknown;
  readonly error: {
    readonly code: string;
    readonly message: string;
  } | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface GenerationTaskListView {
  readonly items: readonly GenerationTaskView[];
  readonly nextCursor: string | null;
}

export interface CollectionGenerationContext {
  readonly collectionId: string;
  readonly garmentTypeCode?: string;
  readonly garmentTypeLabel?: string;
  readonly lookRequest?: CreateCollectionLookInput;
  readonly slotKey?: string;
  readonly variationAxis: CollectionVariationAxis;
}

interface ExistingGenerationTask {
  readonly compiledPrompt: Prisma.JsonValue | null;
  readonly id: string;
  readonly status: GenerationTaskStatus;
  readonly userId: string;
}

interface InpaintReferenceSelection {
  projectId: string;
  parentAssetId: string;
  urls: string[];
  maskUrl: string;
}

type GenerationAdmission =
  | { readonly kind: "created"; readonly taskId: string }
  | { readonly kind: "existing"; readonly task: ExistingGenerationTask };

@Injectable()
export class GenerationService {
  private readonly logger = new Logger(GenerationService.name);

  constructor(
    @Inject(GENERATION_DB) private readonly database: GenerationDatabase,
    @Inject(GENERATION_JOBS) private readonly jobs: GenerationJobs,
    @Inject(ContextCompilerService)
    private readonly compiler: ContextCompilerService,
    @Inject(S3FileStorage)
    private readonly storage: S3FileStorage,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy = new ProjectAccessPolicy(database),
  ) {}

  async create(
    userId: string,
    request: GenerationCreateRequest,
    idempotencyKey: string = randomUUID(),
    rawUserIntent: string = request.prompt,
  ): Promise<{ taskId: string }> {
    return this.createTask(
      userId,
      request,
      idempotencyKey,
      undefined,
      rawUserIntent,
    );
  }

  async createFromAgent(
    userId: string,
    request: GenerationCreateRequest,
    idempotencyKey: string,
    rawUserIntent: string,
    frozenCompiled?: CompiledGenInput,
  ): Promise<{ taskId: string }> {
    return this.createTask(
      userId,
      request,
      idempotencyKey,
      undefined,
      rawUserIntent,
      { modelCalls: "skip" },
      frozenCompiled,
    );
  }

  /** Explicit try-on action with frozen sources and no assistant/compiler model call. */
  async createFittingRoomFront(
    userId: string,
    input: { projectId: string; sourceAssetIds: string[]; prompt: string; snapshotId: string },
    idempotencyKey: string,
  ): Promise<{ taskId: string }> {
    await this.access.require(userId, input.projectId);
    const ids = [...new Set(input.sourceAssetIds)];
    if (!ids.length || input.sourceAssetIds.length > 16) throw new BadRequestException("试穿需要 1–16 张参考图片");
    if (!input.prompt.trim() || input.prompt.length > 4000) throw new BadRequestException("单品说明与搭配要求需在 4000 字以内，请明确缩短后再提交");
    const assets = await this.database.designAsset.findMany({ where: { id: { in: ids }, projectId: input.projectId, archivedAt: null } });
    if (assets.length !== ids.length) throw new BadRequestException("参考图片已移除或不属于当前项目");
    const ordered = input.sourceAssetIds.map((id) => {
      const asset = assets.find((asset) => asset.id === id);
      if (!asset) throw new BadRequestException("参考图片已移除");
      return asset;
    });
    const primary = ordered[0];
    if (!primary) throw new BadRequestException("缺少原始参考图片");
    const compiled: CompiledGenInput = {
      version: 1, mode: "board_guided", positivePrompt: input.prompt, negativePrompt: "unwanted text, watermark, altered garment details",
      sources: ordered.map((asset, index) => ({ elementId: asset.id, assetId: asset.id, role: index === 0 ? "edit_source" : "garment_ref", title: index === 0 ? "原始参考" : `单品参考 ${index}` })),
      palette: [], paletteReferences: [], styleReferences: [], silhouetteReferences: [], fabricReferences: [], fabricInputs: [], patternReferences: [], detailReferences: [], avoidLabels: [], notes: [], enhancement: "keywords",
    };
    return this.createTask(userId, {
      projectId: input.projectId, parentAssetId: primary.id, taskType: "i2i", prompt: input.prompt,
      referenceImageUrl: primary.url, referenceImageUrls: ordered.map((asset) => asset.url),
      width: 1024, height: 1536, outputFormat: "png",
    }, idempotencyKey, undefined, input.prompt, { modelCalls: "skip" }, compiled,
    { assetUrls: ordered.map((asset) => asset.url), snapshotId: input.snapshotId });
  }

  async resumeQueuedTask(userId: string, taskId: string): Promise<void> {
    const task = await this.database.generationTask.findUnique({
      where: { id: taskId },
      select: { id: true, userId: true, status: true, projectId: true },
    });
    if (!task)
      throw new NotFoundException({
        code: "TASK_NOT_FOUND",
        message: "生成任务不存在",
      });
    if (task.projectId) await this.access.require(userId, task.projectId);
    else if (task.userId !== userId)
      throw new ForbiddenException({
        code: "TASK_FORBIDDEN",
        message: "无权访问生成任务",
      });
    if (task.status !== GenerationTaskStatus.QUEUED) return;
    await this.dispatchAcceptedTask(task.id, task.userId);
  }

  async createForCollection(
    userId: string,
    request: GenerationCreateRequest,
    context: CollectionGenerationContext,
    idempotencyKey: string = randomUUID(),
  ): Promise<{ taskId: string }> {
    return this.createTask(
      userId,
      request,
      idempotencyKey,
      context,
      request.prompt,
    );
  }

  private async createTask(
    userId: string,
    request: GenerationCreateRequest,
    idempotencyKey: string,
    context?: CollectionGenerationContext,
    rawUserIntent: string = request.prompt,
    compilerOptions: ContextCompilerOptions = {},
    frozenCompiled?: CompiledGenInput,
    fittingRoom?: { assetUrls: string[]; snapshotId: string },
  ): Promise<{ taskId: string }> {
    const project = request.projectId ? await this.access.require(userId, request.projectId) : null;
    assertImageInputLimit(request);
    const selection = multiInpaintReferenceSelection(request);
    const taskId = createHash("sha256")
      .update(`${userId}\0${idempotencyKey}`)
      .digest("hex");
    const presentationPolicy: PresentationPolicy = fittingRoom ? {
      mode: "on_model", matchedSignals: ["fitting-room-front"],
      version: PRESENTATION_POLICY_VERSION,
    } : { mode: "preserve_source", matchedSignals: [], version: PRESENTATION_POLICY_VERSION };
    const existing = await this.database.generationTask.findUnique({
      where: { id: taskId },
      select: { compiledPrompt: true, id: true, status: true, userId: true },
    });
    if (existing?.userId === userId) {
      return this.replayExistingTask(existing, userId, replayFingerprint(existing, request, context, presentationPolicy), selection);
    }

    if (project?.archived) throw archivedGenerationProject();
    const inpaintReferences = selection ? await this.assertInpaintReferences(selection) : undefined;
    const suppliedPrompt =
      frozenCompiled ??
      (compilerOptions.modelCalls
        ? await this.compiler.compile(
            userId,
            request.projectId,
            rawUserIntent,
            request.shapeIds,
            compilerOptions,
          )
        : await this.compiler.compile(
            userId,
            request.projectId,
            rawUserIntent,
            request.shapeIds,
          ));
    // Trusted module snapshots preserve their explicit instructions and real source
    // identities. Retired purpose channels never participate in a fresh request.
    const compiledPrompt: CompiledGenInput = {
      ...suppliedPrompt, referencePolicy: "instruction", positivePrompt: frozenCompiled || request.shapeIds?.length ? suppliedPrompt.positivePrompt : rawUserIntent,
      sources: (suppliedPrompt.sources ?? []).map((source) => { const clean = withoutMaterialPurpose(source); return { ...clean, role: clean.role ?? "reference" }; }),
      styleReferences: [], silhouetteReferences: [], fabricReferences: [], fabricInputs: [], patternReferences: [], detailReferences: [], paletteReferences: [], avoidLabels: [],
    };
    const requestFingerprint = generationRequestFingerprint(
      request,
      context,
      presentationPolicy,
    );
    const parentAsset = await this.assertParentAsset(
      userId,
      request.projectId,
      request.parentAssetId,
    );
    const providerRequest = { ...request };
    delete providerRequest.parentAssetId;
    delete providerRequest.projectId;
    delete providerRequest.shapeIds;
    const parentObjectKey = parentAsset ? objectKeyFrom(parentAsset.url) : null;
    const inpaintSource = request.taskType === "inpaint" ? {
      version: 1 as const,
      sourceObjectKey: parentObjectKey ?? await this.inpaintObjectKey(userId, request.projectId, request.referenceImageUrl, false),
      maskObjectKey: inpaintReferences ? objectKeyFrom(inpaintReferences.mask.url)
        : await this.inpaintObjectKey(userId, request.projectId, request.maskImageUrl, true),
    } : undefined;
    if (inpaintSource && providerRequest.taskType === "inpaint") {
      if (inpaintSource.sourceObjectKey) replaceProviderSource(providerRequest, await this.storage.createDownloadUrl(inpaintSource.sourceObjectKey, 24 * 60 * 60));
      if (inpaintSource.maskObjectKey) providerRequest.maskImageUrl = await this.storage.createDownloadUrl(inpaintSource.maskObjectKey, 24 * 60 * 60);
    }
    if (fittingRoom && providerRequest.taskType === "i2i") {
      providerRequest.referenceImageUrls = await Promise.all(fittingRoom.assetUrls.map(async (url) => {
        const key = objectKeyFrom(url);
        if (!key) throw new BadRequestException("试穿参考图片必须保存在私有存储中");
        return this.storage.createDownloadUrl(key, 24 * 60 * 60);
      }));
      const primaryReference = providerRequest.referenceImageUrls[0];
      if (!primaryReference) throw new BadRequestException("缺少试穿参考图");
      providerRequest.referenceImageUrl = primaryReference;
    }
    if (parentObjectKey && "referenceImageUrl" in providerRequest) {
      const source = await this.storage.createDownloadUrl(
        parentObjectKey,
        24 * 60 * 60,
      );
      replaceProviderSource(providerRequest, source);
    }
    if (inpaintReferences && providerRequest.taskType === "inpaint") {
      const signed = await Promise.all(
        [...inpaintReferences.images, inpaintReferences.mask].map((asset) => {
          const key = objectKeyFrom(asset.url);
          if (!key) throw new BadRequestException("局部编辑参考与蒙版必须是当前项目私有资产");
          return this.storage.createDownloadUrl(key, 24 * 60 * 60);
        }),
      );
      const primaryReference = signed[0];
      const maskReference = signed.at(-1);
      if (!primaryReference || !maskReference)
        throw new BadRequestException("缺少局部编辑参考图或蒙版");
      providerRequest.referenceImageUrls = signed.slice(0, -1);
      replaceProviderSource(providerRequest, primaryReference);
      providerRequest.maskImageUrl = maskReference;
    }
    providerRequest.referencePolicy = "instruction";
    if (providerRequest.referenceImages) {
      providerRequest.referenceImages = providerRequest.referenceImages.map(({ order, url }) => ({ order, url }));
    } else if (providerRequest.referenceImageUrls === undefined && compiledPrompt.orderedReferences?.length) {
      providerRequest.referenceImages = compiledPrompt.orderedReferences.map((reference, index) => ({ order: reference.order ?? index, url: reference.imageUrl }));
      providerRequest.referenceImageUrls = providerRequest.referenceImages.map((reference) => reference.url);
    }
    assertImageInputLimit(providerRequest);
    const imageSources = await captureGenerationImageSources(
      this.database, this.access, userId, request.projectId, providerRequest,
    );
    const providerPrompts = fittingRoom
      ? applyPresentationPolicy(compiledPrompt.positivePrompt, request.negativePrompt, compiledPrompt.negativePrompt, presentationPolicy)
      : { positivePrompt: compiledPrompt.positivePrompt, negativePrompt: request.negativePrompt ?? "" };
    const input: AiGenerationRequest = {
      ...providerRequest,
      negativePrompt: providerPrompts.negativePrompt,
      prompt: providerPrompts.positivePrompt,
    };
    const persistedCompiledPrompt = {
      ...compiledPrompt,
      ...(context ? { collectionContext: context } : {}),
      presentationPolicy,
      request,
      requestFingerprint,
      ...(imageSources ? { imageSources } : {}),
      ...(inpaintSource ? { inpaintSource: {
        version: 1,
        ...(inpaintSource.sourceObjectKey ? { sourceObjectKey: inpaintSource.sourceObjectKey } : {}),
        ...(inpaintSource.maskObjectKey ? { maskObjectKey: inpaintSource.maskObjectKey } : {}),
      } } : {}),
    };
    const generationInputs = [...new Map((compiledPrompt.sources ?? []).flatMap((source) => source.fabricId ? [[`${source.elementId}:${source.fabricId}`, { boardElementId: source.elementId, fabricId: source.fabricId, tags: source.tags ?? [] }] as const] : [])).values()];
    const stepSnapshot: DesignStepSnapshot = {
      version: 1,
      sources: [
        ...(compiledPrompt.sources ?? []),
        ...(inpaintReferences
          ? [...inpaintReferences.images, inpaintReferences.mask]
              .filter(
                (asset) =>
                  asset.id !== request.parentAssetId &&
                  !compiledPrompt.sources?.some((source) => source.assetId === asset.id),
              )
              .map((asset) => ({
                elementId: asset.id,
                assetId: asset.id,
                role: "detail_ref",
                title: asset.id === inpaintReferences.mask.id ? "局部编辑蒙版" : "局部编辑细节参考",
              }))
          : []),
        ...(request.parentAssetId &&
        !compiledPrompt.sources?.some(
          (source) => source.assetId === request.parentAssetId,
        )
          ? [
              {
                elementId: request.parentAssetId,
                assetId: request.parentAssetId,
                role: "edit_source",
                title: "编辑来源",
              },
            ]
          : []),
      ],
      constraints: {
        palette: compiledPrompt.palette ?? [],
        notes: compiledPrompt.notes ?? [],
        avoidLabels: compiledPrompt.avoidLabels ?? [],
        fabricTerms: [
          ...new Set(
            compiledPrompt.fabricReferences?.flatMap((reference) => [
              ...reference.labels,
            ]) ?? [],
          ),
        ],
      },
      parameters: {
        ...(fittingRoom ? { outfitSnapshotId: fittingRoom.snapshotId } : {}),
        taskType: request.taskType,
        prompt: input.prompt,
        negativePrompt: input.negativePrompt ?? "",
        width: request.width,
        height: request.height,
        ...(request.quality ? { quality: request.quality } : {}),
        ...(context
          ? {
              collectionId: context.collectionId,
              variationAxis: context.variationAxis,
            }
          : {}),
      },
    };

    const admission = await this.database.$transaction(
      async (transaction): Promise<GenerationAdmission> => {
        // Serialize idempotency and collection slot checks for this account.
        const [user] = await transaction.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT id FROM users
          WHERE id = ${userId} AND deleted_at IS NULL
          FOR NO KEY UPDATE
        `);
        if (!user) {
          throw new NotFoundException({ code: "USER_NOT_FOUND", message: "用户不存在" });
        }
        if (request.projectId) {
          // Keep archive and admission ordered through commit, after the account lock.
          await transaction.$queryRaw(Prisma.sql`SELECT id FROM projects WHERE id = ${request.projectId} FOR SHARE`);
        }
        const currentProject = request.projectId ? await this.access.require(userId, request.projectId, transaction) : null;
        const concurrent = await transaction.generationTask.findUnique({
          where: { id: taskId },
          select: {
            compiledPrompt: true,
            id: true,
            status: true,
            userId: true,
          },
        });
        if (concurrent?.userId === userId) {
          return { kind: "existing", task: concurrent };
        }
        if (currentProject?.archived) throw archivedGenerationProject();
        if (context?.slotKey) {
          const slot = { collectionId: context.collectionId, slotKey: context.slotKey };
          const [look, task] = await Promise.all([
            transaction.collectionLook.findFirst({ where: slot, select: { designAssetId: true } }),
            transaction.generationTask.findFirst({
              where: {
                ...slot,
                status: { in: [GenerationTaskStatus.QUEUED, GenerationTaskStatus.RUNNING, GenerationTaskStatus.SUCCEEDED] },
              },
              select: { id: true },
            }),
          ]);
          if (look || task) {
            throw new ConflictException({
              code: "COLLECTION_SLOT_ALREADY_EXISTS",
              message: "该系列槽位已生成或正在生成，请勿重复提交",
            });
          }
        }

        const task = await transaction.generationTask.create({
          data: {
            id: taskId,
            compiledPrompt:
              persistedCompiledPrompt as unknown as Prisma.InputJsonValue,
            input: input as Prisma.InputJsonValue,
            ...(request.parentAssetId
              ? { parentAssetId: request.parentAssetId }
              : {}),
            ...(request.projectId ? { projectId: request.projectId } : {}),
            ...(request.projectId
              ? {
                  designStep: {
                    create: {
                      projectId: request.projectId,
                      actor: fittingRoom ? "fitting-room" : context
                        ? "collection"
                        : compilerOptions.modelCalls === "skip"
                          ? "agent"
                          : "manual",
                      tool: fittingRoom ? "fitting-room-front" : request.taskType,
                      intent: rawUserIntent,
                      inputSnapshot:
                        stepSnapshot as unknown as Prisma.InputJsonValue,
                    },
                  },
                }
              : {}),
            ...(context
              ? {
                  collectionId: context.collectionId,
                  variationAxis: context.variationAxis,
                  ...(context.garmentTypeCode
                    ? { garmentTypeCode: context.garmentTypeCode }
                    : {}),
                  ...(context.garmentTypeLabel
                    ? { garmentTypeLabel: context.garmentTypeLabel }
                    : {}),
                  ...(context.slotKey ? { slotKey: context.slotKey } : {}),
                }
              : {}),
            ...(generationInputs.length
              ? {
                  generationInputs: {
                    create: generationInputs.map((generationInput) => ({
                      boardElementId: generationInput.boardElementId,
                      fabricId: generationInput.fabricId,
                      inputType: "fabric",

                      tagsSnapshot: [...generationInput.tags],

                    })),
                  },
                }
              : {}),
            status: GenerationTaskStatus.QUEUED,
            taskType: input.taskType,
            userId,
          },
          select: { id: true },
        });
        if (request.projectId) await transaction.$queryRaw(Prisma.sql`
          INSERT INTO workflow_outbox (id, project_id, event_key, event_type, generation_task_id, payload, updated_at)
          VALUES (${randomUUID()}, ${request.projectId}, ${`generation:${task.id}:dispatch`}, 'generation.dispatch', ${task.id},
            ${JSON.stringify({ taskId: task.id, userId })}::jsonb, NOW()) ON CONFLICT (event_key) DO NOTHING RETURNING id`);
        return { kind: "created", taskId: task.id };
      },
    );
    if (admission.kind === "existing") {
      return this.replayExistingTask(
        admission.task,
        userId,
        replayFingerprint(admission.task, request, context, presentationPolicy),
        selection,
      );
    }

    await this.dispatchAcceptedTask(admission.taskId, userId);
    return { taskId: admission.taskId };
  }

  private async dispatchAcceptedTask(taskId: string, userId: string): Promise<void> {
    try {
      await this.jobs.enqueue(taskId, userId);
    } catch {
      // TaskDispatchService reconciles every persisted QUEUED task, including projectless tasks.
      this.logger.warn(`生成任务 ${taskId} 已受理，等待队列恢复后派发`);
    }
  }

  private async replayExistingTask(
    task: ExistingGenerationTask,
    userId: string,
    requestFingerprint: string,
    selection?: InpaintReferenceSelection,
  ): Promise<{ taskId: string }> {
    const persistedFingerprint = compiledPromptFingerprint(task.compiledPrompt);
    if (
      persistedFingerprint !== null &&
      persistedFingerprint !== requestFingerprint
    ) {
      throw new ConflictException({
        code: "IDEMPOTENCY_KEY_REUSED",
        message: "该幂等键已用于不同的生成请求",
      });
    }

    // Only an exact, previously accepted request may refer to archived inputs.
    // Legacy tasks without a stored fingerprint still require active references.
    if (selection) await this.assertInpaintReferences(selection, persistedFingerprint !== null);
    if (task.status === GenerationTaskStatus.QUEUED) {
      await this.dispatchAcceptedTask(task.id, userId);
    }
    return { taskId: task.id };
  }

  private async assertInpaintReferences(
    { projectId, parentAssetId, urls, maskUrl }: InpaintReferenceSelection,
    includeArchived = false,
  ) {
    const assets = await this.database.designAsset.findMany({
      where: { projectId, ...(includeArchived ? {} : { archivedAt: null }), url: { in: [...new Set([...urls, maskUrl])] } },
      select: { id: true, url: true },
    });
    const ordered = urls.map((url, index) => assets.find((asset) =>
      asset.url === url && (index > 0 || asset.id === parentAssetId)));
    const mask = assets.find((asset) => asset.url === maskUrl);
    if (!mask || ordered.some((asset) => !asset))
      throw new BadRequestException("局部编辑参考或蒙版已移除或不属于当前项目");
    const images = ordered.filter((asset) => asset !== undefined);
    return { images, mask };
  }

  private async inpaintObjectKey(userId: string, projectId: string | undefined, url: string, mask: boolean): Promise<string | null> {
    const key = privateStorageObjectKey(url, { endpoint: process.env.S3_ENDPOINT, bucket: process.env.S3_BUCKET, cdnOrigin: process.env.ASSET_CDN_ORIGIN });
    if (!key) return null; // Legacy public URLs are validated and frozen by the worker.
    const maskPrefix = `temporary/masks/${userId}/`;
    if (mask && key.startsWith(maskPrefix) && /^[\da-f-]{36}\.png$/iu.test(key.slice(maskPrefix.length))) return key;
    if (projectId) {
      const asset = await this.database.designAsset.findFirst({ where: { projectId, archivedAt: null, url: `s3://${key}` } });
      if (asset) return key;
    }
    const file = await this.database.fileAsset.findUnique({ where: { objectKey: key } });
    if (file && file.status === "READY" && file.mimeType.startsWith("image/")) {
      await requireProjectFile(this.database, this.access, userId, file.id, projectId);
      return key;
    }
    throw new BadRequestException("局部编辑原图或蒙版不可用，请重新选择当前项目中的图片");
  }

  private async assertParentAsset(
    userId: string,
    projectId: string | undefined,
    parentAssetId: string | undefined,
  ): Promise<{ readonly url: string } | null> {
    if (!parentAssetId) return null;
    if (!projectId) {
      throw new BadRequestException({
        code: "PARENT_ASSET_REQUIRES_PROJECT",
        message: "血缘资产必须关联项目",
      });
    }
    const parent = await this.database.designAsset.findUnique({
      where: { id: parentAssetId },
      include: {
        project: {
          select: {
            workspace: { select: { ownerId: true } },
          },
        },
      },
    });
    if (!parent) {
      throw new NotFoundException({
        code: "DESIGN_ASSET_NOT_FOUND",
        message: "父资产不存在",
      });
    }
    await this.access.require(userId, projectId);
    if (parent.projectId !== projectId) {
      throw new BadRequestException({
        code: "ASSET_PROJECT_MISMATCH",
        message: "父资产不属于当前项目",
      });
    }
    return { url: parent.url };
  }

  async get(userId: string, taskId: string): Promise<GenerationTaskView> {
    const task = await this.database.generationTask.findFirst({
      where: { id: taskId },
    });
    return this.toView(await this.readableTask(userId, task));
  }

  async getEvent(userId: string, taskId: string): Promise<GenerationTaskEvent> {
    const row = await this.database.generationTask.findFirst({
      where: { id: taskId },
      select: { id: true, userId: true, projectId: true, status: true, updatedAt: true },
    });
    const task = await this.readableTask(userId, row);
    return {
      taskId: task.id,
      status: task.status.toLowerCase() as GenerationTaskEvent["status"],
      timestamp: task.updatedAt.toISOString(),
    };
  }

  private async readableTask<T extends { projectId: string | null; userId: string }>(
    userId: string,
    task: T | null,
  ): Promise<T> {
    if (!task) {
      throw new NotFoundException({
        code: "GENERATION_TASK_NOT_FOUND",
        message: "生成任务不存在",
      });
    }
    if (task.projectId) await this.access.require(userId, task.projectId);
    else if (task.userId !== userId) throw new ForbiddenException("无权读取该任务");
    return task;
  }

  async list(
    userId: string,
    query: GenerationListQuery,
  ): Promise<GenerationTaskListView> {
    userId=(await this.access.require(userId,query.projectId)).ownerId;
    const cursor = query.cursor
      ? await this.database.generationTask.findFirst({
          where: {
            id: query.cursor,
            projectId: query.projectId,
            userId,
          },
          select: {
            createdAt: true,
            id: true,
          },
        })
      : null;
    if (query.cursor && !cursor) {
      throw new BadRequestException({
        code: "INVALID_GENERATION_CURSOR",
        message: "生成任务游标无效",
      });
    }

    const tasks = await this.database.generationTask.findMany({
      where: {
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                {
                  createdAt: cursor.createdAt,
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
        projectId: query.projectId,
        userId,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    const hasNextPage = tasks.length > query.limit;
    const visibleTasks = hasNextPage ? tasks.slice(0, query.limit) : tasks;

    return {
      items: visibleTasks.map((task) => this.toView(task)),
      nextCursor: hasNextPage ? (visibleTasks.at(-1)?.id ?? null) : null,
    };
  }

  async cancel(userId: string, taskId: string): Promise<GenerationTaskView> {
    const task = await this.database.generationTask.findFirst({
      where: { id: taskId },
    });
    if (!task) {
      throw new NotFoundException({
        code: "GENERATION_TASK_NOT_FOUND",
        message: "生成任务不存在",
      });
    }

    if(task.projectId) await this.access.require(userId,task.projectId);
    else if(task.userId!==userId) throw new ForbiddenException("无权修改该任务");
    userId=task.userId;
    if (
      task.status === GenerationTaskStatus.QUEUED ||
      task.status === GenerationTaskStatus.RUNNING
    ) {
      const canceledAt = new Date();
      const { canceled, current } = await this.database.$transaction(async (transaction) => {
      const canceled = await transaction.generationTask.updateMany({
        where: {
          id: task.id,
          status: {
            in: [GenerationTaskStatus.QUEUED, GenerationTaskStatus.RUNNING],
          },
          userId,
        },
        data: {
          canceledAt,
          completedAt: canceledAt,
          errorCode: null,
          errorMessage: null,
          status: GenerationTaskStatus.CANCELED,
        },
      });
      const current = await transaction.generationTask.findFirst({
        where: { id: taskId, userId },
      });
      if (!current) {
        throw new NotFoundException({
          code: "GENERATION_TASK_NOT_FOUND",
          message: "生成任务不存在",
        });
      }
      if (current.status === GenerationTaskStatus.CANCELED) await appendGenerationTerminalOutbox(transaction, { taskId, status: "CANCELED" });
      return { canceled, current };
      });
      if (canceled.count === 1) {
        await this.jobs.cancel(task.id).catch(() => undefined);
      }
      return this.toView(current);
    }

    return this.toView(task);
  }

  async setCandidateDisposition(
    userId: string,
    taskId: string,
    index: number,
    disposition: "adopted" | "dismissed",
  ): Promise<GenerationTaskView> {
    return this.database.$transaction(async (tx) => {
      // All candidates share one JSON column. Read it after locking the row
      // so simultaneous choices on different images are merged.
      await tx.$queryRaw`SELECT id FROM generation_tasks WHERE id = ${taskId} FOR UPDATE`;
      const task = await tx.generationTask.findFirst({ where: { id: taskId } });
      if (!task) {
        throw new NotFoundException({
          code: "GENERATION_TASK_NOT_FOUND",
          message: "生成任务不存在",
        });
      }
      if (task.projectId) await this.access.require(userId, task.projectId, tx);
      else if (task.userId !== userId) throw new ForbiddenException("无权修改该任务");
      const output = jsonObject(task.output);
      if (!Array.isArray(output?.images) || !Number.isInteger(index) || index < 0 || index >= output.images.length) {
        throw new BadRequestException({
          code: "GENERATION_CANDIDATE_NOT_FOUND",
          message: "生成候选不存在",
        });
      }
      const existingDispositions = jsonObject(output.candidateDispositions ?? null);
      if (existingDispositions?.[index] === disposition) return this.toView(task);
      const updated = await tx.generationTask.update({
        data: { output: {
          ...output,
          candidateDispositions: { ...existingDispositions, [index]: disposition },
        } },
        where: { id: taskId },
      });
      return this.toView(updated);
    });
  }

  private toView(task: {
    id: string;
    status: GenerationTaskStatus;
    taskType: string;
    input: Prisma.JsonValue;
    compiledPrompt: Prisma.JsonValue | null;
    projectId: string | null;
    parentAssetId: string | null;
    output: Prisma.JsonValue | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): GenerationTaskView {
    return {
      id: task.id,
      status: task.status.toLowerCase() as GenerationTaskView["status"],
      taskType: task.taskType,
      request: withoutMaterialPurpose(recoverGenerationRequest(task)),
      compiledPrompt: withoutMaterialPurpose(task.compiledPrompt),
      output: task.output,
      error:
        task.errorCode && task.errorMessage
          ? { code: task.errorCode, message: task.errorMessage }
          : null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }
}

function replaceProviderSource(request: AiGenerationRequest, source: string): void {
  const previousSource = request.referenceImageUrl;
  request.referenceImageUrl = source;
  if (request.referenceImageUrls) request.referenceImageUrls = request.referenceImageUrls.map(url => url === previousSource ? source : url);
  if (request.referenceImages) request.referenceImages = request.referenceImages.map(reference => reference.url === previousSource ? { ...reference, url: source } : reference);
}

function assertImageInputLimit(request: AiGenerationRequest): void {
  // Feedback preparation adds a numbered copy beside the unchanged source.
  const reservedImages = request.taskType === "i2i" && (request.imageEdit?.intent === "feedback" || request.imageEdit?.intent === "markup") ? 1 : 0;
  const message = generationImageInputLimitError(request, reservedImages);
  if (message) throw new BadRequestException({ code: "INVALID_REQUEST", message });
}

function archivedGenerationProject(): ForbiddenException {
  return new ForbiddenException({ code: "PROJECT_ARCHIVED", message: "项目已归档，请先恢复项目后继续生成" });
}

function multiInpaintReferenceSelection(request: GenerationCreateRequest): InpaintReferenceSelection | undefined {
  if (request.taskType !== "inpaint" || !request.referenceImageUrls) return undefined;
  const urls = request.referenceImageUrls;
  if (!request.projectId || !request.parentAssetId)
    throw new BadRequestException("多参考局部编辑必须关联项目及原始父资产");
  if (!urls.length || urls.length > 16)
    throw new BadRequestException("局部编辑需要 1–16 张参考图片");
  if ([...urls, request.maskImageUrl].some((url) => !objectKeyFrom(url)))
    throw new BadRequestException("局部编辑参考与蒙版必须是当前项目私有资产");
  if (urls[0] !== request.referenceImageUrl)
    throw new BadRequestException("蒙版必须对应第一张原始父资产，不能以细节参考替换");
  return { projectId: request.projectId, parentAssetId: request.parentAssetId, urls, maskUrl: request.maskImageUrl };
}

function recoverGenerationRequest(task: {
  readonly compiledPrompt: Prisma.JsonValue | null;
  readonly input: Prisma.JsonValue;
  readonly parentAssetId: string | null;
  readonly projectId: string | null;
  readonly taskType: string;
}): GenerationCreateRequest | null {
  const compiledPrompt = jsonObject(task.compiledPrompt);
  const persisted = generationCreateRequestSchema.safeParse(
    compiledPrompt?.request,
  );
  if (persisted.success) {
    return persisted.data;
  }

  const input = jsonObject(task.input);
  if (!input) return null;
  const candidate: Record<string, unknown> = {
    ...input,
    taskType:
      typeof input.taskType === "string" ? input.taskType : task.taskType,
  };
  if (
    typeof candidate.prompt !== "string" &&
    typeof compiledPrompt?.positivePrompt === "string"
  ) {
    candidate.prompt = compiledPrompt.positivePrompt;
  }
  if (
    candidate.negativePrompt === undefined &&
    typeof compiledPrompt?.negativePrompt === "string"
  ) {
    candidate.negativePrompt = compiledPrompt.negativePrompt;
  }
  if (task.projectId) {
    candidate.projectId = task.projectId;
  }
  if (task.parentAssetId) {
    candidate.parentAssetId = task.parentAssetId;
  }

  const recovered = generationCreateRequestSchema.safeParse(candidate);
  return recovered.success ? recovered.data : null;
}

function jsonObject(value: Prisma.JsonValue | null): Prisma.JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

function objectKeyFrom(value: string | undefined): string | null {
  return value?.startsWith("s3://") ? value.slice("s3://".length) : null;
}

function compiledPromptFingerprint(
  value: Prisma.JsonValue | null,
): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const fingerprint = value.requestFingerprint;
  return typeof fingerprint === "string" ? fingerprint : null;
}

function generationRequestFingerprint(
  request: GenerationCreateRequest,
  context: CollectionGenerationContext | undefined,
  presentationPolicy: PresentationPolicy,
): string {
  if (context?.lookRequest) {
    // An identical submission keeps its identity after DNA changes or URL renewal.
    return createHash("sha256").update(stableJson({
      collectionId: context.collectionId,
      look: context.lookRequest,
    })).digest("hex");
  }
  return createHash("sha256")
    .update(
      stableJson({
        context: context ?? null,
        presentationPolicy: {
          mode: presentationPolicy.mode,
          version: presentationPolicy.version,
        },
        request,
      }),
    )
    .digest("hex");
}

function replayFingerprint(
  task: ExistingGenerationTask,
  request: GenerationCreateRequest,
  context: CollectionGenerationContext | undefined,
  policy: PresentationPolicy,
): string {
  const saved = jsonObject(task.compiledPrompt);
  const priorPolicy = jsonObject(saved?.presentationPolicy ?? null);
  const storedPolicy = priorPolicy?.version === PRESENTATION_POLICY_VERSION &&
    ["on_model", "garment_only", "preserve_source"].includes(String(priorPolicy.mode))
    ? priorPolicy as unknown as PresentationPolicy : policy;
  if (context) {
    const { lookRequest, ...legacyContext } = context;
    if (lookRequest && !jsonObject(saved?.collectionContext ?? null)?.lookRequest) {
      // Earlier Look tasks hashed the expanded prompt and short-lived signed URL.
      const previousRequest = jsonObject(saved?.request ?? null);
      const referenceImageUrl = previousRequest?.referenceImageUrl;
      const comparable = request.taskType === "i2i" && typeof referenceImageUrl === "string"
        ? { ...request, referenceImageUrl } : request;
      return generationRequestFingerprint(comparable, legacyContext, storedPolicy);
    }
  }
  return generationRequestFingerprint(request, context, storedPolicy);
}

function applyPresentationPolicy(
  positivePrompt: string,
  requestNegativePrompt: string | undefined,
  compiledNegativePrompt: string,
  policy: PresentationPolicy,
): { readonly negativePrompt: string; readonly positivePrompt: string } {
  const garmentOnly = policy.mode === "garment_only";
  return {
    negativePrompt: joinUniquePromptSections(
      [
        garmentOnly ? GARMENT_ONLY_NEGATIVE_TERMS.join(", ") : null,
        requestNegativePrompt,
        compiledNegativePrompt,
      ],
      ", ",
      3_000,
    ),
    positivePrompt: joinUniquePromptSections(
      [garmentOnly ? GARMENT_ONLY_POSITIVE_CONSTRAINT : null, positivePrompt],
      "\n\n",
      4_000,
    ),
  };
}

function joinUniquePromptSections(
  values: readonly (string | null | undefined)[],
  separator: string,
  limit: number,
): string {
  const seen = new Set<string>();
  const sections = values.flatMap((value) => {
    const cleaned = value?.trim();
    if (!cleaned) return [];
    const key = cleaned.toLocaleLowerCase("en-US");
    if (seen.has(key)) return [];
    seen.add(key);
    return [cleaned];
  });
  return sections.join(separator).slice(0, limit);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
  return `{${entries.join(",")}}`;
}
