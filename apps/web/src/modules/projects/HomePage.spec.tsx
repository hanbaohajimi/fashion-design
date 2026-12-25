// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceHome } from "./HomePage";
import type { useProjectEntry } from "./ProjectEntryProvider";
import type { Project } from "./project-types";

let loading = true;
let pending: ReturnType<typeof useProjectEntry>["pending"] = null;
let projects: {
  isPending: boolean;
  isError?: boolean;
  refetch?: () => void;
  data?: { pages: { items: Project[] }[] };
} = { isPending: true };
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ loading, session: loading ? null : { user: { id: "owner" } } }),
}));
vi.mock("./use-projects", () => ({ useProjects: () => projects }));
vi.mock("./ProjectEntryProvider", () => ({
  useProjectEntry: () => ({ creating: pending !== null, pending }),
}));
vi.mock("../../components/AppHeader", () => ({ AppHeader: () => null }));
vi.mock("../../components/WorkspacePageHeader", () => ({ WorkspacePageHeader: () => null }));

afterEach(() => {
  cleanup();
  loading = true;
  pending = null;
  projects = { isPending: true };
  vi.unstubAllGlobals();
});

function recentProject(id: string): Project {
  return {
    id, name: `设计项目${id}`, archived: false, assetCount: 0, coverUrl: null,
    coverAssetId: null, updatedAt: "2026-10-19", createdAt: "2026-10-02",
  };
}

it("首页跨页跳过临时记录和重复项目，按服务端顺序保留六项", () => {
  loading = false;
  projects = {
    isPending: false,
    data: { pages: [
      { items: [{ ...recentProject("temp"), optimistic: true }, recentProject("a"), recentProject("b")] },
      { items: ["b", "c", "d", "e", "f", "g"].map(recentProject) },
    ] },
  };
  render(<WorkspaceHome />);
  const recent = within(screen.getByRole("region", { name: "最近项目" }));
  expect(recent.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "/projects", "/a", "/b", "/c", "/d", "/e", "/f",
  ]);
});

it("刷新失败时保留可打开的项目，在同一提示里重试，不显示空状态", () => {
  loading = false;
  const refetch = vi.fn();
  projects = {
    isPending: false,
    isError: true,
    refetch,
    data: { pages: [{ items: [recentProject("cached")] }] },
  };
  render(<WorkspaceHome />);
  expect(screen.getByRole("link", { name: /设计项目cached/ }).getAttribute("href")).toBe("/cached");
  expect(screen.queryByText("暂无最近项目")).toBeNull();
  const notice = screen.getByRole("alert");
  expect(notice.textContent).toContain("仍显示上次载入的项目");
  fireEvent.click(within(notice).getByRole("button", { name: "重新加载" }));
  expect(refetch).toHaveBeenCalledOnce();
});

it("确认登录后立即加载创作首页的横幅图，不必等最近项目读取完毕", () => {
  const view = render(<WorkspaceHome />);
  expect(view.container.querySelector('img[src^="/lookbook/"]')).toBeNull();
  loading = false;
  view.rerender(<WorkspaceHome />);
  const eager = view.container.querySelectorAll('img[loading="eager"]');
  expect(eager).toHaveLength(1);
  expect(eager[0]?.getAttribute("src")).toBe("/lookbook/look-01-sm.webp");
});

it("创建期间仅发起入口显示进度，结束后恢复原说明和可用状态", () => {
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  loading = false;
  pending = { shortcut: "fitting-room" };
  const view = render(<WorkspaceHome />);
  const canvas = screen.getByRole("button", { name: /新建项目创作/ });
  const fitting = screen.getByRole("button", { name: "试衣间" });
  const runway = screen.getByRole("button", { name: "服装秀" });
  expect([canvas, fitting, runway].every((button) => button.matches(":disabled"))).toBe(true);
  expect(screen.getByRole("button", { busy: true })).toBe(fitting);
  expect(screen.getByRole("button", { description: "正在创建项目…" })).toBe(fitting);
  expect(view.container.querySelectorAll("[data-status-mark]")).toHaveLength(1);

  pending = { destination: "canvas" };
  view.rerender(<WorkspaceHome />);
  expect(screen.getByRole("button", { busy: true })).toBe(canvas);
  expect(canvas.textContent).toContain("正在创建项目…");
  expect(screen.getByRole("button", { description: "搭配单品，预览试穿效果" })).toBe(fitting);

  pending = null;
  view.rerender(<WorkspaceHome />);
  expect(screen.queryByRole("button", { busy: true })).toBeNull();
  expect(view.container.querySelector("[data-status-mark]")).toBeNull();
  expect([canvas, fitting, runway].every((button) => button.matches(":enabled"))).toBe(true);
});
