import {
  AiProviderError,
  aiGenerationRequestSchema,
  aiProviderJobSchema,
  type AiProviderJob,
  type AiProviderResult,
  type AiRuntimeService,
} from "@fashion/ai";
import {
  ContentModerationStatus,
  DesignAssetOperation,
  GenerationTaskStatus,
  Prisma,
  SimilarityAnalysisStatus,
  appendGenerationTerminalOutbox,
  type PrismaClient,
} from "@fashion/db";
import type { GenerationJobData, GenerationTaskEvent } from "@fashion/shared";
import { imageInpaintSourceSchema, privateStorageObjectKey } from "@fashion/shared";
import { DelayedError, UnrecoverableError, type Job } from "bullmq";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import sharp from "sharp";
import { Agent } from "undici";
import { prepareImageEdit, prepareInpaintInputs, finishImageEdit, imageEditTemporaryKeys, ImageEditValidationError } from "./image-edit";
import { refreshGenerationImageSources } from "./generation-image-sources";
import { generationOutputKeys } from "./generation-output-cleanup";

import type {
  ContentModerationDecision,
  ContentModerationService,
} from "../content-moderation.service";
import type { ThumbnailStorage } from "../storage";
import type { ImageEditCleanupJobs } from "../queues/image-edit-cleanup.queue";

