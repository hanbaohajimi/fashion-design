import type { GenerationJobData, GenerationTaskEvent } from "@fashion/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { createServer, type Socket } from "node:net";
import { lastValueFrom } from "rxjs";
import { describe, expect, it, vi } from "vitest";

import { queueProducerConnection } from "../../queue-producer-connection";
import { GenerationEventsService } from "./generation-events.service";
import { BullGenerationJobs } from "./generation-queue.service";
import { BullExportJobs } from "../exports/export-queue.service";

describe("GenerationEventsService", () => {
  it("Redis 建连无响应时派发及时交还控制，订阅仍读取持久化终态并能退出", async () => {
    const sockets = new Set<Socket>();
    const stalled = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
    const address = stalled.address();
    if (!address || typeof address === "string") throw new Error("未分配局部测试端口");
    vi.stubEnv("REDIS_URL", `redis://127.0.0.1:${address.port}`);
    const jobs = new BullGenerationJobs();
    const exports = new BullExportJobs();
    const events = new GenerationEventsService("stalled-handshake");
    try {
      const initial = { taskId: "test", status: "queued" as const, timestamp: new Date().toISOString() };
      const done = { ...initial, status: "succeeded" as const };
      const stream = events.stream(initial, async () => done);
      await expect(lastValueFrom(stream)).resolves.toEqual({ type: "generation", data: done });
      await Promise.all([
        expect(jobs.enqueue("test", "owner")).rejects.toThrow(),
        expect(exports.enqueue("test-export")).rejects.toThrow(),
      ]);
    } finally {
      try {
        await Promise.all([jobs.onModuleDestroy(), exports.onModuleDestroy(), events.onModuleDestroy()]);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => stalled.close(() => resolve()));
        vi.unstubAllEnvs();
      }
    }
  }, 7_000);

  it("QueueEvents 状态在 1 秒内推送给 SSE 订阅者", async () => {
    const queueName = `generation-events-${crypto.randomUUID()}`;
    const taskId = crypto.randomUUID();
    const service = new GenerationEventsService(queueName);
    const queue = new Queue<GenerationJobData>(queueName, {
      connection: queueProducerConnection(),
    });
    const url = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
    const inspector = new Redis(url);
    let emittedAt = 0;
    let status: GenerationTaskEvent["status"] = "queued";
    const snapshot = (): GenerationTaskEvent => ({ taskId, status, timestamp: new Date().toISOString() });
    const worker = new Worker<GenerationJobData>(queueName, async (job) => {
      emittedAt = Date.now();
      status = "running";
      await job.updateProgress({ taskId, status: "running", timestamp: new Date().toISOString() });
    }, { connection: { url } });

    try {
      const stream = service.stream(snapshot(), async () => snapshot());
      let pushedAt = 0;
      const running = new Promise<void>((resolve) => {
        stream.subscribe((message) => {
          if (
            typeof message.data === "object" &&
            message.data !== null &&
            "status" in message.data &&
            message.data.status === "running"
          ) {
            pushedAt = Date.now();
            resolve();
          }
        });
      });
      await worker.waitUntilReady();
      await queue.add(
        "generate",
        { taskId, userId: "user-1" },
        { jobId: taskId },
      );
      expect(await inspector.exists(queue.toKey(taskId))).toBe(1);

      await Promise.race([
        running,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("SSE 状态未在 1 秒内到达")),
            1_000,
          ),
        ),
      ]);
      expect(pushedAt - emittedAt).toBeLessThan(1_000);
    } finally {
      await worker.close();
      inspector.disconnect();
      await queue.obliterate({ force: true });
      await queue.close();
      await service.onModuleDestroy();
    }
  });
});
