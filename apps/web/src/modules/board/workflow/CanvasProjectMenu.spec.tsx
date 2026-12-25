// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanvasProjectMenu } from "./CanvasProjectMenu";

const update = vi.hoisted(() => vi.fn());
vi.mock("../../use-guarded-router", () => ({ useGuardedRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../projects/ProjectEntryProvider", () => ({ useProjectEntry: () => ({ creating: false }) }));
vi.mock("../../projects/use-projects", () => ({
  useUpdateProject: () => ({ isPending: false, mutateAsync: update }),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  update.mockReset();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function openRename() {
  const onRename = vi.fn();
  render(<CanvasProjectMenu projectId="p1" projectName="秋冬系列" canEdit onRename={onRename} />);
  const menu = screen.getByRole("button", { name: "项目菜单" });
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("button", { name: "重命名项目" }));
  const input = screen.getByRole("textbox", { name: "项目名称" }) as HTMLInputElement;
  const save = screen.getByRole("button", { name: "保存名称" });
  return { input, menu, onRename, save };
}

it("预选当前项目名称，未实际改变名称时不发出更新", () => {
  const { input, menu, save } = openRename();
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);
  fireEvent.change(input, { target: { value: " 秋冬系列 " } });
  fireEvent.click(save);
  expect(update).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(menu);
});

it("输入候选期间保持草稿，错误关联字段并在修正后清除", async () => {
  const { input, onRename, save } = openRename();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "chun" } });
  fireEvent.click(save);
  expect(update).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  fireEvent.change(input, { target: { value: "春" } });
  fireEvent.click(save);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  expect(document.activeElement).toBe(input);
  update.mockResolvedValue({ name: "春夏系列" });
  fireEvent.change(input, { target: { value: " 春夏系列 " } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(save);
  expect(update).toHaveBeenCalledExactlyOnceWith({ id: "p1", input: { name: "春夏系列" } });
  await waitFor(() => expect(onRename).toHaveBeenCalledExactlyOnceWith("春夏系列"));
});

it("服务端拒绝名称后保留输入，继续修改时清除旧提示", async () => {
  const { input, save } = openRename();
  update.mockRejectedValue(new Error("名称暂时无法保存"));
  fireEvent.change(input, { target: { value: "冬季外套" } });
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("名称暂时无法保存");
  expect(input.value).toBe("冬季外套");
  fireEvent.change(input, { target: { value: "冬季外套新款" } });
  expect(screen.queryByRole("alert")).toBeNull();
});
