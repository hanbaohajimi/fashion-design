import type { GenerationTaskEvent } from "@fashion/shared";
import type { MessageEvent } from "@nestjs/common";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationEventsService } from "./generation-events.service";
import { BullGenerationJobs } from "./generation-queue.service";

const queue = vi.hoisted(() => ({
  open: vi.fn(), ready: vi.fn(), getJob: vi.fn(), close: vi.fn(),
}));
vi.mock("bullmq", () => ({
  Queue: class extends EventEmitter {
    waitUntilReady = queue.ready;
    getJob = queue.getJob;
    close = queue.close;
  },
  QueueEvents: class extends EventEmitter {
    constructor() {
      super();
      queue.open(this);
    }
    async close() {}
  },
}));

const snapshot = (status: GenerationTaskEvent["status"]): GenerationTaskEvent => ({
  taskId: "task", status, timestamp: new Date().toISOString(),
});

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("BullMQ 初始化被拒绝时关闭旧队列，并在后续请求中重新连接", async () => {
  const jobs = new BullGenerationJobs();
  queue.ready.mockRejectedValueOnce(new Error("首次握手失败")).mockResolvedValue(undefined);
  queue.close.mockResolvedValue(undefined);
  queue.getJob.mockResolvedValue(undefined);
  await expect(jobs.state("task")).rejects.toThrow("首次握手失败");
  expect(queue.close).toHaveBeenCalledOnce();
  await expect(jobs.state("task")).resolves.toBe("missing");
  expect(queue.ready).toHaveBeenCalledTimes(2);
  expect(queue.getJob).toHaveBeenCalledExactlyOnceWith("task");
  await jobs.onModuleDestroy();
});

it("初次等待超时后恢复的连接仍可供后续任务使用", async () => {
  vi.useFakeTimers();
  const jobs = new BullGenerationJobs();
  let connect!: () => void;
  queue.ready.mockReturnValue(new Promise<void>((resolve) => { connect = resolve; }));
  queue.close.mockResolvedValue(undefined);
  queue.getJob.mockResolvedValue(undefined);
  const first = expect(jobs.state("first")).rejects.toThrow("连接超时");
  await vi.advanceTimersByTimeAsync(1_500);
  await first;
  await expect(jobs.state("while-offline")).rejects.toThrow("连接超时");
  connect();
  await vi.advanceTimersByTimeAsync(0);
  await expect(jobs.state("after-recovery")).resolves.toBe("missing");
  expect(queue.ready).toHaveBeenCalledOnce();
  expect(queue.getJob).toHaveBeenCalledExactlyOnceWith("after-recovery");
  await jobs.onModuleDestroy();
});

describe("生成任务订阅", () => {
  it("订阅已结束的任务时直接发送快照并完成", () => {
    const service = new GenerationEventsService();
    const initial = snapshot("succeeded");
    const read = vi.fn();
    const next = vi.fn();
    const complete = vi.fn();
    service.stream(initial, read).subscribe({ next, complete });
    expect(next).toHaveBeenCalledExactlyOnceWith({ data: initial, type: "generation" });
    expect(complete).toHaveBeenCalledOnce();
    expect(queue.open).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("订阅建立前完成的任务在初始复查时送达", async () => {
    vi.useFakeTimers();
    const service = new GenerationEventsService();
    const received: MessageEvent[] = [];
    const complete = vi.fn();
    const done = snapshot("succeeded");
    service.stream(snapshot("running"), async () => done).subscribe({
      next: (message) => received.push(message), complete,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(received.at(-1)).toEqual({ type: "generation", data: done });
    expect(complete).toHaveBeenCalledOnce();
    await service.onModuleDestroy();
  });

  it("队列历史失败事件不会覆盖数据库状态，静默对账产生的失败在心跳时送达", async () => {
    vi.useFakeTimers();
    const service = new GenerationEventsService();
    const received: MessageEvent[] = [];
    const complete = vi.fn();
    const read = vi.fn().mockResolvedValue(snapshot("running"));
    service.stream(snapshot("running"), read).subscribe({
      next: (message) => received.push(message), complete,
    });
    await vi.advanceTimersByTimeAsync(0);
    const events = queue.open.mock.calls[0]?.[0] as EventEmitter;
    events.emit("failed", { jobId: "different" });
    events.emit("failed", { jobId: "task" });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(received).toHaveLength(1);
    expect(complete).not.toHaveBeenCalled();
    const done = snapshot("failed");
    read.mockResolvedValue(done);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(received.at(-1)).toEqual({ type: "generation", data: done });
    expect(complete).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(3);
    await service.onModuleDestroy();
  });
});
