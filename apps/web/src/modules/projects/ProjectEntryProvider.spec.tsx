// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectEntryProvider, useProjectEntry } from "./ProjectEntryProvider";

const { push } = vi.hoisted(() => ({ push: vi.fn<(href: string) => Promise<boolean>>().mockResolvedValue(true) }));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ session: { user: { id: "designer" } } }),
}));
vi.mock("../navigation", () => ({ navigateAfterSave: async () => true }));
vi.mock("../use-guarded-router", () => ({ useGuardedRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function entry() {
  const client = new QueryClient();
  return renderHook(useProjectEntry, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <ProjectEntryProvider>{children}</ProjectEntryProvider>
      </QueryClientProvider>
    ),
  });
}

it("并发点击不会替换正在创建的入口，失败重试仍指向原快捷功能", async () => {
  const response = Promise.withResolvers<Response>();
  const retry = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValueOnce(response.promise).mockReturnValueOnce(retry.promise);
  vi.stubGlobal("fetch", fetch);
  const { result } = entry();
  let pending!: Promise<void>;
  await act(async () => {
    pending = result.current.start("runway");
    await result.current.start("fitting-room");
  });
  expect(result.current.pending).toEqual({ shortcut: "runway" });
  expect(fetch).toHaveBeenCalledTimes(1);
  response.resolve(Response.json({ message: "服务暂不可用" }, { status: 503 }));
  await act(() => pending);
  expect(result.current.pending).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "重试创建" }));
  expect(result.current.pending).toEqual({ shortcut: "runway" });
  await act(async () => {
    retry.resolve(Response.json({ id: "retried", name: "未命名项目" }));
    await retry.promise;
  });
  expect(push).toHaveBeenCalledExactlyOnceWith("/retried?openTool=runway");
  expect(result.current.pending).toBeNull();
});

it("快捷创建回执中断时刷新后沿用原编号，确认旧项目已删除后重试换新编号", async () => {
  const keys: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
    if (keys.length === 1) return Response.json({ message: "服务暂不可用" }, { status: 503 });
    if (keys.length === 2) return Response.json({
      code: "IDEMPOTENCY_KEY_REUSED", message: "该请求编号已用于一个删除的项目",
    }, { status: 409 });
    return Response.json({ id: "new-project", name: "未命名项目" });
  });
  const first = entry();
  await act(() => first.result.current.start("runway"));
  expect(screen.getByRole("alert").textContent).toContain("服务暂不可用");
  expect(keys[0]).toBeTruthy();
  first.unmount();

  const reopened = entry();
  await act(() => reopened.result.current.start("runway"));
  expect(screen.getByRole("alert").textContent).toContain("删除的项目");
  expect(keys[1]).toBe(keys[0]);
  expect(push).not.toHaveBeenCalled();

  await act(() => reopened.result.current.start("runway"));
  expect(keys[2]).toBeTruthy();
  expect(keys[2]).not.toBe(keys[1]);
  expect(push).toHaveBeenCalledExactlyOnceWith("/new-project?openTool=runway");
  expect(sessionStorage.length).toBe(0);
});

it.each([200, 503])("快捷创建未完成时已切换到发现页，迟到的 %i 回执不打断阅读", async (status) => {
  const response = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<undefined>();
  vi.stubGlobal("fetch", () => {
    started.resolve(undefined);
    return response.promise;
  });
  const { result } = entry();
  await act(async () => {
    const pending = result.current.create();
    await started.promise;
    history.pushState(null, "", "/trends");
    response.resolve(Response.json(status === 200
      ? { id: "new-project", name: "未命名项目" }
      : { message: "服务暂不可用" }, { status }));
    await pending;
  });
  expect(push).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(result.current.creating).toBe(false);
});

it("快捷创建出现底层错误时只显示可重试的说明", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")));
  const { result } = entry();
  await act(() => result.current.start("fitting-room"));
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("项目创建失败，请重试。");
  expect(alert.textContent).not.toContain("Failed to fetch");
  expect(screen.getByRole("button", { name: "重试创建" })).toBeTruthy();
  expect(push).not.toHaveBeenCalled();
});
