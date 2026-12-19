import {
  assistantShapeStamp,
  type AssistantCanvasEnvelope,
} from "@fashion/shared";
import type { Editor } from "tldraw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowMessageView } from "../agent/agent-api";
import { claimCanvasAction, finishCanvasAction } from "./assistant-canvas-api";
import { AssistantCanvasExecutor } from "./assistant-canvas-executor";

vi.mock("tldraw", () => ({ createShapeId: vi.fn() }));
vi.mock("./assistant-canvas-api", () => ({
  claimCanvasAction: vi.fn(),
  finishCanvasAction: vi.fn(),
}));

function setup(inert = false) {
  const container = { inert };
  const shapes = [0, 40].map((y, index) => ({
    id: `shape:${index}`,
    type: "image",
    parentId: "page:page",
    x: index * 120,
    y,
    props: {},
    meta: {},
  }));
  const alignShapes = vi.fn(() => {
    for (const shape of shapes) shape.y = 0;
  });
  const editor = {
    getContainer: () => container,
    getIsReadonly: () => false,
    inputs: { getIsPointing: () => false },
    complete: vi.fn(),
    setCurrentTool: vi.fn(),
    getShape: (id: string) => shapes.find((shape) => shape.id === id),
    getCurrentPageShapes: () => shapes,
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    isShapeHidden: () => false,
    isShapeOrAncestorLocked: () => false,
    markHistoryStoppingPoint: vi.fn(),
    run: (operation: () => void) => operation(),
    alignShapes,
  } as unknown as Editor;
  const flush = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const executor = new AssistantCanvasExecutor({
    editor,
    projectId: "project",
    accountId: "account",
    revision: () => 1,
    flush,
    applyResult: vi.fn(),
    openPanel: vi.fn(),
    checkConnection: vi.fn(),
    acceptCreation: vi.fn(),
  });
  const envelope: AssistantCanvasEnvelope = {
    id: crypto.randomUUID(),
    clientId: executor.clientId,
    conversationId: "conversation",
    projectId: "project",
    messageId: "reply",
    intentEpoch: 1,
    state: "pending",
    action: {
      type: "align_objects",
      shapeIds: shapes.map((shape) => shape.id),
      alignment: "top",
    },
    observation: {
      clientId: executor.clientId,
      sequence: 1,
      revision: 1,
      selectedIds: [],
      omitted: 0,
      viewport: { x: 0, y: 0, w: 800, h: 600 },
      objects: shapes.map((shape) => ({
        id: shape.id,
        title: shape.id,
        type: shape.type,
        nodeId: null,
        creationId: null,
        parentId: shape.parentId,
        locked: false,
        hidden: false,
        stamp: assistantShapeStamp(shape),
        bounds: { x: shape.x, y: shape.y, w: 100, h: 100 },
      })),
    },
  };
  const reply = (
    state: AssistantCanvasEnvelope["state"],
  ): WorkflowMessageView => ({
    id: envelope.messageId,
    role: "assistant",
    status: "completed",
    content: "",
    context: { canvasAction: { ...envelope, state } },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    clientRequestId: null,
    generationTaskId: null,
    error: null,
    replyToId: null,
  });
  vi.mocked(claimCanvasAction).mockResolvedValue(reply("applying"));
  const success = reply("succeeded");
  vi.mocked(finishCanvasAction).mockResolvedValue(success);
  return { container, executor, envelope, alignShapes, flush, shapes, success };
}

describe("助手画布操作的交互锁与回执", () => {
  beforeEach(() => vi.clearAllMocks());

  it("保存和核对证明时锁住画布，等待回执时可重开助手且不会重复执行", async () => {
    const {
      executor,
      envelope,
      flush,
      container,
      alignShapes,
      shapes,
      success,
    } = setup();
    const save = Promise.withResolvers<undefined>();
    const receipt = Promise.withResolvers<WorkflowMessageView>();
    flush.mockResolvedValueOnce(undefined).mockReturnValueOnce(save.promise);
    vi.mocked(finishCanvasAction).mockReturnValueOnce(receipt.promise);
    const pending = executor.execute(envelope);
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(2));
    expect(container.inert).toBe(true);
    expect(finishCanvasAction).not.toHaveBeenCalled();
    // Persisted geometry may be normalized during the final save.
    for (const shape of shapes) shape.x += 1;
    save.resolve(undefined);
    await vi.waitFor(() => expect(finishCanvasAction).toHaveBeenCalledOnce());
    expect(container.inert).toBe(false);
    expect(finishCanvasAction).toHaveBeenCalledWith(envelope, "succeeded", {
      shapes: shapes.map((shape) => ({
        id: shape.id,
        stamp: assistantShapeStamp(shape),
      })),
      removedShapeIds: [],
    });
    expect(executor.execute(envelope)).toBe(pending);
    receipt.resolve(success);
    await expect(pending).resolves.toBe(success);
    expect(alignShapes).toHaveBeenCalledOnce();
    expect(claimCanvasAction).toHaveBeenCalledOnce();
    expect(finishCanvasAction).toHaveBeenCalledOnce();
  });

  it("回执丢失时保留未确认结果，核对时仅重试回执", async () => {
    const { executor, envelope, container, alignShapes, success } = setup();
    vi.mocked(finishCanvasAction).mockRejectedValueOnce(new Error("回执超时"));
    await expect(executor.execute(envelope)).rejects.toThrow("回执超时");
    expect(container.inert).toBe(false);
    await expect(executor.execute(envelope)).resolves.toBe(success);
    expect(claimCanvasAction).toHaveBeenCalledOnce();
    expect(alignShapes).toHaveBeenCalledOnce();
    expect(finishCanvasAction).toHaveBeenCalledTimes(2);
  });

  it("等待回执时对象被再次编辑，禁止重放旧操作或用旧证明补报成功", async () => {
    const { executor, envelope, shapes, alignShapes } = setup();
    const receipt = Promise.withResolvers<WorkflowMessageView>();
    vi.mocked(finishCanvasAction).mockReturnValueOnce(receipt.promise);
    const pending = executor.execute(envelope);
    await vi.waitFor(() => expect(finishCanvasAction).toHaveBeenCalledOnce());
    for (const shape of shapes) shape.y += 20;
    receipt.reject(new Error("回执超时"));
    await expect(pending).rejects.toThrow("回执超时");
    await expect(executor.execute(envelope)).rejects.toThrow("对象已有新修改");
    expect(alignShapes).toHaveBeenCalledOnce();
    expect(finishCanvasAction).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "保存失败时恢复原始 inert=%s，保存成功前不发送成功回执",
    async (initial) => {
      const { executor, envelope, container, alignShapes, flush, success } =
        setup(initial);
      flush
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("保存失败"));
      await expect(executor.execute(envelope)).rejects.toThrow("保存失败");
      expect(container.inert).toBe(initial);
      expect(finishCanvasAction).not.toHaveBeenCalled();
      await expect(executor.execute(envelope)).resolves.toBe(success);
      expect(container.inert).toBe(initial);
      expect(flush).toHaveBeenCalledTimes(3);
      expect(alignShapes).toHaveBeenCalledOnce();
      expect(finishCanvasAction).toHaveBeenCalledOnce();
    },
  );
});
