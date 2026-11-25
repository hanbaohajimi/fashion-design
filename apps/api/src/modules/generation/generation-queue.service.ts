import {
  GENERATION_QUEUE_NAME,
  type GenerationJobData,
  type GenerationTaskEvent,
} from "@fashion/shared";
import { Injectable } from "@nestjs/common";

import { RecoverableProducerQueue } from "../../queue-producer-connection";

import type { GenerationJobs } from "./generation.service";

@Injectable()
export class BullGenerationJobs extends RecoverableProducerQueue<GenerationJobData> implements GenerationJobs {
  constructor() { super(GENERATION_QUEUE_NAME, "生成"); }

  async state(taskId: string): Promise<string> {
    const queue = await this.getQueue();
    const job = await queue.getJob(taskId);
    return job ? job.getState() : "missing";
  }

  async enqueue(taskId: string, userId: string): Promise<void> {
    const queue = await this.getQueue();
    let job = await queue.getJob(taskId);
    if (job) {
      const state = await job.getState();
      if (state === "failed") {
        await this.retryFinishedJob(job, "failed");
      } else if (state === "completed") {
        await this.retryFinishedJob(job, "completed");
      }
    }

    job ??= await queue.add(
      "generate",
      { taskId, userId },
      {
        attempts: 2,
        backoff: { delay: 1_000, type: "exponential" },
        jobId: taskId,
        removeOnComplete: { age: 7 * 24 * 60 * 60 },
        removeOnFail: { age: 30 * 24 * 60 * 60 },
      },
    );
    await job
      .updateProgress(this.event(taskId, "queued"))
      .catch(() => undefined);
  }

  async cancel(taskId: string): Promise<void> {
    const queue = await this.getQueue();
    const job = await queue.getJob(taskId);
    if (!job) {
      return;
    }

    await job
      .updateProgress(this.event(taskId, "canceled"))
      .catch(() => undefined);
    const state = await job.getState();
    if (state !== "active") {
      await job.remove();
    }
  }

  private event(
    taskId: string,
    status: GenerationTaskEvent["status"],
  ): GenerationTaskEvent {
    return {
      taskId,
      status,
      timestamp: new Date().toISOString(),
    };
  }
}
