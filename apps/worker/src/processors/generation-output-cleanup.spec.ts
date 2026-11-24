import { describe, expect, it, vi } from "vitest";
import { generationOutputKeys, sweepGenerationOutputs } from "./generation-output-cleanup";

function batch(taskId: string, taskStatus: string | null, taskAttempt: number | null) {
  return { taskId, userId: "user", attemptCount: 2, imageCount: 1, nextCheckAt: new Date(60_000), taskStatus, taskAttempt };
}

function fixture(due: ReturnType<typeof batch>[]) {
  const query = vi.fn().mockResolvedValueOnce(due).mockResolvedValue([]);
  const clear = vi.fn().mockResolvedValue({ count: 1 });
  const remove = vi.fn().mockResolvedValue(undefined);
  const database = { $queryRaw: query, generationOutputBatch: { deleteMany: clear } };
  return { query, clear, remove, sweep: (taskId?: string) => sweepGenerationOutputs(database as never, { delete: remove }, taskId) };
}

describe("持久生成输出清理", () => {
  it("定向核对将任务编号作为 SQL 参数传入认领条件", async () => {
    const test = fixture([]);
    const taskId = "legacy'output-1";
    await test.sweep(taskId);
    expect(test.query.mock.calls[0]?.[1]).toMatchObject({ strings: ["AND b.task_id = ", ""], values: [taskId] });
  });
  it("同代运行与异常的未来代次等待，已成功同代只移除登记", async () => {
    const committed = batch("winner", "SUCCEEDED", 2);
    const test = fixture([batch("running", "RUNNING", 2), batch("future", "QUEUED", 1), committed]);
    await test.sweep();
    expect(test.remove).not.toHaveBeenCalled();
    expect(test.clear.mock.calls).toEqual([[{ where: {
      taskId: "winner", attemptCount: 2, nextCheckAt: committed.nextCheckAt,
    } }]]);
  });

  it("存储暂不可用保留登记，仍清理同批其他键和其他到期任务", async () => {
    const failed = batch("failed", "FAILED", 2);
    const next = batch("old", "RUNNING", 3);
    const test = fixture([failed, next]);
    test.remove.mockRejectedValueOnce(new Error("storage offline"));
    await expect(test.sweep()).rejects.toThrow("等待重试");
    expect(test.remove.mock.calls.map(([key]) => key)).toEqual([
      "generated/user/failed-1/attempt-2/source", "generated/user/failed-1/attempt-2/thumbnail-1024.webp",
      "generated/user/old-1/attempt-2/source", "generated/user/old-1/attempt-2/thumbnail-1024.webp",
    ]);
    expect(test.clear).toHaveBeenCalledExactlyOnceWith({ where: {
      taskId: "old", attemptCount: 2, nextCheckAt: next.nextCheckAt,
    } });
  });

  it("无法读取引用时保留对象和清理登记", async () => {
    const test = fixture([batch("missing", null, null)]);
    test.query.mockRejectedValueOnce(new Error("database offline"));
    await expect(test.sweep()).rejects.toThrow("等待重试");
    expect(test.remove).not.toHaveBeenCalled();
    expect(test.clear).not.toHaveBeenCalled();
  });

  it("只删除未引用的实际输出，保留同批其他文件中的显式引用", async () => {
    const test = fixture([{ ...batch("missing", null, null), imageCount: 10 }]);
    const { contentKey, thumbnailKey } = generationOutputKeys("user", "missing", 2, 9);
    test.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ url: `s3://${contentKey}` }]);
    await test.sweep();
    expect(test.remove).toHaveBeenCalledTimes(19);
    expect(test.remove).toHaveBeenCalledWith(thumbnailKey);
    expect(test.remove).not.toHaveBeenCalledWith(contentKey);
    expect(test.clear).toHaveBeenCalledOnce();
  });
});
