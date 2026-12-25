// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectCard } from "./ProjectCard";
import type { Project } from "./project-types";

afterEach(cleanup);
const project: Project = {
  id: "rename-test",
  name: "原有设计项目",
  archived: false,
  assetCount: 0,
  coverAssetId: null,
  coverUrl: null,
  createdAt: "2026-10-25",
  updatedAt: "2026-10-25",
};
it("尚无设计图的项目使用真实画布对象数", () => {
  render(<ProjectCard project={{ ...project, canvasObjectCount: 3, creationCount: 1 }} index={0} duplicating={false}
    onRename={vi.fn()} onDelete={vi.fn()} onArchive={vi.fn()} onDuplicate={vi.fn()} onRestore={vi.fn()} />);
  expect(screen.getByText("3 个画布对象")).toBeTruthy();
  expect(screen.queryByText("空项目")).toBeNull();
  expect(screen.queryByRole("img")).toBeNull();
});
it("真实封面和加载失败提示均可按项目名识别", () => {
  render(<ProjectCard project={{ ...project, coverUrl: "/project-cover" }} index={0} duplicating={false}
    onRename={vi.fn()} onDelete={vi.fn()} onArchive={vi.fn()} onDuplicate={vi.fn()} onRestore={vi.fn()} />);
  const name = "原有设计项目 封面";
  const cover = screen.getByRole("img", { name });
  expect(cover.getAttribute("src")).toBe("/project-cover");
  fireEvent.error(cover);
  expect(screen.getByRole("img", { name }).textContent).toBe("图片暂时无法加载");
});
function setup(onRename = vi.fn(async () => {})) {
  render(
    <ProjectCard
      project={project}
      index={0}
      duplicating={false}
      onRename={onRename}
      onDelete={vi.fn()}
      onArchive={vi.fn()}
      onDuplicate={vi.fn()}
      onRestore={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByLabelText("原有设计项目 项目操作"));
  fireEvent.click(screen.getByRole("button", { name: "重命名" }));
  return screen.getByRole("textbox", { name: "项目名称" });
}
it("重复提交只发送一次，在途取消无效，完成后恢复菜单焦点", async () => {
  let resolve!: () => void;
  const rename = vi.fn(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  const input = setup(rename);
  fireEvent.change(input, { target: { value: "更新后的设计项目" } });
  fireEvent.submit(input.closest("form") as HTMLFormElement);
  fireEvent.submit(input.closest("form") as HTMLFormElement);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(rename).toHaveBeenCalledTimes(1);
  expect(input.isConnected).toBe(true);
  await act(async () => resolve());
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    "原有设计项目 项目操作",
  );
});
it("失败保留草稿和唯一错误，取消恢复原名称和焦点", async () => {
  const input = setup(
    vi.fn(async () => {
      throw new Error("网络连接失败，请重试");
    }),
  );
  fireEvent.change(input, { target: { value: "失败后保留的草稿" } });
  await act(async () =>
    fireEvent.submit(input.closest("form") as HTMLFormElement),
  );
  expect((input as HTMLInputElement).value).toBe("失败后保留的草稿");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(document.activeElement?.tagName).toBe("SUMMARY");
});
it("按服务端 UTF-16 长度拒绝超过 80 的 emoji 名称", () => {
  const rename = vi.fn(async () => {});
  const input = setup(rename);
  fireEvent.change(input, { target: { value: "衣" + "🧵".repeat(40) } });
  fireEvent.submit(input.closest("form") as HTMLFormElement);
  expect(rename).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("3–80");
});
it("确认删除期间不可打开其他操作，选择保留后恢复菜单焦点", () => {
  render(<ProjectCard project={project} index={0} duplicating={false}
    onRename={vi.fn()} onDelete={vi.fn()} onArchive={vi.fn()} onDuplicate={vi.fn()} onRestore={vi.fn()} />);
  const trigger = screen.getByLabelText("原有设计项目 项目操作");
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(trigger);
  expect(screen.queryByRole("button", { name: "重命名" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保留" }));
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  expect(screen.getByRole("button", { name: "重命名" })).toBeTruthy();
});

it("删除确认区按 Escape 保留项目并返回原操作入口", () => {
  const onDelete = vi.fn();
  render(<ProjectCard project={project} index={0} duplicating={false}
    onRename={vi.fn()} onDelete={onDelete} onArchive={vi.fn()} onDuplicate={vi.fn()} onRestore={vi.fn()} />);
  const trigger = screen.getByLabelText("原有设计项目 项目操作");
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.keyDown(screen.getByRole("button", { name: "确认删除" }), { key: "Escape" });
  expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
});

it("输入法组字期间按 Escape 不退出重命名", () => {
  const input = setup();
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(input.isConnected).toBe(true);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.isConnected).toBe(false);
});
