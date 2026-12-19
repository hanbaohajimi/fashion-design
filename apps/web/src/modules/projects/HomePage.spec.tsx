// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceHome } from "./HomePage";

let loading = true;
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ loading, session: loading ? null : { user: { id: "owner" } } }),
}));
vi.mock("./use-projects", () => ({ useProjects: () => ({ isPending: true }) }));
vi.mock("../../components/AppHeader", () => ({ AppHeader: () => null }));
vi.mock("../../components/WorkspacePageHeader", () => ({ WorkspacePageHeader: () => null }));

afterEach(() => {
  cleanup();
  loading = true;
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
