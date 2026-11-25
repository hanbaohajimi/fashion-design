import { afterEach, expect, it, vi } from "vitest";
import type { CanvasCommand } from "@fashion/shared";
import { CanvasApiError, runCanvasCommand } from "./canvas-api";
import { importCanvasUpload, type CanvasUploadReceipt } from "./import-canvas-upload";
import { prepareCanvasUpload } from "./prepare-canvas-upload";
import type { CanvasUploadAttempt, CanvasUploadRow } from "./use-canvas-upload-batch";

vi.mock("./canvas-api", async load => ({ ...await load<typeof import("./canvas-api")>(), runCanvasCommand: vi.fn() }));
vi.mock("./prepare-canvas-upload", () => ({ prepareCanvasUpload: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const attempt = (name: string): CanvasUploadAttempt => {
  const row: CanvasUploadRow = { id: crypto.randomUUID(), name, size: 1, mime: "image/png", modified: 1 };
  return { row, signal: new AbortController().signal, progress: vi.fn(), save: patch => Object.assign(row, patch) };
};
const makePlacement = (row: CanvasUploadRow) => ({ type: "import_reference_image" as const, mutationId: row.id,
  fileId: row.name, placement: "canvas" as const, position: { x: 10, y: 25 } });
function receipt(nodeId: string, revision: number): CanvasUploadReceipt {
  const timestamp = "2026-11-25T00:00:00.000Z";
  return { nodeId, graph: { projectId: "project", revision, layoutRevision: revision, edges: [], nodes: [{
    id: nodeId, kind: "asset", type: "reference_image", title: "参考图", status: "completed",
    x: 10, y: 25, payload: {}, createdAt: timestamp, updatedAt: timestamp,
  }] }, canvas: { projectId: "project", revision, bindings: [], formatVersion: 1, canEdit: true, snapshot: {}, initializedFrom: "empty" } };
}

it("第二项已提交但断回执时先对齐权威画布版本，第三项才基于新版本保存", async () => {
  const [first, second, third] = [attempt("A"), attempt("B"), attempt("C")] as const;
  const accepted = new Map<string, CanvasCommand>();
  let server = 8, local = 8;
  const unavailable = () => new CanvasApiError("白板已更新，本地草稿仍保留", 409);
  const flush = vi.fn(async () => { if (server !== local) throw unavailable(); });
  vi.mocked(prepareCanvasUpload).mockResolvedValue({} as Awaited<ReturnType<typeof prepareCanvasUpload>>);
  vi.mocked(runCanvasCommand).mockImplementation(async (_, command) => {
    if (!accepted.has(command.mutationId)) {
      accepted.set(command.mutationId, command); server++;
      if (command.mutationId === second.row.id) throw new TypeError("导入回执中断");
    } else expect(command).toEqual(accepted.get(command.mutationId));
    return receipt("node-" + command.mutationId, server);
  });
  const apply = vi.fn(async (result: CanvasUploadReceipt) => { local = result.canvas.revision; });
  const execute = (item: CanvasUploadAttempt) => importCanvasUpload("project", item, {
    kind: "image", flush, placement: () => makePlacement(item.row), apply,
  });
  await execute(first);
  await expect(execute(second)).rejects.toThrow("导入回执中断");
  expect(local).toBe(9); expect(server).toBe(10);
  expect(second.row.command).toEqual(makePlacement(second.row));
  await expect(execute(second)).resolves.toBe("node-" + second.row.id);
  expect(flush).toHaveBeenCalledTimes(2);
  expect(local).toBe(10);
  await execute(third);
  expect(flush).toHaveBeenCalledTimes(3);
  expect(prepareCanvasUpload).toHaveBeenCalledTimes(3);
  expect(vi.mocked(runCanvasCommand).mock.calls.map(call => call[1].mutationId)).toEqual([first.row.id, second.row.id, second.row.id, third.row.id]);
  expect(accepted.size).toBe(3); expect(local).toBe(11);
});

it("本地布局与远端真实冲突时保留已受理命令，待草稿处理后继续核对同一节点", async () => {
  const entry = attempt("sample");
  entry.row.command = makePlacement(entry.row);
  vi.mocked(runCanvasCommand).mockResolvedValue(receipt("original", 7));
  const apply = vi.fn().mockRejectedValueOnce(new CanvasApiError("本地布局有冲突", 409)).mockResolvedValue(undefined);
  const target = { kind: "all" as const, flush: vi.fn(), placement: vi.fn(), apply };
  await expect(importCanvasUpload("project", entry, target)).rejects.toThrow("本地布局有冲突");
  expect(entry.row.command).toEqual(makePlacement(entry.row));
  expect(entry.row.nodeId).toBeUndefined();
  await expect(importCanvasUpload("project", entry, target)).resolves.toBe("original");
  expect(entry.row.nodeId).toBe("original");
  expect(target.flush).not.toHaveBeenCalled();
  expect(target.placement).not.toHaveBeenCalled();
  expect(prepareCanvasUpload).not.toHaveBeenCalled();
});
