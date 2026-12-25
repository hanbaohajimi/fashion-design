// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreateProjectDialog } from "./CreateProjectDialog";
import { MAX_AGENT_MESSAGE_LENGTH } from "../board/agent/agent-api";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("输入名称前可见长度限制，异常名称单独关联校验说明", () => {
  const create = vi.fn();
  render(<CreateProjectDialog open onClose={vi.fn()} onCreate={create} />);
  const name = screen.getByRole("textbox", { name: "项目名称", description: "3–80 个字符" });
  fireEvent.change(name, { target: { value: "秋冬" } });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  expect(create).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(name);
  expect(name.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  fireEvent.change(name, { target: { value: "🧵".repeat(40) } });
  expect(screen.getByRole("textbox", { name: "项目名称", description: "80 / 80" })).toBe(name);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("创建回执失败保留第一条消息和请求编号，不把网络异常标在项目名称上", async () => {
  const create = vi.fn().mockRejectedValueOnce(new Error("创建回执暂不可用")).mockResolvedValue(undefined);
  const close = vi.fn();
  render(<CreateProjectDialog open onClose={close} onCreate={create} />);
  const name = screen.getByRole("textbox", { name: "项目名称" });
  const prompt = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /第一条消息/ });
  const submit = screen.getByRole("button", { name: "创建项目" });
  const draft = "衣".repeat(MAX_AGENT_MESSAGE_LENGTH - 2);
  fireEvent.change(name, { target: { value: "秋冬通勤外套" } });
  fireEvent.change(prompt, { target: { value: draft } });
  expect(screen.getByText("还可输入 2 个字符。")).toBeTruthy();
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).toContain("创建回执暂不可用");
  expect(name.getAttribute("aria-invalid")).toBe("false");
  expect(prompt.value).toBe(draft);
  expect(close).not.toHaveBeenCalled();
  fireEvent.change(prompt, { target: { value: "保留风衣袖袢和双排扣" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(submit);
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(create).toHaveBeenLastCalledWith("秋冬通勤外套", create.mock.calls[0]?.[1], "保留风衣袖袢和双排扣");
});

it("网络异常只显示可读的重试提示", async () => {
  const create = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  render(<CreateProjectDialog open onClose={vi.fn()} onCreate={create} />);
  fireEvent.change(screen.getByRole("textbox", { name: "项目名称" }), { target: { value: "春季轻外套" } });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  expect((await screen.findByRole("alert")).textContent).toBe("创建项目失败，请稍后重试。");
});
