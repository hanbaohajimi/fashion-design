// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { CanvasCommand } from "@fashion/shared";
import { afterEach, expect, it, vi } from "vitest";
import { CanvasApiError, runCanvasCommand } from "./canvas-api";
import { useCanvasResourceImport } from "./use-canvas-resource-import";

vi.mock("./canvas-api", async (load) => ({
  ...await load<typeof import("./canvas-api")>(),
  runCanvasCommand: vi.fn(),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const placement = (): CanvasCommand => ({
  type: "place_canvas_material", mutationId: crypto.randomUUID(), nodeId: "fabric",
  placement: "reference", expectedUpdatedAt: "2026-11-22T00:00:00.000Z",
});
const receipt = { nodeId: "fabric" } as Awaited<ReturnType<typeof runCanvasCommand>>;
const open = () => {
  const callbacks = { onGraph: vi.fn(), placed: vi.fn(), attach: vi.fn() };
  return { callbacks, ...renderHook(() => useCanvasResourceImport("project", callbacks)) };
};

it("素材版本被拒后解锁选择并刷新项目；首次导入的等待期间只显示进行状态", async () => {
  const { result } = open();
  let reject!: (cause: Error) => void;
  vi.mocked(runCanvasCommand).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const refresh = vi.fn();
  window.addEventListener("fashion-workflow:refresh", refresh, { once: true });
  const command = placement();
  let first!: Promise<string>;
  act(() => { first = result.current.execute(command, "video"); });
  expect(result.current.importing).toBe(true);
  await expect(result.current.execute(command, "another-video")).rejects.toThrow("请先确认");
  await act(async () => {
    reject(new CanvasApiError("素材已更新，请重新选择", 409));
    await expect(first).rejects.toThrow("重新选择");
  });
  expect(result.current.pending).toBeNull();
  expect(result.current.importing).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
  vi.mocked(runCanvasCommand).mockResolvedValueOnce(receipt);
  await act(async () => { await expect(result.current.execute(placement(), "video")).resolves.toBe("fabric"); });
  expect(runCanvasCommand).toHaveBeenCalledTimes(2);
});

it("丢失回执沿用同一请求，素材确认后仅重试未完成的节点关联", async () => {
  const { callbacks, result } = open();
  const command = placement();
  vi.mocked(runCanvasCommand).mockRejectedValueOnce(new Error("连接中断")).mockResolvedValueOnce(receipt);
  callbacks.attach.mockRejectedValueOnce(new CanvasApiError("节点已更新", 409));
  await act(async () => { await expect(result.current.execute(command, "video")).rejects.toThrow("连接中断"); });
  expect(result.current.pending?.command).toBe(command);
  await act(async () => { await expect(result.current.execute()).rejects.toThrow("节点已更新"); });
  expect(result.current.pending?.nodeId).toBe("fabric");
  await act(async () => { await expect(result.current.execute()).resolves.toBe("fabric"); });
  expect(result.current.pending).toBeNull();
  expect(vi.mocked(runCanvasCommand).mock.calls).toEqual([["project", command], ["project", command]]);
  expect(callbacks.attach.mock.calls).toEqual([["video", "fabric"], ["video", "fabric"]]);
});
