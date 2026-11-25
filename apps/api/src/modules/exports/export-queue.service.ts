import { EXPORT_QUEUE_NAME, type ExportJobData } from "@fashion/shared";
import { Injectable } from "@nestjs/common";

import { RecoverableProducerQueue } from "../../queue-producer-connection";

export interface ExportJobs {
  enqueue(exportId: string): Promise<void>;
}

@Injectable()
export class BullExportJobs extends RecoverableProducerQueue<ExportJobData> implements ExportJobs {
  constructor() { super(EXPORT_QUEUE_NAME, "导出"); }

  async enqueue(exportId: string): Promise<void> {
    const queue = await this.getQueue();
    const job = await queue.getJob(`render-${exportId}`);
    if (job) {
      const state = await job.getState();
      if (state === "failed" || state === "completed") await this.retryFinishedJob(job, state);
      return;
    }
    await queue.add(
      "render",
      { action: "render", exportId },
      {
        attempts: 2,
        backoff: { delay: 2_000, type: "exponential" },
        jobId: `render-${exportId}`,
        removeOnComplete: { age: 7 * 24 * 60 * 60 },
        removeOnFail: { age: 30 * 24 * 60 * 60 },
      },
    );
  }

  async state(exportId: string): Promise<string> {
    const queue = await this.getQueue();
    const job = await queue.getJob(`render-${exportId}`);
    return job ? job.getState() : "missing";
  }
}
