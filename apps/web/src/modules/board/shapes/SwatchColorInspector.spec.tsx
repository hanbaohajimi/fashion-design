// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwatchColorInspector } from "./SwatchColorInspector";

function options() {
  return { initialColor: "#123456", initialLabel: "衣身藏蓝", readOnly: false, stale: false,
    onApply: vi.fn(() => true), onRemove: vi.fn(() => true), onClose: vi.fn() };
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("调色盘与手输色号同步更新草稿，需有效的名称和色号才能明确应用", () => {
  const props = options();
  render(<SwatchColorInspector {...props} />);
  const brightness = screen.getByRole("slider", { name: "明度" });
  const wheel = screen.getByRole("group", { name: "圆形色盘" });
  const hex = screen.getByRole("textbox", { name: "HEX 色号" });
  fireEvent.change(hex, { target: { value: "#FF0000" } });
  expect(wheel.style.getPropertyValue("--picker-shade")).toBe("rgb(0 0 0 / 0)");
  fireEvent.change(brightness, { target: { value: "50" } });
  expect(wheel.style.getPropertyValue("--picker-shade")).toBe("rgb(0 0 0 / 0.5)");
  expect((hex as HTMLInputElement).value).toBe("#800000");
  fireEvent.change(brightness, { target: { value: "0" } });
  expect(wheel.style.getPropertyValue("--picker-shade")).toBe("rgb(0 0 0 / 1)");
  expect((hex as HTMLInputElement).value).toBe("#000000");
  fireEvent.change(brightness, { target: { value: "100" } });
  expect((hex as HTMLInputElement).value).toBe("#FF0000");
  fireEvent.change(hex, { target: { value: "#888" } });
  expect((brightness as HTMLInputElement).value).toBe("53");
  fireEvent.keyDown(wheel, { key: "ArrowDown", shiftKey: true });
  expect((hex as HTMLInputElement).value).toBe("#7A8888");
  expect(props.onApply).not.toHaveBeenCalled();
  const save = screen.getByRole("button", { name: "应用颜色" }) as HTMLButtonElement;
  fireEvent.change(hex, { target: { value: "#aa12" } });
  expect(save.disabled).toBe(true);
  fireEvent.change(hex, { target: { value: "abc" } });
  const label = screen.getByRole("textbox", { name: "颜色名称" });
  fireEvent.change(label, { target: { value: "  " } });
  expect(save.disabled).toBe(true);
  fireEvent.change(label, { target: { value: " 秋日灰蓝 " } });
  fireEvent.click(save);
  expect(props.onApply).toHaveBeenCalledExactlyOnceWith("#aabbcc", "秋日灰蓝");
});

it("新增模式从空色号开始，输入有效颜色后才允许添加", () => {
  const props = options();
  render(<SwatchColorInspector {...props} initialColor={undefined} onRemove={undefined} />);
  const hex = screen.getByRole("textbox", { name: "HEX 色号" }) as HTMLInputElement;
  const add = screen.getByRole("button", { name: "添加到色卡" }) as HTMLButtonElement;
  expect(hex.value).toBe("");
  expect(add.disabled).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(props.onApply).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "删除此颜色" })).toBeNull();
  fireEvent.change(screen.getByRole("slider", { name: "明度" }), { target: { value: "50" } });
  expect(hex.value).toBe("");
  expect(add.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(props.onApply).not.toHaveBeenCalled();
  fireEvent.change(hex, { target: { value: "#12" } });
  expect(add.disabled).toBe(true);
  fireEvent.change(hex, { target: { value: "#346" } });
  fireEvent.click(add);
  expect(props.onApply).toHaveBeenCalledExactlyOnceWith("#334466", "衣身藏蓝");
});

it("只读色样可复制标准色号，不提供应用或删除", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    const props = options();
    render(<SwatchColorInspector {...props} readOnly />);
    expect((screen.getByRole("textbox", { name: "HEX 色号" }) as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByRole("group", { name: "圆形色盘" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "明度" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除此颜色" })).toBeNull();
    expect(screen.queryByRole("button", { name: "应用颜色" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制色号" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("#123456"));
    expect(await screen.findByText("已复制色号")).toBeTruthy();
    expect(props.onApply).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});
