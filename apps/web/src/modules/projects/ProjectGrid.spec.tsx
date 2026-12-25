// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectCard } from "./ProjectCard";
import { ProjectGrid } from "./ProjectGrid";
import { EmptyState } from "./EmptyState";

vi.mock("./ProjectCard", async (load) => {
  const actual = await load<typeof import("./ProjectCard")>();
  return { ProjectCard: vi.fn(actual.ProjectCard) };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const projects = Array.from({ length: 6 }, (_, index) => ({
  id: `look-${index}`, name: `秋冬外套${index}`, archived: false, assetCount: 3,
  coverAssetId: null, coverUrl: null, createdAt: "2026-10-30", updatedAt: "2026-11-15",
}));

it("搜索等待期间复用所有卡片，操作仍调用最新回调，复制只更新相关卡片", () => {
  const props = {
    projects, resultKey: "active", duplicatingProjectIds: new Set<string>(),
    onArchive: vi.fn(), onDelete: vi.fn(), onDuplicate: vi.fn(), onRename: vi.fn(), onRestore: vi.fn(),
  };
  const view = render(<ProjectGrid {...props} />);
  expect(ProjectCard).toHaveBeenCalledTimes(projects.length);
  const duplicate = vi.fn();
  view.rerender(<ProjectGrid {...props} busy onDuplicate={duplicate} />);
  expect(ProjectCard).toHaveBeenCalledTimes(projects.length);
  fireEvent.click(screen.getByLabelText("秋冬外套2 项目操作"));
  fireEvent.click(screen.getByRole("button", { name: "创建副本" }));
  expect(duplicate).toHaveBeenCalledExactlyOnceWith(projects[2]);
  expect(props.onDuplicate).not.toHaveBeenCalled();
  const rendered = vi.mocked(ProjectCard).mock.calls.length;
  view.rerender(<ProjectGrid {...props} duplicatingProjectIds={new Set(["look-2"])} />);
  expect(ProjectCard).toHaveBeenCalledTimes(rendered + 1);
  expect(screen.getByRole("status").textContent).toContain("正在创建副本");
});

it.each([false, true])("无搜索结果可以换范围并保留关键词，归档范围为 %s", (archived) => {
  const onClearSearch = vi.fn();
  const onSwitchStatus = vi.fn();
  render(<EmptyState archived={archived} searching onClearSearch={onClearSearch}
    onSwitchStatus={onSwitchStatus} onCreate={vi.fn()} />);
  const name = archived ? "在进行中项目里查找" : "在归档项目里查找";
  fireEvent.click(screen.getByRole("button", { name }));
  expect(onSwitchStatus).toHaveBeenCalledOnce();
  expect(onClearSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  expect(onClearSearch).toHaveBeenCalledOnce();
});
