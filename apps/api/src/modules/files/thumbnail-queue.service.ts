import type { PrismaClient } from "@fashion/db";
import { THUMBNAIL_FAILURE, THUMBNAIL_QUEUE_NAME, thumbnailFailureMessage, thumbnailJobOptions, type ThumbnailJobData } from "@fashion/shared";
import { Injectable } from "@nestjs/common";
import { RecoverableProducerQueue } from "../../queue-producer-connection";

type FailureReceipt = { failure: string };

export interface ThumbnailJobs {
  enqueue(fileId: string, completedAt: Date): Promise<void> | Promise<FailureReceipt | undefined>;
}

/** A terminal Bull receipt can outlive the worker that was writing its DB status. */
export async function ensureThumbnailJob(
  database: Pick<PrismaClient, "fileAsset">, jobs: ThumbnailJobs, fileId: string, completedAt: Date | null,
) {
  if (!completedAt) throw new Error("缩略图任务缺少上传完成时间");
  const receipt = await jobs.enqueue(fileId, completedAt);
  if (receipt) {
    await database.fileAsset.updateMany({
      where: { id: fileId, completedAt, status: "PROCESSING" },
      data: { status: "FAILED", errorMessage: thumbnailFailureMessage(receipt.failure) },
    });
  }
}

@Injectable()
export class BullThumbnailJobs extends RecoverableProducerQueue<ThumbnailJobData> implements ThumbnailJobs {
  constructor() { super(THUMBNAIL_QUEUE_NAME, "缩略图"); }

  async enqueue(fileId: string, completedAt: Date): Promise<FailureReceipt | undefined> {
    const queue = await this.getQueue();
    const options = thumbnailJobOptions(fileId, completedAt);
    const existing = await queue.getJob(options.jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === "failed") return { failure: existing.failedReason || "缩略图处理失败，请重新上传" };
      if (state === "completed") return { failure: THUMBNAIL_FAILURE.incomplete };
      if (state !== "unknown") return;
    }
    // Keep an in-flight legacy job if it was created for this upload; newer generations
    // get their own ID even while the previous upload still has a retained receipt.
    const legacy = await queue.getJob(fileId);
    if (legacy && (legacy.data.completedAt ? legacy.data.completedAt === completedAt.toISOString() : legacy.timestamp >= completedAt.getTime())) {
      const state = await legacy.getState();
      if (state === "failed") return { failure: legacy.failedReason || "缩略图处理失败，请重新上传" };
      if (state !== "completed" && state !== "unknown") return;
    }
    try {
      await queue.add("generate", { fileId, completedAt: completedAt.toISOString() }, options);
    } catch (error) {
      if (!(await queue.getJob(options.jobId).catch(() => undefined))) throw error;
    }
    return undefined;
  }
}
