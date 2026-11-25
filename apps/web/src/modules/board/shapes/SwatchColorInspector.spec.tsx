// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwatchColorInspector } from "./SwatchColorInspector";

function options() {
  return { entry: { id: "navy", label: "衣身藏蓝", color: "#123456" }, readOnly: false, stale: false, removable: true,
    onApply: vi.fn(() => true), onRemove: vi.fn(() => true), onClose: vi.fn() };
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("原生选色与手输色号只更新草稿，需有效的名称和色号才能明确应用", () => {
  const props = options();
  render(<SwatchColorInspector {...props} />);
  const picker = screen.getByLabelText("选择颜色");
  const hex = screen.getByRole("textbox", { name: "HEX 色号" });
  fireEvent.change(picker, { target: { value: "#aaccee" } });
  expect((hex as HTMLInputElement).value).toBe("#AACCEE");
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

it("只读色样可复制标准色号，不提供应用或删除", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    const props = options();
    render(<SwatchColorInspector {...props} readOnly />);
    expect((screen.getByRole("textbox", { name: "HEX 色号" }) as HTMLInputElement).readOnly).toBe(true);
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
