// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioApiError } from "../studio/studio-api";
import { fetchRunwayDirectory } from "./runway-api";
import { RunwayShowDirectory } from "./RunwayShowDirectory";

vi.mock("./runway-api", () => ({ fetchRunwayDirectory: vi.fn() }));
const fetchPage = vi.mocked(fetchRunwayDirectory);
const row = (id: string, title = id, archived = false) => ({ id, title, archived, updatedAt: "2026-11-24T01:00:00Z" });
const button = (name: string) => screen.getByRole("button", { name });
function mount(onSelect = vi.fn<(id: string, signal: AbortSignal) => Promise<boolean>>().mockResolvedValue(true)) {
  const close = vi.fn();
  const client = new QueryClient();
  const view = render(<QueryClientProvider client={client}>
    <RunwayShowDirectory projectId="project" selectedId="first" onSelect={onSelect} onClose={close} />
  </QueryClientProvider>);
  return { ...view, close, onSelect };
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  fetchPage.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("首屏失败显示重试，读取成功后才显示对应筛选的空态", async () => {
  fetchPage.mockRejectedValueOnce(new Error("network")).mockResolvedValue({ items: [], nextCursor: null });
  mount();
  await screen.findByRole("button", { name: "重新读取目录" });
  expect(screen.queryByText("项目中还没有服装秀")).toBeNull();
  fireEvent.click(button("重新读取目录"));
  await screen.findByText("项目中还没有服装秀");
  fireEvent.click(button("已归档"));
  await screen.findByText("没有已归档的服装秀");
  expect(fetchPage.mock.lastCall?.[1]).toMatchObject({ archived: "archived" });
});

it("追加失败保留已有行，按原游标重试并去重；切换失败仍可原位重新打开", async () => {
  fetchPage.mockResolvedValueOnce({ items: [row("first", "春季样衣")], nextCursor: "page-two" })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ items: [row("first", "春季样衣"), row("next", "秋季秀场", true)], nextCursor: null });
  const action = vi.fn<(id: string, signal: AbortSignal) => Promise<boolean>>().mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(true);
  const view = mount(action);
  expect((await screen.findByRole("button", { name: "春季样衣" })).getAttribute("aria-current")).toBe("true");
  fireEvent.click(button("加载更多服装秀"));
  await screen.findByRole("button", { name: "重试加载更多" });
  expect(button("春季样衣")).toBeTruthy();
  const retry = button("重试加载更多");
  retry.focus(); fireEvent.click(retry, { detail: 0 });
  const next = await screen.findByRole("button", { name: "秋季秀场" });
  expect(screen.getAllByRole("button", { name: "春季样衣" })).toHaveLength(1);
  expect(fetchPage.mock.calls.slice(1).map(call => call[1].cursor)).toEqual(["page-two", "page-two"]);
  fireEvent.click(next);
  await screen.findByRole("button", { name: "重试打开" });
  expect(view.close).not.toHaveBeenCalled();
  fireEvent.click(button("重试打开"));
  await waitFor(() => expect(view.close).toHaveBeenCalledOnce());
  expect(action.mock.calls.map(call => call[0])).toEqual(["next", "next"]);
});

it("输入法组合中不发送拼音搜索，提交中文后可从搜索框用方向键定位作品", async () => {
  fetchPage.mockImplementation(async (_projectId, options) => ({
    items: [row("first", options.q ? "针织系列" : "通勤风衣")], nextCursor: null,
  }));
  mount();
  await screen.findByRole("button", { name: "通勤风衣" });
  const search = screen.getByRole("searchbox", { name: "搜索服装秀名称" });
  fireEvent.compositionStart(search); fireEvent.change(search, { target: { value: "zhenzhi" } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 330)); });
  expect(fetchPage).toHaveBeenCalledOnce();
  fireEvent.change(search, { target: { value: "针织" } }); fireEvent.compositionEnd(search);
  const result = await screen.findByRole("button", { name: "针织系列" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(result);
  fireEvent.keyDown(result, { key: "ArrowUp" });
  expect(document.activeElement).toBe(search);
  expect(fetchPage.mock.calls.map(call => call[1].q)).toEqual(["", "针织"]);
});

it("失效游标从首页重新读取，避免循环使用已拒绝的游标", async () => {
  fetchPage.mockResolvedValueOnce({ items: [row("old")], nextCursor: "stale" })
    .mockRejectedValueOnce(new StudioApiError("分页信息已失效", 400))
    .mockResolvedValueOnce({ items: [row("fresh")], nextCursor: null });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多服装秀" }));
  fireEvent.click(await screen.findByRole("button", { name: "重新读取目录" }));
  await screen.findByRole("button", { name: "fresh" });
  expect(fetchPage.mock.lastCall?.[1].cursor).toBeUndefined();
});

it("项目权限被收回时隐藏缓存目录并从首页重新核对", async () => {
  fetchPage.mockResolvedValueOnce({ items: [row("first", "受限作品")], nextCursor: "next" })
    .mockRejectedValueOnce(new StudioApiError("无权访问该项目", 403))
    .mockResolvedValueOnce({ items: [], nextCursor: null });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多服装秀" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "受限作品" })).toBeNull();
  fireEvent.click(button("重新读取目录"));
  await screen.findByText("项目中还没有服装秀");
  expect(fetchPage.mock.lastCall?.[1].cursor).toBeUndefined();
});

it("取消上层保存确认时停在目录；另一次打开较慢时可以关闭并中断读取", async () => {
  fetchPage.mockResolvedValue({ items: [row("first", "春季样衣")], nextCursor: null });
  let finish!: (success: boolean) => void;
  const action = vi.fn<(id: string, signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(false)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = mount(action);
  fireEvent.click(await screen.findByRole("button", { name: "春季样衣" }));
  await waitFor(() => expect(button("春季样衣").getAttribute("aria-disabled")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(view.close).not.toHaveBeenCalled();
  fireEvent.click(button("春季样衣"));
  const signal = action.mock.lastCall?.[1];
  fireEvent.click(button("关闭"));
  expect(signal?.aborted).toBe(true);
  await waitFor(() => expect(view.close).toHaveBeenCalledOnce());
  await act(async () => finish(true));
  expect(view.close).toHaveBeenCalledOnce();
});

it("同归档筛选的新查询未返回时保留旧列表并禁止误选", async () => {
  let resolveSearch!: (page: { items: ReturnType<typeof row>[]; nextCursor: null }) => void;
  fetchPage.mockResolvedValueOnce({ items: [row("first", "旧结果")], nextCursor: null })
    .mockImplementationOnce(() => new Promise(resolve => { resolveSearch = resolve; }));
  const view = mount();
  await screen.findByRole("button", { name: "旧结果" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "新名称" } });
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  expect(button("旧结果").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button("旧结果"));
  expect(view.onSelect).not.toHaveBeenCalled();
  await act(async () => resolveSearch({ items: [row("next", "新名称")], nextCursor: null }));
  await screen.findByRole("button", { name: "新名称" });
  expect(screen.queryByRole("button", { name: "旧结果" })).toBeNull();
});
