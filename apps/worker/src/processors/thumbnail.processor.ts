import { FileStatus, type FileAsset, type PrismaClient } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { isHeifImage, openUprightImage, type UprightImage } from "@fashion/image";
import sharp from "sharp";
import { THUMBNAIL_FAILURE, thumbnailFailureMessage, type ThumbnailJobData, type VisualSummarySource } from "@fashion/shared";
import { UnrecoverableError, type Job } from "bullmq";

import type { ThumbnailStorage } from "../storage";

const THUMBNAIL_SIZES = [256, 1024] as const;

type ThumbnailDatabase = Pick<PrismaClient, "fileAsset">;


export interface ThumbnailProcessorDependencies {
  readonly database: ThumbnailDatabase;
  readonly storage: ThumbnailStorage;
  readonly visualSummaryJobs?: { enqueue(source: VisualSummarySource): Promise<void> };
}

function renderThumbnail(prepared: UprightImage, size: number): Promise<Buffer> {
  return prepared.image.clone()
    .resize({ fit: "inside", width: size, height: size, withoutEnlargement: true })
    .webp({ effort: 4, quality: 82 })
    .toBuffer();
}

function thumbnailKey(file: FileAsset, size: number, attemptId: string): string {
  if (!file.completedAt) {
    throw new Error("缩略图任务缺少上传完成时间");
  }
  return `thumbnails/${file.ownerId}/${file.id}/${file.completedAt.getTime()}/${attemptId}/${size}.webp`;
}

function isReadyForGeneration(
  current: FileAsset | null | undefined,
  completedAt: Date,
): boolean {
  return (
    current?.status === FileStatus.READY &&
    current.completedAt?.getTime() === completedAt.getTime() &&
    Boolean(current.thumbnail256Key && current.thumbnail1024Key)
  );
}

async function cleanupUnreferencedThumbnails(
  storage: ThumbnailStorage,
  attemptedKeys: readonly string[],
  current: FileAsset | null,
): Promise<void> {
  const referenced = new Set(
    [current?.thumbnail256Key, current?.thumbnail1024Key].filter(
      (key): key is string => Boolean(key),
    ),
  );
  await Promise.allSettled(
    [...new Set(attemptedKeys)]
      .filter((key) => !referenced.has(key))
      .map((key) => storage.delete(key)),
  );
}

export function createThumbnailProcessor({
  database,
  storage,
  visualSummaryJobs,
}: ThumbnailProcessorDependencies) {
  return async (fileId: string, expectedCompletedAt?: string): Promise<void> => {
    const file = await database.fileAsset.findUnique({
      where: { id: fileId },
    });
    if (!file) {
      throw new Error(`缩略图文件记录不存在：${fileId}`);
    }
    if (expectedCompletedAt !== undefined && file.completedAt?.toISOString() !== expectedCompletedAt) return;
    if (file.status === FileStatus.READY && file.thumbnail1024Key) {
      await visualSummaryJobs?.enqueue({ kind: "file", id: file.id }).catch(() => undefined);
      return;
    }
    if (
      !file.completedAt ||
      (file.status !== FileStatus.PROCESSING &&
        (file.status !== FileStatus.FAILED || expectedCompletedAt !== undefined))
    ) {
      return;
    }

    const attemptId = randomUUID();
    const thumbnail256Key = thumbnailKey(file, 256, attemptId);
    const thumbnail1024Key = thumbnailKey(file, 1024, attemptId);
    const attemptedKeys: string[] = [];
    let reconciledCurrent: FileAsset | null | undefined;
    let stage: "read" | "decode" | "write" | "finalize" = "read";

    try {
      const original = await storage.get(file.objectKey);
      stage = "decode";
      const prepared = await openUprightImage(original, isHeifImage(original) ? { maxEdge: 1024 } : {});
      for (const size of THUMBNAIL_SIZES) {
        const key = size === 256 ? thumbnail256Key : thumbnail1024Key;
        stage = "decode";
        const thumbnail = await renderThumbnail(prepared, size);
        attemptedKeys.push(key);
        stage = "write";
        await storage.put(key, thumbnail, "image/webp");
      }

      stage = "finalize";
      const finalized = await database.fileAsset.updateMany({
        where: {
          completedAt: file.completedAt,
          id: file.id,
          status: expectedCompletedAt === undefined ? { in: [FileStatus.PROCESSING, FileStatus.FAILED] } : FileStatus.PROCESSING,
        },
        data: {
          errorMessage: null,
          height: prepared.height,
          status: FileStatus.READY,
          thumbnail1024Key,
          thumbnail256Key,
          width: prepared.width,
        },
      });
      if (finalized.count === 0) {
        reconciledCurrent = await database.fileAsset.findUnique({
          where: { id: file.id },
        });
        if (isReadyForGeneration(reconciledCurrent, file.completedAt)) {
          await cleanupUnreferencedThumbnails(storage, attemptedKeys, reconciledCurrent);
          await visualSummaryJobs?.enqueue({ kind: "file", id: file.id }).catch(() => undefined);
          return;
        }
        if (
          reconciledCurrent?.completedAt?.getTime() !==
          file.completedAt.getTime()
        ) {
          throw new Error("缩略图任务处理世代已变化");
        }
        throw new Error("缩略图任务状态已发生变化");
      }
      // A failed optional analysis queue must not turn a completed upload into a failed file.
      await visualSummaryJobs?.enqueue({ kind: "file", id: file.id }).catch(() => undefined);
    } catch (error) {
      if (reconciledCurrent === undefined) {
        try {
          reconciledCurrent = await database.fileAsset.findUnique({
            where: { id: file.id },
          });
        } catch {
          // 数据库完成写可能已经提交；无法对账时保留对象比误删已引用对象更安全。
        }
      }
      if (reconciledCurrent !== undefined) {
        await cleanupUnreferencedThumbnails(
          storage,
          attemptedKeys,
          reconciledCurrent,
        );
      }
      if (isReadyForGeneration(reconciledCurrent, file.completedAt)) {
        await visualSummaryJobs?.enqueue({ kind: "file", id: file.id }).catch(() => undefined);
        return;
      }
      const failure = thumbnailAttemptFailure(stage, error);
      // BullMQ decides whether this attempt is terminal after the processor throws.
      if (expectedCompletedAt !== undefined) throw failure;
      await database.fileAsset
        .updateMany({
          where: {
            completedAt: file.completedAt,
            id: file.id,
            status: {
              in: [FileStatus.PROCESSING, FileStatus.FAILED],
            },
          },
          data: {
            errorMessage: thumbnailFailureMessage(failure.message),
            status: FileStatus.FAILED,
          },
        })
        .catch(() => undefined);
      throw failure;
    }
  };
}