const MAX_GENERATED_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_GENERATED_IMAGE_PIXELS = 40_000_000;
const GENERATION_LEASE_MS = 30_000;
const GENERATION_HEARTBEAT_MS = 10_000;
const GENERATION_LEASE_RETRY_PADDING_MS = 250;
const GENERATION_RECONCILE_DELAY_MS = 2_000;
const MAX_GENERATED_IMAGE_REDIRECTS = 3;
const PROVIDER_CANCEL_TIMEOUT_MS = 5_000;
const MATERIALIZED_OBJECT_DELETE_ATTEMPTS = 3;
const MATERIALIZED_OBJECT_DELETE_RETRY_BASE_MS = 25;
// A batch row is locked only for a pair of bounded S3 PUTs (15 seconds each).
const OUTPUT_PAIR_TRANSACTION_MS = 45_000;
const DEFAULT_GENERATION_TIMEOUT_MS = 720_000;
const ALLOWED_GENERATED_IMAGE_TYPES = new Set([
  "image/avif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const generationProjectAccess = {
  deletedAt: true,
  workspace: { select: { ownerId: true } },
} satisfies Prisma.ProjectSelect;

type GenerationDatabase = Pick<
  PrismaClient,
  "$queryRaw" | "$transaction" | "collectionLook" | "designAsset" | "fileAsset" | "generationOutputBatch" | "generationTask"
>;

type GenerationAi = Pick<
  AiRuntimeService,
  "getResult" | "getStatus" | "submit"
> &
  Partial<Pick<AiRuntimeService, "cancel">>;

type GenerationHostnameResolver = (
  hostname: string,
) => Promise<readonly string[]>;

export interface GenerationProcessorDependencies {
  readonly ai: GenerationAi;
  readonly database: GenerationDatabase;
  readonly heartbeatIntervalMs?: number;
  readonly moderator: ContentModerationService;
  readonly pollIntervalMs?: number;
  readonly providerCancelTimeoutMs?: number;
  readonly resolveHostname?: GenerationHostnameResolver;
  readonly similarityJobs?: {
    enqueue(collectionId: string, designAssetId: string): Promise<void>;
  };
  readonly visualSummaryJobs?: {
    enqueue(source: import("@fashion/shared").VisualSummarySource): Promise<void>;
  };
  readonly storage?: ThumbnailStorage;
  readonly imageInputCleanup?: ImageEditCleanupJobs;
  readonly timeoutMs?: number;
}

class GenerationCanceledError extends Error {}
class GenerationProjectUnavailableError extends Error {}
class GenerationTimedOutError extends Error {}
class GenerationLeaseLostError extends UnrecoverableError {}
class GenerationStateConflictError extends UnrecoverableError {}
class GenerationPublicationUnknownError extends Error {}
class ContentModerationUnavailableError extends Error {}

export function generationTimeoutMsFromEnv(
  value = process.env.GENERATION_TIMEOUT_MS,
): number {
  if (!value?.trim()) {
    return DEFAULT_GENERATION_TIMEOUT_MS;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_GENERATION_TIMEOUT_MS;
}

export function createGenerationProcessor({
  ai,
  database,
  heartbeatIntervalMs = GENERATION_HEARTBEAT_MS,
  moderator,
  pollIntervalMs = 500,
  providerCancelTimeoutMs = PROVIDER_CANCEL_TIMEOUT_MS,
  resolveHostname = resolveGeneratedImageHostname,
  similarityJobs,
  visualSummaryJobs,
  storage,
  imageInputCleanup,
  timeoutMs = generationTimeoutMsFromEnv(),
}: GenerationProcessorDependencies) {
  async function enqueueResultAnalysis(task: { id: string; projectId: string | null; collectionId: string | null }) {
    const { collectionId } = task;
    if (collectionId && similarityJobs) {
      let failedAssetIds: string[] | undefined;
      try {
        const generatedAssets = await database.designAsset.findMany({
          where: {
            generationTaskId: task.id,
            collectionLook: { is: { collectionId, analysisAttemptId: null, analysisStatus: SimilarityAnalysisStatus.PENDING } },
          },
          select: { id: true },
        });
        const enqueued = await Promise.allSettled(
          generatedAssets.map(async (asset) =>
            similarityJobs.enqueue(collectionId, asset.id),
          ),
        );
        failedAssetIds = generatedAssets
          .filter((_, index) => enqueued[index]?.status === "rejected")
          .map((asset) => asset.id);
      } catch {
        // A failed lookup leaves the affected assets unknown; only then use
        // the task as the compensation scope.
      }
      if (failedAssetIds === undefined || failedAssetIds.length > 0) {
        // The generation result has already committed. An optional analysis
        // failure must not turn the completed Bull job into a failed one.
        await database.collectionLook.updateMany({
          where: {
            collectionId,
            analysisAttemptId: null,
            analysisStatus: SimilarityAnalysisStatus.PENDING,
            ...(failedAssetIds === undefined
              ? { designAsset: { generationTaskId: task.id } }
              : { designAssetId: { in: failedAssetIds } }),
          },
          data: { analysisStatus: SimilarityAnalysisStatus.FAILED },
        }).catch(() => undefined);
      }
    }
    if (task.projectId && visualSummaryJobs) {
      // Analysis is recoverable from the context builder and never changes generation success.
      await database.designAsset.findMany({
        where: { generationTaskId: task.id }, select: { id: true },
      }).then((assets) => Promise.all(assets.map((asset) =>
        visualSummaryJobs.enqueue({ kind: "asset", id: asset.id }))))
        .catch(() => undefined);
    }
  }

  return async (
    job: Job<GenerationJobData>,
    workerSignal?: AbortSignal,
  ): Promise<{
    skipped?: true;
    status: "canceled" | "moderation_failed" | "succeeded";
    taskId: string;
  }> => {
    const task = await database.generationTask.findUnique({
      where: { id: job.data.taskId },
      include: { project: { select: generationProjectAccess } },
    }).catch((error: unknown) => {
      // A delayed or stalled delivery may already have published its result.
      // A failed read is insufficient evidence to consume its last attempt.
      if (job.attemptsStarted > job.attemptsMade + 1) {
        return delayGenerationJob(job, Date.now() + GENERATION_RECONCILE_DELAY_MS);
      }
      throw error;
    });
    if (!task || task.userId !== job.data.userId) {
      throw new UnrecoverableError("生成任务不存在或队列数据无效");
    }
    const parsedEdit = aiGenerationRequestSchema.safeParse(task.input);
    const temporaryKeys = parsedEdit.success ? imageEditTemporaryKeys(task.id, parsedEdit.data) : [];
    const cleanupInputs = (attempt?: number) => cleanupTerminalImageInputs(database, storage, task.id, temporaryKeys, attempt);
    if (task.status === GenerationTaskStatus.CANCELED) {
      await repairTerminalReceipt(database, task.id);
      if (task.providerJob) {
        await cancelProviderJobSafely(ai, database, task.id, providerCancelTimeoutMs);
        await markCanceled(database, task.id, task.attemptCount);
      }
      await cleanupInputs();
      return { skipped: true, status: "canceled", taskId: task.id };
    }
    if (task.status === GenerationTaskStatus.MODERATION_FAILED) {
      await repairTerminalReceipt(database, task.id);
      await cleanupInputs();
      return {
        skipped: true,
        status: "moderation_failed",
        taskId: task.id,
      };
    }
    if (task.status === GenerationTaskStatus.SUCCEEDED) {
      await repairTerminalReceipt(database, task.id);
      await cleanupInputs();
      await enqueueResultAnalysis(task);
      return { skipped: true, status: "succeeded", taskId: task.id };
    }
    if (task.status === GenerationTaskStatus.FAILED) {
      await repairTerminalReceipt(database, task.id);
      await cleanupInputs();
    }

    if (
      task.status !== GenerationTaskStatus.QUEUED &&
      task.status !== GenerationTaskStatus.RUNNING
    ) {
      throw new UnrecoverableError("生成任务当前不可领取");
    }
    if (task.projectId && !canAccessGenerationProject(task.project, task.userId)) {
      if (!await cancelUnavailableGeneration(database, task, task.attemptCount)) {
        throw new GenerationLeaseLostError("生成任务状态已变化");
      }
      if (task.providerJob) {
        await cancelProviderJobSafely(ai, database, task.id, providerCancelTimeoutMs);
        await markCanceled(database, task.id, task.attemptCount);
      }
      await cleanupInputs(task.attemptCount);
      await updateProgressSafely(job, event(task.id, "canceled"));
      return { skipped: true, status: "canceled", taskId: task.id };
    }
    const claimedAt = new Date();
    if (
      task.status === GenerationTaskStatus.RUNNING &&
      task.updatedAt.getTime() > claimedAt.getTime() - GENERATION_LEASE_MS
    ) {
      return delayForActiveLease(job, task.updatedAt);
    }
    if (task.status === GenerationTaskStatus.RUNNING && !task.providerJob) {
      const message = "生成执行已中断且无法安全恢复，请重新发起生成";
      await database.$transaction(async (transaction) => {
        const ended = await transaction.generationTask.updateMany({
          where: { id: task.id, status: GenerationTaskStatus.RUNNING, attemptCount: task.attemptCount, updatedAt: task.updatedAt },
          data: { status: GenerationTaskStatus.FAILED, completedAt: claimedAt, errorCode: "GENERATION_INTERRUPTED", errorMessage: message },
        });
        if (!ended.count) throw new GenerationLeaseLostError("生成任务执行租约已变更");
        await appendGenerationTerminalOutbox(transaction, { taskId: task.id, status: "FAILED", errorCode: "GENERATION_INTERRUPTED" });
      });
      await cleanupInputs(task.attemptCount);
      throw new UnrecoverableError(message);
    }
    const claimed = await database.generationTask.updateMany({
      where: {
        attemptCount: task.attemptCount,
        id: task.id,
        status: task.status,
        ...(task.status === GenerationTaskStatus.RUNNING
          ? { updatedAt: task.updatedAt }
          : {}),
        userId: job.data.userId,
      },
      data: {
        attemptCount: { increment: 1 },
        errorCode: null,
        errorMessage: null,
        startedAt: task.startedAt ?? claimedAt,
        status: GenerationTaskStatus.RUNNING,
        updatedAt: claimedAt,
      },
    });
    if (claimed.count !== 1) {
      const current = await database.generationTask.findUnique({
        where: { id: task.id },
        select: { status: true, updatedAt: true },
      });
      if (current?.status === GenerationTaskStatus.CANCELED) {
        return {
          skipped: true,
          status: "canceled",
          taskId: task.id,
        };
      }
      if (current?.status === GenerationTaskStatus.MODERATION_FAILED) {
        return {
          skipped: true,
          status: "moderation_failed",
          taskId: task.id,
        };
      }
      if (current?.status === GenerationTaskStatus.SUCCEEDED) {
        return {
          skipped: true,
          status: "succeeded",
          taskId: task.id,
        };
      }
      if (current?.status === GenerationTaskStatus.RUNNING) {
        return delayForActiveLease(job, current.updatedAt);
      }
      throw new UnrecoverableError("生成任务当前不可领取");
    }
    const leaseAttempt = task.attemptCount + 1;
    await updateProgressSafely(job, event(task.id, "running"));

    const timeoutController = new AbortController();
    const timeoutMessage = `生成任务超过 ${formatTimeoutDuration(timeoutMs)}`;
    const leaseController = new AbortController();
    const timeout = setTimeout(
      () =>
        timeoutController.abort(new GenerationTimedOutError(timeoutMessage)),
      timeoutMs,
    );
    const signal = AbortSignal.any([
      timeoutController.signal,
      leaseController.signal,
      ...(workerSignal ? [workerSignal] : []),
    ]);
    const stopLeaseHeartbeat = startLeaseHeartbeat(
      database,
      task.id,
      leaseAttempt,
      task.projectId,
      task.userId,
      leaseController,
      heartbeatIntervalMs,
    );
    let materializedObjectKeys: string[] = [];
    let materializationCommitted = false;

    try {
      const refreshedImages = await refreshGenerationImageSources(
        aiGenerationRequestSchema.parse(task.input), task.compiledPrompt, storage,
      );
      const editRequest = refreshedImages.request;
      if (storage && temporaryKeys.length) await imageInputCleanup?.enqueue(task.id);
      const beforeInputWrite = async () => {
        assertNotAborted(signal);
        await assertActive(database, task.id, leaseAttempt);
        assertNotAborted(signal);
      };
      let preparedInput = toJson(editRequest) as Prisma.JsonValue;
      let editSource: Buffer | undefined;
      let editMask: Buffer | undefined;
      if (["outpaint", "feedback", "markup"].includes(editRequest.imageEdit?.intent ?? "")) {
        const parent = task.parentAssetId ? await database.designAsset.findUnique({ where: { id: task.parentAssetId } }) : null;
        const sourceKey = refreshedImages.sourceObjectKey ?? (parent?.url.startsWith("s3://") ? parent.url.slice(5) : undefined);
        if (!parent || parent.projectId !== task.projectId || !sourceKey || !storage) throw new UnrecoverableError("图片编辑缺少原始资产");
        editSource = await storage.get(sourceKey);
        if (!task.providerJob) preparedInput = toJson(await prepareImageEdit(editRequest, editSource, task.id, storage, beforeInputWrite)) as Prisma.JsonValue;
      }
      if (editRequest.taskType === "inpaint" && editRequest.imageEdit?.intent !== "outpaint") {
        if (!storage?.downloadUrl) throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑存储暂不可用，请稍后重试");
        const prepared = await prepareInpaintTask(database, storage, task, editRequest, resolveHostname, signal, beforeInputWrite);
        editSource = prepared.source;
        editMask = prepared.mask;
        preparedInput = toJson(prepared.request) as Prisma.JsonValue;
      }
      const result = await executeGeneration({
        ai,
        attemptCount: leaseAttempt,
        database,
        input: preparedInput,
        providerJob: task.providerJob,
        signal,
        taskId: task.id,
        pollIntervalMs,
        providerCancelTimeoutMs,
      });
      await assertActive(database, task.id, leaseAttempt);
      if (
        result.images.some((image) => isInlineImageUrl(image.url)) &&
        (!storage || !task.projectId && editRequest.taskType !== "inpaint")
      ) {
        throw new UnrecoverableError(
          "内联生图结果必须关联项目并配置对象存储",
        );
      }
      const moderation = await moderateSafely(
        moderator,
        result.images.map((image) => image.url),
      );
      if (moderation.status === "rejected") {
        const finalStatus = await markModerationFailed(
          database,
          task.id,
          leaseAttempt,
          moderation.categories,
        );
        await updateProgressSafely(job, event(task.id, finalStatus));
        return {
          ...(finalStatus === "canceled" ? { skipped: true as const } : {}),
          status: finalStatus,
          taskId: task.id,
        };
      }
      if (moderation.status === "review_required") {
        throw new ContentModerationUnavailableError(
          moderation.reason === "timeout"
            ? "内容审核服务响应超时"
            : "内容审核服务暂时不可用",
        );
      }
      let durableResult = result;
      if (storage && (task.projectId || editRequest.taskType === "inpaint")) {
        const materialized = await materializeResult(
          database,
          storage,
          task.userId,
          task.id,
          leaseAttempt,
          result,
          resolveHostname,
          signal,
          editRequest,
          editSource,
          editMask,
        );
        durableResult = materialized.result;
        materializedObjectKeys = materialized.objectKeys;
      }
      const publication = await persistSuccessOnce(
        database,
        task.id,
        leaseAttempt,
        durableResult,
        moderation,
        {
          collectionId: task.collectionId,
          parentAssetId: task.parentAssetId,
          projectId: task.projectId,
          userId: task.userId,
          taskType: task.taskType,
          imageIntent: editRequest.imageEdit?.intent,
          variationAxis: task.variationAxis,
          garmentTypeCode: task.garmentTypeCode,
          garmentTypeLabel: task.garmentTypeLabel,
          slotKey: task.slotKey,
        },
        materializedObjectKeys.length > 0,
      ).catch((error: unknown) => {
        if (error instanceof GenerationProjectUnavailableError) throw error;
        return reconcilePublication(database, task.id, leaseAttempt, error);
      });
      const finalStatus = publication === "superseded" ? "succeeded" : publication;
      materializationCommitted = publication === "succeeded";
      if (!materializationCommitted && storage) {
        await deleteMaterializedObjects(storage, materializedObjectKeys);
        materializedObjectKeys = [];
      }
      if (finalStatus === "succeeded") await enqueueResultAnalysis(task);
      if (finalStatus === "canceled") await markCanceled(database, task.id, leaseAttempt);
      await updateProgressSafely(job, event(task.id, finalStatus));
      return {
        ...(finalStatus === "canceled" ? { skipped: true as const } : {}),
        status: finalStatus,
        taskId: task.id,
      };
    } catch (error) {
      if (error instanceof GenerationPublicationUnknownError) {
        // Recheck the durable provider handle or output on redelivery, without resubmitting.
        return delayGenerationJob(job, Date.now() + GENERATION_RECONCILE_DELAY_MS);
      }
      if (!materializationCommitted && storage) {
        await deleteMaterializedObjects(storage, materializedObjectKeys);
        materializedObjectKeys = [];
      }
      if (
        error instanceof GenerationLeaseLostError ||
        error instanceof GenerationStateConflictError
      ) {
        await updateProgressSafely(job, event(task.id, "failed"));
        throw error;
      }
      if (error instanceof GenerationProjectUnavailableError &&
          !await cancelUnavailableGeneration(database, task, leaseAttempt)) {
        throw new GenerationLeaseLostError("生成任务状态已变化");
      }
      if (error instanceof GenerationCanceledError || error instanceof GenerationProjectUnavailableError) {
        await cancelProviderJobSafely(
          ai,
          database,
          task.id,
          providerCancelTimeoutMs,
        );
        await markCanceled(database, task.id, leaseAttempt);
        await updateProgressSafely(job, event(task.id, "canceled"));
        return {
          skipped: true,
          status: "canceled",
          taskId: task.id,
        };
      }

      if (timeoutController.signal.aborted) {
        await cancelProviderJobSafely(
          ai,
          database,
          task.id,
          providerCancelTimeoutMs,
        );
        const finalStatus = await markFinalFailure(
          database,
          task.id,
          leaseAttempt,
          "GENERATION_TIMEOUT",
          timeoutMessage,
        );
        await updateProgressSafely(job, event(task.id, finalStatus));
        if (finalStatus === "canceled") {
          return {
            skipped: true,
            status: "canceled",
            taskId: task.id,
          };
        }
        throw new UnrecoverableError(timeoutMessage);
      }

      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const retryable = !(error instanceof UnrecoverableError || error instanceof ImageEditValidationError)
        && (!(error instanceof AiProviderError) || error.retryable);
      if (!finalAttempt && retryable) {
        const released = await database.generationTask.updateMany({
          where: {
            attemptCount: leaseAttempt,
            id: task.id,
            status: GenerationTaskStatus.RUNNING,
          },
          data: {
            errorCode: standardErrorCode(error),
            errorMessage: safeErrorMessage(error),
            status: GenerationTaskStatus.QUEUED,
          },
        });
        if (released.count !== 1) {
          if (await isCanceled(database, task.id)) {
            await cancelProviderJobSafely(
              ai,
              database,
              task.id,
              providerCancelTimeoutMs,
            );
            await updateProgressSafely(job, event(task.id, "canceled"));
            return {
              skipped: true,
              status: "canceled",
              taskId: task.id,
            };
          }
          throw new GenerationLeaseLostError("生成任务执行租约已失效");
        }
        await updateProgressSafely(job, event(task.id, "queued"));
        throw error;
      }

      const finalStatus = await markFinalFailure(
        database,
        task.id,
        leaseAttempt,
        standardErrorCode(error),
        safeErrorMessage(error),
      );
      await updateProgressSafely(job, event(task.id, finalStatus));
      if (finalStatus === "canceled") {
        await cancelProviderJobSafely(
          ai,
          database,
          task.id,
          providerCancelTimeoutMs,
        );
        return {
          skipped: true,
          status: "canceled",
          taskId: task.id,
        };
      }
      if (!retryable) {
        if (error instanceof UnrecoverableError) throw error;
        throw new UnrecoverableError(safeErrorMessage(error));
      }
      throw error;
    } finally {
      stopLeaseHeartbeat();
      clearTimeout(timeout);
      await cleanupInputs(leaseAttempt);
    }
  };
}

async function prepareInpaintTask(
  database: GenerationDatabase,
  storage: ThumbnailStorage,
  task: { id: string; userId: string; projectId: string | null; parentAssetId: string | null; compiledPrompt: Prisma.JsonValue | null; providerJob: Prisma.JsonValue | null },
  request: Extract<import("@fashion/ai").AiGenerationRequest, { taskType: "inpaint" }>,
  resolveHostname: GenerationHostnameResolver,
  signal: AbortSignal,
  beforeWrite: () => Promise<void>,
) {
  const sourceKey = `image-edit/${task.id}/inpaint-source.png`;
  const maskKey = `image-edit/${task.id}/inpaint-mask.png`;
  const downloadUrl = storage.downloadUrl?.bind(storage);
  if (!downloadUrl) throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑存储暂不可用，请稍后重试");
  let inputs: { source: Buffer; mask: Buffer } | undefined;
  try {
    const [source, mask] = await Promise.all([storage.get(sourceKey), storage.get(maskKey)]);
    inputs = await prepareInpaintInputs(source, mask);
  } catch (error) {
    if (!(error instanceof Error) || !["NoSuchKey", "NotFound"].includes(error.name)) throw error;
    if (task.providerJob) throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑输入副本已丢失，请保留原图后重新发起编辑");
  }
  if (!inputs) {
    const compiled = task.compiledPrompt && typeof task.compiledPrompt === "object" && !Array.isArray(task.compiledPrompt) ? task.compiledPrompt : {};
    const snapshot = imageInpaintSourceSchema.safeParse(compiled.inpaintSource);
    if (compiled.inpaintSource && !snapshot.success) throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑输入记录无效，请重新选择原图和蒙版");
    const parent = task.parentAssetId ? await database.designAsset.findUnique({ where: { id: task.parentAssetId } }) : null;
    if (parent && parent.projectId !== task.projectId) throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑原图不属于当前项目");
    const sourceIdentity = snapshot.success ? snapshot.data.sourceObjectKey : parent?.url.startsWith("s3://") ? parent.url.slice(5) : undefined;
    const load = async (url: string, verifiedKey?: string) => {
      if (verifiedKey) return storage.get(verifiedKey);
      const legacyKey = privateStorageObjectKey(url, { endpoint: process.env.S3_ENDPOINT, bucket: process.env.S3_BUCKET, cdnOrigin: process.env.ASSET_CDN_ORIGIN });
      if (legacyKey) {
        const actor = typeof compiled.executionActor === "string" ? compiled.executionActor : task.userId;
        const prefix = `temporary/masks/${actor}/`;
        const ownedTemporary = legacyKey.startsWith(prefix) && /^[\da-f-]{36}\.png$/iu.test(legacyKey.slice(prefix.length));
        const asset = task.projectId ? await database.designAsset.findFirst({ where: { projectId: task.projectId, archivedAt: null, url: `s3://${legacyKey}` } }) : null;
        const file = !asset && !ownedTemporary ? await database.fileAsset.findUnique({ where: { objectKey: legacyKey } }) : null;
        if (!asset && !ownedTemporary && !(file?.status === "READY" && [actor, task.userId].includes(file.ownerId)))
          throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑图片不可用，请重新选择当前项目的素材");
        return storage.get(legacyKey);
      }
      const response = await fetchImageResponse(url, resolveHostname, signal);
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ImageEditValidationError("IMAGE_EDIT_INVALID_INPUT", "局部编辑原图或蒙版已无法下载，请重新选择图片");
      }
      return readBodyWithLimit(response, MAX_GENERATED_IMAGE_BYTES);
    };
    const [source, mask] = await Promise.all([
      load(request.referenceImageUrl, sourceIdentity),
      load(request.maskImageUrl, snapshot.success ? snapshot.data.maskObjectKey : undefined),
    ]);
    inputs = await prepareInpaintInputs(source, mask);
    await beforeWrite();
    await storage.put(sourceKey, inputs.source, "image/png");
    await beforeWrite();
    await storage.put(maskKey, inputs.mask, "image/png");
  }
  const sourceUrl = await downloadUrl(sourceKey);
  const maskUrl = await downloadUrl(maskKey);
  return { ...inputs, request: { ...request, referenceImageUrl: sourceUrl, maskImageUrl: maskUrl,
    ...(request.referenceImageUrls ? { referenceImageUrls: [sourceUrl, ...request.referenceImageUrls.slice(1)] } : {}),
    ...(request.referenceImages ? { referenceImages: request.referenceImages.map(reference => reference.url === request.referenceImageUrl ? { ...reference, url: sourceUrl } : reference) } : {}),
  } };
}

/** Terminal-only cleanup never removes shared assets or another live attempt's inputs. */
async function cleanupTerminalImageInputs(database: GenerationDatabase, storage: ThumbnailStorage | undefined, taskId: string, keys: string[], attempt?: number) {
  if (!storage || !keys.length) return;
  try {
    const current = await database.generationTask.findUnique({ where: { id: taskId }, select: { status: true, attemptCount: true } });
    if (!current || attempt !== undefined && current.attemptCount !== attempt || !["SUCCEEDED", "FAILED", "CANCELED", "MODERATION_FAILED"].includes(current.status)) return;
    await deleteMaterializedObjects(storage, keys);
  } catch {
    // The committed receipt wins; the registered cleanup job retries independently.
  }
}

function formatTimeoutDuration(timeoutMs: number): string {
  if (timeoutMs >= 60_000 && timeoutMs % 60_000 === 0) {
    return `${timeoutMs / 60_000} 分钟`;
  }
  if (timeoutMs >= 1_000 && timeoutMs % 1_000 === 0) {
    return `${timeoutMs / 1_000} 秒`;
  }
  return `${timeoutMs} 毫秒`;
}

async function executeGeneration({
  ai,
  attemptCount,
  database,
  input,
  providerJob,
  signal,
  taskId,
  pollIntervalMs,
  providerCancelTimeoutMs,
}: {
  ai: GenerationAi;
  attemptCount: number;
  database: GenerationDatabase;
  input: Prisma.JsonValue;
  providerJob: Prisma.JsonValue | null;
  signal: AbortSignal;
  taskId: string;
  pollIntervalMs: number;
  providerCancelTimeoutMs: number;
}): Promise<AiProviderResult> {
  const request = aiGenerationRequestSchema.parse(input);
  let remoteJob: AiProviderJob;

  if (providerJob) {
    remoteJob = aiProviderJobSchema.parse(providerJob);
  } else {
    await assertActive(database, taskId, attemptCount);
    assertNotAborted(signal);
    remoteJob = await ai.submit(request, signal);
    if (hasInlineCompletedResult(remoteJob)) {
      await assertActive(database, taskId, attemptCount);
      return resultWithoutCompletedJob(await ai.getResult(remoteJob, signal));
    }
    // A lost acknowledgement may hide a successful write. Retry only the same
    // handle under the current lease, never the paid submission.
    const saveHandle = async () => database.generationTask.updateMany({
      where: {
        attemptCount,
        id: taskId,
        status: GenerationTaskStatus.RUNNING,
      },
      data: { providerJob: toJson(remoteJob) },
    });
    const saved = await saveHandle().catch(saveHandle).catch((cause: unknown) => {
      throw new GenerationPublicationUnknownError("生成任务编号写入状态待核对", { cause });
    });
    if (saved.count !== 1) {
      if (await isCanceled(database, taskId)) {
        // The cancellation won before this handle could be persisted.
        await cancelRemoteJobSafely(ai, remoteJob, providerCancelTimeoutMs);
        throw new GenerationCanceledError("生成任务已取消");
      }
      throw new GenerationLeaseLostError("生成任务执行租约已失效");
    }
  }

  while (true) {
    await assertActive(database, taskId, attemptCount);
    assertNotAborted(signal);
    const status = await ai.getStatus(remoteJob, signal);
    if (status.status === "completed") {
      break;
    }
    await wait(pollIntervalMs, signal);
  }

  await assertActive(database, taskId, attemptCount);
  return resultWithoutCompletedJob(await ai.getResult(remoteJob, signal));
}

function resultWithoutCompletedJob(result: AiProviderResult): AiProviderResult {
  return {
    ...result,
    job: {
      model: result.job.model,
      provider: result.job.provider,
      providerJobId: result.job.providerJobId,
      submittedAt: result.job.submittedAt,
      taskType: result.job.taskType,
    },
  };
}

async function persistSuccessOnce(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
  result: AiProviderResult,
  moderation: Extract<
    ContentModerationDecision,
    { status: "approved" | "review_required" }
  >,
  lineage: {
    readonly imageIntent?: string | undefined;
    readonly collectionId: string | null;
    readonly parentAssetId: string | null;
    readonly projectId: string | null;
    readonly userId: string;
    readonly taskType: string;
    readonly variationAxis:
      | "COLOR"
      | "DETAIL"
      | "FABRIC"
      | "GARMENT_TYPE"
      | "SILHOUETTE"
      | "STYLING"
      | null;
    readonly garmentTypeCode: string | null;
    readonly garmentTypeLabel: string | null;
    readonly slotKey: string | null;
  },
  hasStagedOutputs: boolean,
): Promise<"canceled" | "succeeded" | "superseded"> {
  return database.$transaction(async (transaction) => {
    if (lineage.projectId) {
      // Serialize publication with project deletion and workspace ownership changes.
      const [project] = await transaction.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM projects p JOIN workspaces w ON w.id = p.ws_id
        WHERE p.id = ${lineage.projectId} AND p.deleted_at IS NULL AND w.owner_id = ${lineage.userId}
        FOR SHARE OF p, w
      `;
      if (!project) throw new GenerationProjectUnavailableError("项目已不可用于生成");
    }
    const completedAt = new Date();
    const claimed = await transaction.generationTask.updateMany({
      where: {
        attemptCount,
        id: taskId,
        status: GenerationTaskStatus.RUNNING,
      },
      data: {
        completedAt,
        errorCode: null,
        errorMessage: null,
        output: toJson(result),
        providerJob: Prisma.DbNull,
        manualReviewRequired: moderation.status === "review_required",
        moderationCategories: [...moderation.categories],
        moderationCheckedAt: completedAt,
        moderationStatus:
          moderation.status === "approved"
            ? ContentModerationStatus.APPROVED
            : ContentModerationStatus.REVIEW_REQUIRED,
        status: GenerationTaskStatus.SUCCEEDED,
      },
    });
    if (claimed.count === 1) {
      const output = await persistDesignAssets(
        transaction,
        taskId,
        result,
        lineage,
      );
      await transaction.generationTask.update({
        where: { id: taskId },
        data: { output: toJson(output) },
      });
      if (hasStagedOutputs) {
        await transaction.generationOutputBatch.delete({
          where: { taskId_attemptCount: { taskId, attemptCount } },
        });
      }
      await appendGenerationTerminalOutbox(transaction, { taskId, status: "SUCCEEDED", assetIds: output.images.flatMap((image) => "assetId" in image && typeof image.assetId === "string" ? [image.assetId] : []) });
      return "succeeded";
    }
    const current = await transaction.generationTask.findUnique({
      where: { id: taskId },
      select: { status: true, attemptCount: true },
    });
    if (current?.status === GenerationTaskStatus.CANCELED) {
      await appendGenerationTerminalOutbox(transaction, { taskId, status: "CANCELED" });
      return "canceled";
    }
    if (current?.status === GenerationTaskStatus.SUCCEEDED) {
      return current.attemptCount === attemptCount ? "succeeded" : "superseded";
    }
    throw new GenerationStateConflictError(
      `生成任务成功落库状态冲突：${current?.status ?? "NOT_FOUND"}`,
    );
  });
}

async function reconcilePublication(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
  publicationError: unknown,
): Promise<"succeeded" | "superseded"> {
  // Wait for the publishing transaction to commit or roll back before deciding
  // whether its attempt-specific objects are safe to remove.
  let current;
  try {
    [current] = await database.$queryRaw<Array<{ status: GenerationTaskStatus; attemptCount: number }>>`
      SELECT status, attempt_count AS "attemptCount" FROM generation_tasks WHERE id = ${taskId} FOR UPDATE
    `;
  } catch (cause) {
    throw new GenerationPublicationUnknownError("生成结果提交状态待核对", { cause });
  }
  if (current?.status === GenerationTaskStatus.SUCCEEDED) {
    return current.attemptCount === attemptCount ? "succeeded" : "superseded";
  }
  throw publicationError;
}

async function persistDesignAssets(
  transaction: Prisma.TransactionClient,
  taskId: string,
  result: AiProviderResult,
  lineage: {
    readonly imageIntent?: string | undefined;
    readonly collectionId: string | null;
    readonly parentAssetId: string | null;
    readonly projectId: string | null;
    readonly taskType: string;
    readonly variationAxis:
      | "COLOR"
      | "DETAIL"
      | "FABRIC"
      | "GARMENT_TYPE"
      | "SILHOUETTE"
      | "STYLING"
      | null;
    readonly garmentTypeCode: string | null;
    readonly garmentTypeLabel: string | null;
    readonly slotKey: string | null;
  },
): Promise<AiProviderResult> {
  if (!lineage.projectId) return result;

  const parent = lineage.parentAssetId
    ? await transaction.designAsset.findFirst({
        where: {
          id: lineage.parentAssetId,
          projectId: lineage.projectId,
        },
        select: { rootAssetId: true },
      })
    : null;
  if (lineage.parentAssetId && !parent) {
    throw new UnrecoverableError("父资产不存在或不属于当前项目");
  }

  let nextOrdinal = 0;
  if (lineage.collectionId) {
    await transaction.$queryRaw(
      Prisma.sql`SELECT "id" FROM "collections" WHERE "id" = ${lineage.collectionId} FOR UPDATE`,
    );
    const current = await transaction.collectionLook.aggregate({
      where: { collectionId: lineage.collectionId },
      _max: { ordinal: true },
    });
    nextOrdinal = current._max.ordinal ?? 0;
  }

  const images = [];
  for (const image of result.images) {
    const materialized = image as typeof image & { readonly assetId?: string };
    const assetId = materialized.assetId ?? randomUUID();
    await transaction.designAsset.create({
      data: {
        id: assetId,
        generationTaskId: taskId,
        height: image.height ?? null,
        operation: lineage.imageIntent === "outpaint" ? DesignAssetOperation.OUTPAINT : lineage.imageIntent === "erase" ? DesignAssetOperation.ERASE : lineage.imageIntent === "remove_background" ? DesignAssetOperation.REMOVE_BACKGROUND : operationFrom(lineage.taskType),
        parentAssetId: lineage.parentAssetId,
        projectId: lineage.projectId,
        rootAssetId: parent?.rootAssetId ?? assetId,
        seed: null,
        thumbnailUrl:
          "thumbnailUrl" in materialized &&
          typeof materialized.thumbnailUrl === "string"
            ? materialized.thumbnailUrl
            : image.url,
        url: image.url,
        width: image.width ?? null,
      },
    });
    if (lineage.collectionId) {
      nextOrdinal += 1;
      await transaction.collectionLook.create({
        data: {
          analysisStatus: SimilarityAnalysisStatus.PENDING,
          collectionId: lineage.collectionId,
          designAssetId: assetId,
          ordinal: nextOrdinal,
          variationAxis: lineage.variationAxis,
          garmentTypeCode: lineage.garmentTypeCode,
          garmentTypeLabel: lineage.garmentTypeLabel,
          slotKey: lineage.slotKey,
        },
      });
    }
    images.push({
      ...image,
      assetId,
      url: `/api/design-assets/${encodeURIComponent(assetId)}/content`,
    });
  }
  return { ...result, images };
}

async function materializeResult(
  database: GenerationDatabase,
  storage: ThumbnailStorage,
  userId: string,
  taskId: string,
  attemptCount: number,
  result: AiProviderResult,
  resolveHostname: GenerationHostnameResolver,
  signal: AbortSignal,
  editRequest?: import("@fashion/ai").AiGenerationRequest,
  editSource?: Buffer,
  editMask?: Buffer,
): Promise<{
  readonly objectKeys: string[];
  readonly result: AiProviderResult;
}> {
  const images = [];
  const objectKeys: string[] = [];
  try {
    for (const [index, image] of result.images.entries()) {
      const response = await fetchImageResponse(
        image.url,
        resolveHostname,
        signal,
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`生成结果下载失败（HTTP ${response.status}）`);
      }
      const declaredContentType = response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (!declaredContentType || !ALLOWED_GENERATED_IMAGE_TYPES.has(declaredContentType)) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("生成结果 Content-Type 不受支持");
      }
      let body = await readBodyWithLimit(response, MAX_GENERATED_IMAGE_BYTES);
      if (editRequest && (editRequest.imageEdit || editRequest.taskType === "inpaint")) body = await finishImageEdit(body, editRequest, editSource, editMask);
      if (body.byteLength === 0) {
        throw new Error("生成结果为空");
      }
      const metadata = await sharp(body, {
        failOn: "error",
        limitInputPixels: MAX_GENERATED_IMAGE_PIXELS,
      }).metadata();
      if (!metadata.format || !metadata.height || !metadata.width) {
        throw new Error("生成结果不是有效图片");
      }
      // Postprocessing (e.g. outpaint protection) can re-encode JPEG as PNG.
      // Persist the decoded format, never a stale provider response header.
      const contentType = metadata.format === "png" ? "image/png"
        : metadata.format === "jpeg" ? "image/jpeg"
          : metadata.format === "webp" ? "image/webp"
            : metadata.format === "heif" && metadata.compression === "av1" ? "image/avif" : null;
      if (!contentType) throw new Error("生成结果图片编码不受支持");
      const assetId = `${taskId}-${index + 1}`;
      const { contentKey, thumbnailKey } = generationOutputKeys(userId, taskId, attemptCount, index);
      const thumbnail = await sharp(body, {
        failOn: "error",
        limitInputPixels: MAX_GENERATED_IMAGE_PIXELS,
      })
        .rotate()
        .resize({
          fit: "inside",
          height: 1_024,
          width: 1_024,
          withoutEnlargement: true,
        })
        .webp({ quality: 84 })
        .toBuffer();
      if (index === 0) {
        // Register the actual output count before the first S3 PUT.
        assertNotAborted(signal);
        await database.generationOutputBatch.create({
          data: { taskId, userId, attemptCount, imageCount: result.images.length },
        });
      }
      await database.$transaction(async (tx) => {
        for (const file of [
          { key: contentKey, bytes: body, type: contentType },
          { key: thumbnailKey, bytes: thumbnail, type: "image/webp" },
        ]) {
          // A collector cannot claim this row during a PUT. A resumed writer
          // must still own its attempt before it can start the next PUT.
          const batches = await tx.$queryRaw<{ task_id: string }[]>`
            SELECT b.task_id FROM generation_output_batches b
            JOIN generation_tasks t ON t.id = b.task_id AND t.user_id = b.user_id AND t.attempt_count = b.attempt_count
            WHERE b.task_id = ${taskId} AND b.attempt_count = ${attemptCount} AND t.status = 'RUNNING'
            FOR SHARE OF b`;
          if (!batches.length) {
            await assertActive(tx, taskId, attemptCount);
            throw new GenerationLeaseLostError("生成结果写入登记已失效");
          }
          assertNotAborted(signal);
          objectKeys.push(file.key);
          await storage.put(file.key, file.bytes, file.type);
        }
      }, { timeout: OUTPUT_PAIR_TRANSACTION_MS });
      images.push({
        ...image,
        assetId,
        contentType,
        height: metadata.height,
        thumbnailUrl: `s3://${thumbnailKey}`,
        url: `s3://${contentKey}`,
        width: metadata.width,
      });
    }
  } catch (error) {
    await deleteMaterializedObjects(storage, objectKeys);
    throw error;
  }
  return {
    objectKeys,
    result: { ...result, images },
  };
}

