// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchField } from "./SearchField";

afterEach(cleanup);

function LibrarySearch() {
  const [value, setValue] = useState("衣领");
  return (
    <SearchField
      aria-label="搜索资产"
      libraryShortcut
      value={value}
      onChange={(event) => setValue(event.currentTarget.value)}
      onClear={() => setValue("")}
    />
  );
}

it.each(["ctrlKey", "metaKey"])("%s + K 选中现有关键词，Esc 先清空再离开搜索", (key) => {
  render(<><SearchField aria-label="搜索功能" /><LibrarySearch /></>);
  const input = screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索资产" });
  expect(input.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
  expect(fireEvent.keyDown(document.body, { [key]: true, key: "k" })).toBe(false);
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(input.value).toBe("衣领");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).not.toBe(input);
});

it("编辑、组合输入、弹窗和菜单保留自己的按键，卸载后不再接管快捷键", () => {
  const { rerender, unmount } = render(<><LibrarySearch /><textarea aria-label="说明" /></>);
  const other = screen.getByRole("textbox");
  other.focus();
  const shortcut = { ctrlKey: true, key: "k" };
  expect(fireEvent.keyDown(other, shortcut)).toBe(true);
  expect(document.activeElement).toBe(other);
  expect(fireEvent.keyDown(document.body, { ...shortcut, isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(document.body, { ...shortcut, keyCode: 229 })).toBe(true);
  expect(fireEvent.keyDown(document.body, { ...shortcut, shiftKey: true })).toBe(true);
  rerender(<><LibrarySearch /><dialog open /></>);
  expect(fireEvent.keyDown(document.body, shortcut)).toBe(true);
  rerender(<><LibrarySearch /><div data-popup-kind="anchored" /></>);
  expect(fireEvent.keyDown(document.body, shortcut)).toBe(true);
  unmount();
  expect(fireEvent.keyDown(document.body, shortcut)).toBe(true);
});

it("普通选图搜索框保留原有 Escape 处理", () => {
  const clear = vi.fn();
  const key = vi.fn();
  render(<SearchField aria-label="选择素材" onClear={clear} onKeyDown={key} />);
  const input = screen.getByRole("searchbox");
  input.focus();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(key).toHaveBeenCalledOnce();
  expect(clear).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
});