function thumbnailAttemptFailure(stage: "read" | "decode" | "write" | "finalize", cause: unknown): Error {
  if (stage === "read" || stage === "write") return new Error(THUMBNAIL_FAILURE[stage], { cause });
  if (stage === "decode") {
    const message = thumbnailFailureMessage(cause instanceof Error ? cause.message : undefined);
    if (message === THUMBNAIL_FAILURE.decode || message === THUMBNAIL_FAILURE.pixels) {
      const failure = new UnrecoverableError(message);
      failure.cause = cause;
      return failure;
    }
  }
  return cause instanceof Error ? cause : new Error(THUMBNAIL_FAILURE.unknown, { cause });
}

export async function markThumbnailFailed(
  database: ThumbnailDatabase, job: Pick<Job<ThumbnailJobData>, "data" | "finishedOn">, error: Error,
) {
  if (typeof job.finishedOn !== "number" || !job.data.completedAt) return;
  await database.fileAsset.updateMany({
    where: { id: job.data.fileId, completedAt: new Date(job.data.completedAt), status: FileStatus.PROCESSING },
    data: { status: FileStatus.FAILED, errorMessage: thumbnailFailureMessage(error.message) },
  });
}

/** Bind jobs left by the fileId-only producer before they read or publish any bytes. */
export async function bindLegacyThumbnailJob(
  database: ThumbnailDatabase, job: Pick<Job<ThumbnailJobData>, "data" | "timestamp" | "attemptsMade" | "updateData">,
) {
  const file = await database.fileAsset.findUnique({ where: { id: job.data.fileId },
    select: { id: true, completedAt: true, status: true } });
  if (!file?.completedAt || file.completedAt.getTime() > job.timestamp) return;
  const completedAt = file.completedAt.toISOString();
  // Previous workers reported FAILED before BullMQ scheduled the next attempt.
  if (file.status === FileStatus.FAILED && job.attemptsMade > 0) {
    await database.fileAsset.updateMany({ where: { id: file.id, completedAt: file.completedAt, status: FileStatus.FAILED },
      data: { status: FileStatus.PROCESSING, errorMessage: null } });
  }
  await job.updateData({ fileId: file.id, completedAt });
  return completedAt;
}

// Sharp 的默认全局缓存会让压力测试看起来像持续增长；worker 使用受控并发，
// 每个任务只保留当前原图和一个输出缩略图。
sharp.cache(false);
