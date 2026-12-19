// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CANVAS_CREATION_RUN_NOT_ACCEPTED, emptyCanvasCreationDraft, type CanvasCreation } from "@fashion/shared";
import { CanvasApiError } from "./canvas-api";
import { DraftScopeProvider } from "../../../components/drafts/use-persistent-draft";
import { createCreation, fetchCreations, runCreation, updateCreation } from "./creation-api";
import { useCanvasCreations } from "./use-canvas-creations";

vi.mock("./creation-api", () => ({ createCreation: vi.fn(), fetchCreations: vi.fn(), runCreation: vi.fn(), updateCreation: vi.fn() }));
const initial: CanvasCreation = { id: "target", projectId: "project", module: "image", title: "图片创作", revision: 0, draft: { ...emptyCanvasCreationDraft(), prompt: "原始要求" }, position: { x: 0, y: 0 }, currentResult: null, currentResultNodeId: null, runs: [], resource: null, removed: false, createdAt: "2026-11-14T00:00:00Z", updatedAt: "2026-11-14T00:00:00Z" };
const wrapper = ({ children }: { children: ReactNode }) => <DraftScopeProvider scope={{ accountId: "alice", projectId: "project", editor: "canvas" }}>{children}</DraftScopeProvider>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear();
  vi.mocked(fetchCreations).mockResolvedValue({ items: [initial], canEdit: true });
});
afterEach(cleanup);

