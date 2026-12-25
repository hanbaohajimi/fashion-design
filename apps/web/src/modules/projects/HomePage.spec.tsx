// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceHome } from "./HomePage";
import type { useProjectEntry } from "./ProjectEntryProvider";

let loading = true;
let pending: ReturnType<typeof useProjectEntry>["pending"] = null;
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ loading, session: loading ? null : { user: { id: "owner" } } }),
}));
vi.mock("./use-projects", () => ({ useProjects: () => ({ isPending: true }) }));
vi.mock("./ProjectEntryProvider", () => ({
  useProjectEntry: () => ({ creating: pending !== null, pending }),
}));
vi.mock("../../components/AppHeader", () => ({ AppHeader: () => null }));
vi.mock("../../components/WorkspacePageHeader", () => ({ WorkspacePageHeader: () => null }));

afterEach(() => {
  cleanup();
  loading = true;
  pending = null;
  vi.unstubAllGlobals();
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