async function fetchImageResponse(
  value: string,
  resolveHostname: GenerationHostnameResolver,
  signal: AbortSignal,
): Promise<Response> {
  if (isInlineImageUrl(value)) {
    return inlineImageResponse(value);
  }
  let current = safeImageUrl(value);
  for (let redirectCount = 0; ; redirectCount += 1) {
    const addresses = await resolvePublicImageAddresses(current, resolveHostname);
    signal.throwIfAborted();
    const dispatcher = new Agent({ connect: {
      lookup: (_hostname, options, callback) => {
        const family = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family;
        const eligible = addresses.filter(address => !family || address.family === family);
        const first = eligible[0];
        if (!first) {
          callback(new Error("生成结果没有符合要求的公网地址"), "", 0);
        } else if (options.all) {
          callback(null, eligible);
        } else {
          callback(null, first.address, first.family);
        }
      },
    } });
    // Keep the URL hostname for TLS and use only the validated addresses to connect.
    const options = { redirect: "manual", signal, dispatcher } satisfies RequestInit & { dispatcher: Agent };
    const response = await fetch(current.toString(), options).finally(() => {
      void dispatcher.close().catch(() => undefined);
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return response;
    }
    if (redirectCount >= MAX_GENERATED_IMAGE_REDIRECTS) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("生成结果重定向次数超过限制");
    }
    const location = response.headers.get("location");
    if (!location) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("生成结果重定向缺少 Location");
    }
    try {
      current = safeImageUrl(new URL(location, current).toString());
    } finally {
      await response.body?.cancel().catch(() => undefined);
    }
  }
}

