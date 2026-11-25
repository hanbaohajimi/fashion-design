import { COLLECTION_SIMILARITY_QUEUE_NAME, collectionSimilarityJobOptions, type CollectionSimilarityJobData } from "@fashion/shared";
import { Injectable } from "@nestjs/common";
import { RecoverableProducerQueue } from "../../queue-producer-connection";

@Injectable()
export class BullCollectionSimilarityJobs extends RecoverableProducerQueue<CollectionSimilarityJobData> {
  constructor() { super(COLLECTION_SIMILARITY_QUEUE_NAME, "系列相似度"); }

  async enqueue(data: CollectionSimilarityJobData) {
    const queue = await this.getQueue();
    // BullMQ atomically ignores a duplicate job ID, including retained terminal jobs.
    await queue.add("analyze-collection", data, collectionSimilarityJobOptions(data));
  }

  async state(data: CollectionSimilarityJobData) {
    const queue = await this.getQueue();
    const job = await queue.getJob(collectionSimilarityJobOptions(data).jobId);
    return job ? job.getState() : "missing";
  }
}
