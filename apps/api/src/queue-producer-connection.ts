import { Logger, type OnModuleDestroy } from "@nestjs/common";
import { Queue, type Job } from "bullmq";

export function queueConnection() {
  return { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
}

export function queueProducerConnection() {
  return {
    ...queueConnection(),
    commandTimeout: 5_000,
    maxRetriesPerRequest: 1,
  };
}

const INITIAL_CONNECTION_MS = 1_500;

/** Producer for jobs already persisted in PostgreSQL and repaired by the dispatcher. */
export abstract class RecoverableProducerQueue<Data> implements OnModuleDestroy {
  private queue: Queue<Data> | undefined;
  private initialConnection: Promise<void> | undefined;

  protected constructor(private readonly name: string, private readonly label: string) {}

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }

  protected async getQueue(): Promise<Queue<Data>> {
    if (!this.queue) {
      const queue = new Queue<Data>(this.name, {
        connection: { ...queueProducerConnection(), connectTimeout: INITIAL_CONNECTION_MS },
      }).on("error", () => Logger.warn(`${this.label}队列连接异常，持久化任务将重试派发`, this.name));
      this.queue = queue;
      // BullMQ waits through reconnects before it sends the first command.
      // Release callers on the first connection error while the queue reconnects.
      this.initialConnection = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`${this.label}队列连接超时`)), INITIAL_CONNECTION_MS);
        timeout.unref();
        queue.once("error", reject);
        void queue.waitUntilReady().then(() => {
          this.initialConnection = undefined;
          resolve();
        }, (error: unknown) => {
          // A rejected BullMQ initialization cannot recover on this instance.
          this.queue = undefined;
          this.initialConnection = undefined;
          reject(error);
          void queue.close().catch(() => Logger.warn(`未就绪的${this.label}队列关闭失败`, this.name));
        }).finally(() => {
          clearTimeout(timeout);
          queue.off("error", reject);
        });
      });
    }
    await this.initialConnection;
    return this.queue;
  }

  protected async retryFinishedJob(
    job: Pick<Job, "getState" | "retry">,
    state: "completed" | "failed",
  ): Promise<void> {
    try {
      await job.retry(state, {
        resetAttemptsMade: true,
        resetAttemptsStarted: true,
      });
    } catch (error) {
      if ((await job.getState()) === state) {
        throw error;
      }
    }
  }
}
