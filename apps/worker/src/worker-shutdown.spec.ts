import { describe, expect, it, vi } from "vitest";

import { createWorkerShutdown } from "./worker-shutdown";

describe("Worker 关闭", () => {
  it("等待所有正在执行的任务派发后续工作，再关闭队列和数据库", async () => {
    let finishJob!: () => void;
    const job = new Promise<void>(resolve => { finishJob = resolve; });
    const events: string[] = [];
    const worker = { close: vi.fn(async () => {
      await job;
      events.push("enqueue");
    }) };
    const queue = { close: vi.fn(async () => { events.push("queue"); }) };
    const shutdown = createWorkerShutdown([worker], [queue], async () => { events.push("database"); });

    const closed = shutdown();
    expect(shutdown()).toBe(closed);
    expect(queue.close).not.toHaveBeenCalled();
    finishJob();
    await closed;
    expect(events).toEqual(["enqueue", "queue", "database"]);
    expect(worker.close).toHaveBeenCalledOnce();
  });

  it("单个连接关闭失败时仍释放其他队列和数据库，并将失败返回给调用方", async () => {
    const failure = new Error("Redis 已断开");
    const queue = { close: vi.fn().mockResolvedValue(undefined) };
    const finish = vi.fn().mockResolvedValue(undefined);
    const shutdown = createWorkerShutdown([{ close: vi.fn().mockRejectedValue(failure) }], [queue], finish);

    await expect(shutdown()).rejects.toMatchObject({ errors: [failure] });
    expect(queue.close).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
  });
});