describe("创作命令回执与作用域", () => {
  it("提交尚未返回时切回同一目标仍复用正在执行的请求", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const reply = deferred<CanvasCreation>();
    vi.mocked(runCreation).mockReturnValueOnce(reply.promise).mockResolvedValue(initial);
    let first!: Promise<CanvasCreation>, repeated!: Promise<CanvasCreation>;
    act(() => { first = hook.result.current.run("target"); });
    await waitFor(() => expect(runCreation).toHaveBeenCalledTimes(1));
    expect(vi.mocked(runCreation).mock.calls[0]?.[2]).not.toHaveProperty("conversationId");
    expect(hook.result.current.isSubmitting("target")).toBe(true);
    act(() => { repeated = hook.result.current.run("target"); });
    expect(repeated).toBe(first);
    await act(async () => { reply.resolve(initial); await Promise.all([first, repeated]); });
    expect(runCreation).toHaveBeenCalledTimes(1);
    expect(hook.result.current.isSubmitting("target")).toBe(false);
    await act(async () => { await hook.result.current.run("target"); });
    expect(runCreation).toHaveBeenCalledTimes(2);
    expect(vi.mocked(runCreation).mock.calls[1]?.[2].mutationId).not.toBe(vi.mocked(runCreation).mock.calls[0]?.[2].mutationId);
  });

  it("未知生成回执复用原编号，不把重试变成新任务", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    vi.mocked(runCreation).mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValue(initial);
    await act(async () => { await expect(hook.result.current.run("target")).rejects.toThrow("connection lost"); });
    expect(hook.result.current.hasPending("target")).toBe(true);
    await act(async () => { await hook.result.current.run("target"); });
    expect(vi.mocked(runCreation).mock.calls[0]?.[2]).toEqual(vi.mocked(runCreation).mock.calls[1]?.[2]);
    expect(hook.result.current.hasPending("target")).toBe(false);
  });

  it("生成在受理前遇到版本冲突，刷新目标并允许用新版本重新提交", async () => {
    const first = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    const newer = { ...initial, revision: 2 };
    vi.mocked(fetchCreations).mockResolvedValue({ items: [newer], canEdit: true });
    vi.mocked(runCreation).mockRejectedValueOnce(new CanvasApiError("版本已变化", 409, CANVAS_CREATION_RUN_NOT_ACCEPTED)).mockResolvedValue(newer);
    await act(async () => { await expect(first.result.current.run("target")).rejects.toThrow("版本已变化"); });
    expect(first.result.current.hasPending("target")).toBe(false);
    expect(first.result.current.get("target")?.revision).toBe(2);
    first.unmount();
    const reopened = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(reopened.result.current.loaded).toBe(true));
    expect(reopened.result.current.hasPending("target")).toBe(false);
    await act(async () => { await reopened.result.current.run("target"); });
    const [oldRequest, retry] = vi.mocked(runCreation).mock.calls.map(call => call[2]);
    expect(retry?.expectedRevision).toBe(2);
    expect(retry?.mutationId).not.toBe(oldRequest?.mutationId);
  });

  it("未标记为受理前拒绝的 409 继续使用原任务编号", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    vi.mocked(runCreation).mockRejectedValueOnce(new CanvasApiError("执行待确认", 409)).mockResolvedValue(initial);
    await act(async () => { await expect(hook.result.current.run("target")).rejects.toThrow(); });
    expect(hook.result.current.hasPending("target")).toBe(true);
    await act(async () => { await hook.result.current.run("target"); });
    expect(vi.mocked(runCreation).mock.calls[1]?.[2]).toEqual(vi.mocked(runCreation).mock.calls[0]?.[2]);
  });

  it("保存未确认时先恢复原请求，后来的输入不会被替换提交", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const draft = { ...initial.draft, prompt: "第一次修改" };
    vi.mocked(updateCreation).mockRejectedValueOnce(new TypeError("lost")).mockResolvedValue({ ...initial, revision: 1, draft });
    await act(async () => { await expect(hook.result.current.update("target", { draft })).rejects.toThrow(); });
    await act(async () => { await expect(hook.result.current.update("target", { draft: { ...draft, prompt: "后来的要求" } })).rejects.toThrow("回执尚未确认"); });
    expect(updateCreation).toHaveBeenCalledTimes(1);
    await act(async () => { await hook.result.current.retrySave("target"); });
    expect(vi.mocked(updateCreation).mock.calls[0]?.[2]).toEqual(vi.mocked(updateCreation).mock.calls[1]?.[2]);
  });

  it("手写文本首次保存断线后重开，校验草稿改变字段顺序仍可确认原版本", async () => {
    const blank = { ...initial, module: "text" as const, draft: emptyCanvasCreationDraft() };
    vi.mocked(fetchCreations).mockResolvedValue({ items: [blank], canEdit: true });
    const first = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    const draft = { ...blank.draft, textMode: "manual" as const, textContent: "袖口收窄两厘米" };
    vi.mocked(updateCreation).mockRejectedValueOnce(new TypeError("lost")).mockResolvedValue({ ...blank, revision: 1, draft });
    await act(async () => {
      await expect(first.result.current.update("target", { draft, publishText: true })).rejects.toThrow("lost");
    });
    first.unmount();
    const reopened = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(reopened.result.current.loaded).toBe(true));
    expect(reopened.result.current.hasPendingSave("target")).toBe(true);
    await act(async () => { await reopened.result.current.retrySave("target"); });
    expect(vi.mocked(updateCreation).mock.calls[1]?.[2]).toEqual(vi.mocked(updateCreation).mock.calls[0]?.[2]);
    expect(reopened.result.current.hasPendingSave("target")).toBe(false);
    expect(reopened.result.current.get("target")?.draft.textContent).toBe(draft.textContent);
  });

  it("连续确认同一保存时不产生新的保存编号", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    vi.mocked(updateCreation).mockRejectedValueOnce(new TypeError("lost")).mockResolvedValue({ ...initial, revision: 1 });
    await act(async () => {
      await expect(hook.result.current.update("target", { draft: initial.draft })).rejects.toThrow("lost");
    });
    await act(async () => {
      await Promise.all([hook.result.current.retrySave("target"), hook.result.current.retrySave("target")]);
    });
    expect(updateCreation).toHaveBeenCalledTimes(2);
    expect(vi.mocked(updateCreation).mock.calls[1]?.[2]).toEqual(vi.mocked(updateCreation).mock.calls[0]?.[2]);
  });

  it("确认期间再次断线仍保留原请求，明确拒绝后允许改正再保存", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    vi.mocked(updateCreation)
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new CanvasApiError("名称不可用", 400))
      .mockResolvedValue({ ...initial, revision: 1, title: "新的名称" });
    await act(async () => {
      await expect(hook.result.current.update("target", { title: "待修改" })).rejects.toThrow("lost");
      await expect(hook.result.current.retrySave("target")).rejects.toThrow("offline");
    });
    expect(hook.result.current.hasPendingSave("target")).toBe(true);
    await act(async () => { await expect(hook.result.current.retrySave("target")).rejects.toThrow("名称不可用"); });
    expect(hook.result.current.hasPendingSave("target")).toBe(false);
    await act(async () => { await hook.result.current.update("target", { title: "新的名称" }); });
    const [original, retry, rejected, fresh] = vi.mocked(updateCreation).mock.calls.map(call => call[2]);
    expect(retry).toEqual(original);
    expect(rejected).toEqual(original);
    expect(fresh?.mutationId).not.toBe(original?.mutationId);
    expect(fresh?.title).toBe("新的名称");
  });

  it("已离开工作区的保存回执不会清掉重开后待确认的生成编号", async () => {
    const first = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    const reply = deferred<CanvasCreation>();
    vi.mocked(updateCreation).mockReturnValueOnce(reply.promise);
    const save = first.result.current.update("target", { draft: initial.draft });
    await waitFor(() => expect(updateCreation).toHaveBeenCalledTimes(1));
    first.unmount();
    const second = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(second.result.current.loaded).toBe(true));
    vi.mocked(runCreation).mockRejectedValueOnce(new TypeError("lost")).mockResolvedValue(initial);
    await act(async () => { await expect(second.result.current.run("target")).rejects.toThrow("lost"); });
    reply.resolve({ ...initial, revision: 1 });
    await expect(save).rejects.toMatchObject({ name: "AbortError" });
    second.unmount();
    const reopened = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(reopened.result.current.loaded).toBe(true));
    expect(reopened.result.current.hasPending("target")).toBe(true);
    await act(async () => { await reopened.result.current.run("target"); });
    expect(vi.mocked(runCreation).mock.calls[1]?.[2]).toEqual(vi.mocked(runCreation).mock.calls[0]?.[2]);
  });

  it("迟到的读取不能覆盖已经确认的新要求", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const read = deferred<{ items: CanvasCreation[]; canEdit: boolean }>();
    vi.mocked(fetchCreations).mockReturnValueOnce(read.promise);
    const pending = hook.result.current.refresh();
    const draft = { ...initial.draft, prompt: "新的要求" };
    vi.mocked(updateCreation).mockResolvedValue({ ...initial, revision: 1, draft });
    await act(async () => { await hook.result.current.update("target", { draft }); });
    await act(async () => { read.resolve({ items: [initial], canEdit: true }); await pending; });
    expect(hook.result.current.items[0]?.draft.prompt).toBe("新的要求");
  });

  it("迟到的轮询不会回退另一次读取已更新的创作记录和权限", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const older = deferred<{ items: CanvasCreation[]; canEdit: boolean }>();
    const updated = { ...initial, revision: 2, draft: { ...initial.draft, prompt: "最新要求" } };
    vi.mocked(fetchCreations).mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ items: [updated], canEdit: false });
    const oldRead = hook.result.current.refresh();
    await act(async () => { await hook.result.current.refresh(); });
    await act(async () => { older.resolve({ items: [initial], canEdit: true }); await oldRead; });
    expect(hook.result.current.get("target")).toEqual(updated);
    expect(hook.result.current.canEdit).toBe(false);
  });

  it("最新读取成功后忽略旧请求才返回的网络错误", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const older = deferred<{ items: CanvasCreation[]; canEdit: boolean }>();
    vi.mocked(fetchCreations).mockReturnValueOnce(older.promise);
    const oldRead = hook.result.current.refresh();
    await act(async () => { await hook.result.current.refresh(); });
    await act(async () => {
      older.reject(new Error("旧请求网络异常"));
      await expect(oldRead).resolves.toBeUndefined();
    });
    expect(hook.result.current.error).toBeNull();
  });

  it("新建时引用已失效，移除引用再添加节点会提交修正后的内容", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const next = { id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "图片节点 1", module: "image" as const, draft: emptyCanvasCreationDraft() };
    const stale = { ...next, id: crypto.randomUUID(), mutationId: crypto.randomUUID(), draft: { ...next.draft, inputs: [{ id: "ref", nodeId: "removed" }] } };
    const place = vi.fn(async () => {});
    vi.mocked(createCreation).mockRejectedValueOnce(new CanvasApiError("引用已失效", 400)).mockResolvedValue({ ...initial, ...next });
    await act(async () => {
      await expect(hook.result.current.createAndPlace("add-image", () => stale, place)).rejects.toThrow("引用已失效");
      await hook.result.current.createAndPlace("add-image", () => next, place);
    });
    expect(vi.mocked(createCreation).mock.calls[1]?.[1]).toEqual(next);
    expect(place).toHaveBeenCalledTimes(1);
  });

  it("短时间内连续添加同一节点，只申请一次创建编号", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const build = vi.fn(() => ({ id: crypto.randomUUID(), mutationId: crypto.randomUUID(), module: "image" as const, title: "图片节点 1", draft: initial.draft }));
    const place = vi.fn(async () => {});
    vi.mocked(createCreation).mockImplementation(async (_, input) => ({ ...initial, ...input, position: input.position ?? null }));
    await act(async () => {
      await Promise.all([hook.result.current.createAndPlace("add-image", build, place), hook.result.current.createAndPlace("add-image", build, place)]);
    });
    expect(build).toHaveBeenCalledTimes(1);
    expect(createCreation).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledTimes(1);
  });

  it("创建回执不明确时复用原请求，确认后布局保存失败只重试放置", async () => {
    const hook = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    const packet = { id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "图片节点 1", module: "image" as const, draft: initial.draft };
    const next = { ...packet, id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "图片节点 2" };
    const place = vi.fn(async () => {}).mockRejectedValueOnce(new CanvasApiError("布局冲突", 409));
    vi.mocked(createCreation).mockRejectedValueOnce(new TypeError("lost"))
      .mockResolvedValueOnce({ ...initial, ...packet }).mockResolvedValue({ ...initial, ...next });
    await act(async () => {
      await expect(hook.result.current.createAndPlace("add-image", () => packet, place)).rejects.toThrow("lost");
      await expect(hook.result.current.createAndPlace("add-image", () => next, place)).rejects.toThrow("布局冲突");
      await hook.result.current.createAndPlace("add-image", () => next, place);
      await hook.result.current.createAndPlace("add-image", () => next, place);
    });
    expect(vi.mocked(createCreation).mock.calls.map(call => call[1])).toEqual([packet, packet, next]);
    expect(place).toHaveBeenCalledTimes(3);
  });

  it("重开后已读到新建结果，即使草稿键顺序变化也只恢复放置并清理待确认记录", async () => {
    const first = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    const packet = { id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "文本节点 1", module: "text" as const,
      draft: { ...emptyCanvasCreationDraft(), textMode: "ai" as const } };
    const next = { ...packet, id: crypto.randomUUID(), mutationId: crypto.randomUUID(), draft: { textMode: "ai" as const, ...emptyCanvasCreationDraft() } };
    const place = vi.fn(async () => {});
    vi.mocked(createCreation).mockRejectedValueOnce(new TypeError("lost")).mockResolvedValue({ ...initial, ...next });
    await act(async () => {
      await expect(first.result.current.createAndPlace("add-text", () => packet, place)).rejects.toThrow("lost");
    });
    first.unmount();
    const created = { ...initial, ...packet };
    vi.mocked(fetchCreations).mockResolvedValue({ items: [created], canEdit: true });
    const reopened = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(reopened.result.current.loaded).toBe(true));
    await act(async () => { await reopened.result.current.createAndPlace("add-text", () => next, place); });
    expect(place).toHaveBeenCalledWith(created);
    expect(createCreation).toHaveBeenCalledTimes(1);
    await act(async () => { await reopened.result.current.createAndPlace("add-text", () => next, place); });
    expect(vi.mocked(createCreation).mock.calls[1]?.[1]).toEqual(next);
  });

  it("离开工作区后停止后续动作，未知创建在重开后仍复用目标身份", async () => {
    const first = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    const packet = { id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "新图", module: "image" as const, draft: initial.draft, position: { x: 10, y: 10 } };
    vi.mocked(createCreation).mockRejectedValueOnce(new TypeError("lost"));
    await act(async () => { await expect(first.result.current.create(packet)).rejects.toThrow(); }); first.unmount();
    const second = renderHook(() => useCanvasCreations("project", true), { wrapper });
    await waitFor(() => expect(second.result.current.loaded).toBe(true));
    const returned = { ...initial, ...packet };
    vi.mocked(createCreation).mockResolvedValue(returned);
    await act(async () => { await second.result.current.create({ ...packet, id: crypto.randomUUID(), mutationId: crypto.randomUUID(), position: { x: 500, y: 100 } }); });
    expect(vi.mocked(createCreation).mock.calls[1]?.[1]).toEqual(packet);
    const reply = deferred<CanvasCreation>(); vi.mocked(updateCreation).mockReturnValue(reply.promise);
    const updating = second.result.current.update("target", { draft: initial.draft });
    await waitFor(() => expect(updateCreation).toHaveBeenCalled()); second.unmount();
    reply.resolve({ ...initial, revision: 1 }); await expect(updating).rejects.toMatchObject({ name: "AbortError" });
  });
});