function hasInlineCompletedResult(job: AiProviderJob): boolean {
  return Boolean(
    job.completedResult?.images.some((image) => isInlineImageUrl(image.url)),
  );
}

function isInlineImageUrl(value: string): boolean {
  return value.startsWith("data:image/");
}

function inlineImageResponse(value: string): Response {
  const match =
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/u.exec(
      value,
    );
  if (!match?.[1] || !match[2]) {
    throw new Error("生成结果内联图片格式无效");
  }
  const padding = match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.floor((match[2].length * 3) / 4) - padding;
  if (estimatedBytes <= 0 || estimatedBytes > MAX_GENERATED_IMAGE_BYTES) {
    throw new Error("生成结果大小超过限制");
  }
  const body = Buffer.from(match[2], "base64");
  if (body.byteLength !== estimatedBytes) {
    throw new Error("生成结果内联图片编码无效");
  }
  return new Response(Uint8Array.from(body), {
    headers: {
      "Content-Length": String(body.byteLength),
      "Content-Type": match[1],
    },
  });
}

async function resolveGeneratedImageHostname(
  hostname: string,
): Promise<string[]> {
  const addresses = await lookup(hostname, {
    all: true,
    verbatim: true,
  });
  return addresses.map(({ address }) => address);
}

async function resolvePublicImageAddresses(
  url: URL,
  resolveHostname: GenerationHostnameResolver,
) {
  const hostname = normalizedHostname(url);
  const family = isIP(hostname);
  if (family) return [{ address: hostname, family }];
  let addresses: readonly string[];
  try {
    addresses = await resolveHostname(hostname);
  } catch {
    throw new Error("生成结果域名解析失败");
  }
  if (
    addresses.length === 0 ||
    addresses.some((address) => isIP(address) === 0)
  ) {
    throw new Error("生成结果域名解析失败");
  }
  if (addresses.some((address) => isPrivateIpLiteral(address))) {
    throw new Error("生成结果域名解析到不允许的地址");
  }

  return addresses.map(address => ({ address, family: isIP(address) }));
}

function safeImageUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("生成结果 URL 无效");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("生成结果仅允许 HTTPS URL");
  }
  const hostname = normalizedHostname(parsed);
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    isPrivateIpLiteral(hostname)
  ) {
    throw new Error("生成结果 URL 不允许指向本机或私网地址");
  }
  return parsed;
}

function normalizedHostname(url: URL): string {
  return url.hostname
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "")
    .toLowerCase();
}

function isPrivateIpLiteral(hostname: string): boolean {
  const family = isIP(hostname);
  if (family === 4) {
    const [first = 0, second = 0] = hostname
      .split(".")
      .map((part) => Number(part));
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 0) ||
      (first === 192 && second === 168) ||
      (first === 198 && (second === 18 || second === 19)) ||
      first >= 224
    );
  }
  if (family === 6) {
    const [firstGroup = 0, secondGroup = 0] = hostname.split(":").map(group => Number.parseInt(group || "0", 16));
    return (firstGroup & 0xe000) !== 0x2000 ||
      firstGroup === 0x2002 ||
      (firstGroup === 0x2001 && secondGroup === 0);
  }
  return false;
}

async function deleteMaterializedObjects(
  storage: ThumbnailStorage,
  objectKeys: readonly string[],
): Promise<void> {
  await Promise.all(
    [...new Set(objectKeys)].map((objectKey) =>
      deleteMaterializedObject(storage, objectKey),
    ),
  );
}

