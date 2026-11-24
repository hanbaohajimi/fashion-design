import { FITTING_ROOM_ATLAS_VERSION, FITTING_ROOM_ORBIT_QUEUE, type FittingOrbitJob } from "@fashion/shared";
import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import { queueProducerConnection } from "../../queue-producer-connection";

@Injectable()
export class FittingRoomQueue implements OnModuleDestroy {
  private readonly logger = new Logger(FittingRoomQueue.name);
  private queue?: Queue<FittingOrbitJob>;

  private producer() {
    if (!this.queue) {
      this.queue = new Queue<FittingOrbitJob>(FITTING_ROOM_ORBIT_QUEUE, { connection: queueProducerConnection() });
      this.queue.on("error", () => this.logger.warn("试衣间队列暂时不可用"));
    }
    return this.queue;
  }

  async orbit(id: string) {
    // The worker also reads pending rows on startup and after Redis interruptions.
    await this.producer().add("orbit", { orbitId: id }, { jobId: `orbit-${id}`, removeOnComplete: true, removeOnFail: true });
  }

  async analyzeFront(id: string) {
    await this.producer().add("front-hotspots", { frontId: id }, {
      jobId: `front-${id}`, removeOnComplete: { age: 300, count: 500 }, removeOnFail: true,
    });
  }

  async upgradeOrbit(id: string) {
    const job = await this.producer().add("upgrade-atlas", { upgradeOrbitId: id }, {
      jobId: `orbit-atlas-v${FITTING_ROOM_ATLAS_VERSION}-${id}`, attempts: 2,
      backoff: { type: "fixed", delay: 3000 }, removeOnComplete: true, removeOnFail: { age: 300, count: 100 },
    });
    if (await job.getState() !== "failed") return true;
    const previous = job.id && await this.producer().getJob(job.id);
    if (!previous || !previous.finishedOn || Date.now() - previous.finishedOn < 300_000) return false;
    await previous.retry();
    return true;
  }

  async onModuleDestroy() {
    await this.queue?.close();
  }
}