async function deleteMaterializedObject(
  storage: ThumbnailStorage,
  objectKey: string,
): Promise<void> {
  for (
    let attempt = 1;
    attempt <= MATERIALIZED_OBJECT_DELETE_ATTEMPTS;
    attempt += 1
  ) {
    try {
      await storage.delete(objectKey);
      return;
    } catch {
      if (attempt === MATERIALIZED_OBJECT_DELETE_ATTEMPTS) {
        return;
      }
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          MATERIALIZED_OBJECT_DELETE_RETRY_BASE_MS * 2 ** (attempt - 1),
        ),
      );
    }
  }
}

function assertDeclaredImageSize(value: string | null): void {
  if (value === null) {
    return;
  }
  const declaredSize = Number(value);
  if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
    throw new Error("生成结果 Content-Length 无效");
  }
  if (declaredSize > MAX_GENERATED_IMAGE_BYTES) {
    throw new Error("生成结果超过 25MB，拒绝持久化");
  }
}

async function readBodyWithLimit(
  response: Response,
  limit: number,
): Promise<Buffer> {
  if (!response.body) {
    throw new Error("生成结果响应体为空");
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    assertDeclaredImageSize(response.headers.get("content-length"));
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > limit) {
        throw new Error("生成结果超过 25MB，拒绝持久化");
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function operationFrom(taskType: string): DesignAssetOperation {
  if (taskType === "inpaint") return DesignAssetOperation.INPAINT;
  if (taskType === "i2i") return DesignAssetOperation.VARIATION;
  return DesignAssetOperation.GENERATED;
}

async function delayForActiveLease(
  job: Job<GenerationJobData>,
  leaseUpdatedAt: Date,
): Promise<never> {
  const retryAt = Math.max(
    Date.now() + GENERATION_LEASE_RETRY_PADDING_MS,
    leaseUpdatedAt.getTime() +
      GENERATION_LEASE_MS +
      GENERATION_LEASE_RETRY_PADDING_MS,
  );
  return delayGenerationJob(job, retryAt);
}

async function delayGenerationJob(job: Job<GenerationJobData>, retryAt: number): Promise<never> {
  await job.moveToDelayed(retryAt, job.token);
  throw new DelayedError();
}

function startLeaseHeartbeat(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
  projectId: string | null,
  userId: string,
  controller: AbortController,
  heartbeatIntervalMs: number,
): () => void {
  let refreshing = false;
  const heartbeat = setInterval(() => {
    if (refreshing || controller.signal.aborted) {
      return;
    }
    refreshing = true;
    void (async () => {
      try {
        const updated = await database.generationTask.updateMany({
          where: {
            attemptCount,
            id: taskId,
            status: GenerationTaskStatus.RUNNING,
            ...(projectId ? { project: { deletedAt: null, workspace: { ownerId: userId } } } : {}),
          },
          data: { updatedAt: new Date() },
        });
        if (updated.count === 1 || controller.signal.aborted) {
          return;
        }
        await assertActive(database, taskId, attemptCount);
        controller.abort(new GenerationLeaseLostError("生成任务执行租约已失效"));
      } catch (error) {
        if (!controller.signal.aborted) {
          const scopeEnded = error instanceof GenerationCanceledError ||
            error instanceof GenerationProjectUnavailableError || error instanceof GenerationLeaseLostError;
          controller.abort(scopeEnded ? error : new GenerationLeaseLostError("生成任务租约刷新失败"));
        }
      } finally {
        refreshing = false;
      }
    })();
  }, heartbeatIntervalMs);
  heartbeat.unref();
  return () => clearInterval(heartbeat);
}

async function assertActive(
  database: Pick<GenerationDatabase, "generationTask">,
  taskId: string,
  attemptCount: number,
): Promise<void> {
  const current = await database.generationTask.findUnique({
    where: { id: taskId },
    select: { attemptCount: true, status: true, userId: true, projectId: true, project: { select: generationProjectAccess } },
  });
  if (current?.status === GenerationTaskStatus.CANCELED) {
    throw new GenerationCanceledError("生成任务已取消");
  }
  if (!current) {
    throw new UnrecoverableError("生成任务不存在");
  }
  if (
    current.status !== GenerationTaskStatus.RUNNING ||
    current.attemptCount !== attemptCount
  ) {
    throw new GenerationLeaseLostError("生成任务执行租约已失效");
  }
  if (current.projectId && !canAccessGenerationProject(current.project, current.userId)) {
    throw new GenerationProjectUnavailableError("项目已不可用于生成");
  }
}

function canAccessGenerationProject(
  project: { deletedAt: Date | null; workspace: { ownerId: string } } | null,
  userId: string,
): boolean {
  return project !== null && !project.deletedAt && project.workspace.ownerId === userId;
}

async function cancelUnavailableGeneration(
  database: GenerationDatabase,
  task: { id: string; projectId: string | null; userId: string },
  attemptCount: number,
): Promise<boolean> {
  if (!task.projectId) return false;
  return database.$transaction(async tx => {
    const now = new Date();
    const changed = await tx.generationTask.updateMany({
      where: {
        id: task.id,
        userId: task.userId,
        attemptCount,
        status: { in: [GenerationTaskStatus.QUEUED, GenerationTaskStatus.RUNNING] },
        OR: [
          { projectId: null },
          { projectId: task.projectId, project: { OR: [{ deletedAt: { not: null } }, { workspace: { ownerId: { not: task.userId } } }] } },
        ],
      },
      data: { status: GenerationTaskStatus.CANCELED, completedAt: now, canceledAt: now, errorCode: null, errorMessage: null },
    });
    if (changed.count) {
      await appendGenerationTerminalOutbox(tx, { taskId: task.id, status: "CANCELED" });
      return true;
    }
    const current = await tx.generationTask.findUnique({ where: { id: task.id }, select: { status: true } });
    return current?.status === GenerationTaskStatus.CANCELED;
  });
}

async function cancelProviderJobSafely(
  ai: GenerationAi,
  database: GenerationDatabase,
  taskId: string,
  timeoutMs: number,
): Promise<void> {
  if (!ai.cancel) {
    return;
  }
  try {
    const current = await database.generationTask.findUnique({
      where: { id: taskId },
      select: { providerJob: true },
    });
    const remoteJob = aiProviderJobSchema.safeParse(current?.providerJob);
    if (remoteJob.success) {
      await cancelRemoteJobSafely(ai, remoteJob.data, timeoutMs);
    }
  } catch {
    // 数据库中的取消状态优先；远端取消仅作为资源补偿。
  }
}

async function cancelRemoteJobSafely(ai: GenerationAi, remoteJob: AiProviderJob, timeoutMs: number): Promise<void> {
  if (!ai.cancel) return;
  try {
    await settleBeforeTimeout(ai.cancel(remoteJob), timeoutMs);
  } catch {
    // A remote cancellation cannot invalidate the durable terminal state.
  }
}

async function settleBeforeTimeout(
  operation: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Provider cancel timeout")),
      Math.max(0, timeoutMs),
    );
    void operation.then(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function isCanceled(
  database: GenerationDatabase,
  taskId: string,
): Promise<boolean> {
  const current = await database.generationTask.findUnique({
    where: { id: taskId },
    select: { status: true },
  });
  return current?.status === GenerationTaskStatus.CANCELED;
}

function assertNotAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }
  if (signal.reason instanceof Error) {
    throw signal.reason;
  }
  const error = new Error("生成任务已中止");
  error.name = "AbortError";
  throw error;
}

async function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("生成任务已中止"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function markCanceled(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
): Promise<void> {
  await database.$transaction(async (transaction) => {
  const changed = await transaction.generationTask.updateMany({
    where: {
      attemptCount,
      id: taskId,
      status: GenerationTaskStatus.CANCELED,
    },
    data: {
      providerJob: Prisma.DbNull,
    },
  });
  if (changed.count === 1) await appendGenerationTerminalOutbox(transaction, { taskId, status: "CANCELED" });
  });
}

async function markModerationFailed(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
  categories: readonly string[],
): Promise<"canceled" | "moderation_failed"> {
  return database.$transaction(async (transaction) => {
  const completedAt = new Date();
  const updated = await transaction.generationTask.updateMany({
    where: {
      attemptCount,
      id: taskId,
      status: GenerationTaskStatus.RUNNING,
    },
    data: {
      completedAt,
      errorCode: "CONTENT_MODERATION_FAILED",
      errorMessage: "该内容不符合平台规范",
      manualReviewRequired: false,
      moderationCategories: [...categories],
      moderationCheckedAt: completedAt,
      moderationStatus: ContentModerationStatus.REJECTED,
      output: Prisma.DbNull,
      providerJob: Prisma.DbNull,
      status: GenerationTaskStatus.MODERATION_FAILED,
    },
  });
  if (updated.count === 1) {
    await appendGenerationTerminalOutbox(transaction, { taskId, status: "MODERATION_FAILED", errorCode: "CONTENT_MODERATION_FAILED" });
    return "moderation_failed";
  }
  const current = await transaction.generationTask.findUnique({
    where: { id: taskId },
    select: { status: true },
  });
  if (current?.status === GenerationTaskStatus.CANCELED) {
    await appendGenerationTerminalOutbox(transaction, { taskId, status: "CANCELED" });
    return "canceled";
  }
  if (current?.status === GenerationTaskStatus.MODERATION_FAILED) {
    return "moderation_failed";
  }
  throw new GenerationLeaseLostError("生成任务执行租约已失效");
  });
}

async function markFinalFailure(
  database: GenerationDatabase,
  taskId: string,
  attemptCount: number,
  errorCode: string,
  errorMessage: string,
): Promise<"canceled" | "failed"> {
  return database.$transaction(async (transaction) => {
  const updated = await transaction.generationTask.updateMany({
    where: {
      attemptCount,
      id: taskId,
      status: GenerationTaskStatus.RUNNING,
    },
    data: {
      completedAt: new Date(),
      errorCode,
      errorMessage,
      providerJob: Prisma.DbNull,
      status: GenerationTaskStatus.FAILED,
    },
  });
  if (updated.count === 1) {
    await appendGenerationTerminalOutbox(transaction, { taskId, status: "FAILED", errorCode });
    return "failed";
  }
  const current = await transaction.generationTask.findUnique({ where: { id: taskId }, select: { status: true } });
  if (current?.status === GenerationTaskStatus.CANCELED) {
    await appendGenerationTerminalOutbox(transaction, { taskId, status: "CANCELED" });
    return "canceled";
  }
  throw new GenerationLeaseLostError("生成任务执行租约已失效");
  });
}

async function repairTerminalReceipt(database: GenerationDatabase, taskId: string): Promise<void> {
  await database.$transaction(async (transaction) => {
    const task = await transaction.generationTask.findUnique({ where: { id: taskId }, select: { status: true, errorCode: true } });
    if (!task || task.status !== GenerationTaskStatus.SUCCEEDED && task.status !== GenerationTaskStatus.FAILED && task.status !== GenerationTaskStatus.CANCELED && task.status !== GenerationTaskStatus.MODERATION_FAILED) return;
    const assets = task.status === GenerationTaskStatus.SUCCEEDED ? await transaction.designAsset.findMany({ where: { generationTaskId: taskId }, select: { id: true } }) : [];
    await appendGenerationTerminalOutbox(transaction, { taskId, status: task.status, assetIds: assets.map((asset) => asset.id), errorCode: task.errorCode });
  });
}

async function moderateSafely(
  moderator: ContentModerationService,
  imageUrls: readonly string[],
): Promise<ContentModerationDecision> {
  try {
    return await moderator.moderate(imageUrls);
  } catch {
    return {
      categories: [],
      reason: "unavailable",
      status: "review_required",
    };
  }
}

function event(
  taskId: string,
  status: GenerationTaskEvent["status"],
): GenerationTaskEvent {
  return {
    taskId,
    status,
    timestamp: new Date().toISOString(),
  };
}

async function updateProgressSafely(
  job: Job<GenerationJobData>,
  taskEvent: GenerationTaskEvent,
): Promise<void> {
  await job.updateProgress(taskEvent).catch(() => undefined);
}

function standardErrorCode(error: unknown): string {
  if (error instanceof ImageEditValidationError) return error.code;
  if (error instanceof ContentModerationUnavailableError) {
    return "CONTENT_MODERATION_UNAVAILABLE";
  }
  return error instanceof AiProviderError ? error.code : "GENERATION_FAILED";
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof ImageEditValidationError) return error.message;
  if (error instanceof ContentModerationUnavailableError) {
    return `${error.message}，请稍后重试`;
  }
  if (error instanceof AiProviderError) {
    return error.message.slice(0, 500);
  }
  return "生成失败，请稍后重试";
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
