// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CreationCatalogPanel } from "./CreationCatalogPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const method of ["showModal", "close", "animate"]) {
    Reflect.deleteProperty(HTMLDialogElement.prototype, method);
  }
});

function openCatalog(reduced = false) {
  const animations: { onfinish: (() => void) | null; cancel: () => void }[] = [];
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLDialogElement.prototype.animate = () => {
    const animation = { onfinish: null, cancel: vi.fn() };
    animations.push(animation);
    return animation as unknown as Animation;
  };

  const onClose = vi.fn();
  const onOpen = vi.fn();
  function Workspace() {
    const [visible, setVisible] = useState(true);
    return (
      <>
        <button data-guide="workspace-functions">全部功能模块</button>
        {visible ? (
          <CreationCatalogPanel
            editable
            recent={[]}
            search=""
            onSearch={vi.fn()}
            onClose={() => { onClose(); setVisible(false); }}
            onOpen={id => { onOpen(id); setVisible(false); }}
            onOpenObjects={vi.fn()}
          />
        ) : null}
      </>
    );
  }
  render(<Workspace />);
  return { animations, onClose, onOpen };
}

it("撤销尚未结束的入场，退出期间保留遮罩，关闭后只恢复一次焦点", () => {
  const { animations, onClose } = openCatalog();
  const dialog = screen.getByRole("dialog");
  const entering = animations[0];
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(entering?.cancel).toHaveBeenCalled();
  expect(dialog.dataset.phase).toBe("closing");
  expect(dialog.hasAttribute("open")).toBe(true);
  expect((dialog.firstElementChild as HTMLElement).inert).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(onClose).not.toHaveBeenCalled();
  act(() => animations.at(-1)?.onfinish?.());
  expect(onClose).toHaveBeenCalledOnce();
  expect(dialog.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "全部功能模块" }));
});

it("选择功能立即释放模态层，避免退出动画拦住下一个工具", () => {
  const { animations, onClose, onOpen } = openCatalog();
  fireEvent.click(screen.getByRole("button", { name: "图片创作" }));
  expect(onOpen).toHaveBeenCalledWith("image");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(animations).toHaveLength(1);
  expect(animations[0]?.cancel).toHaveBeenCalled();
});

it("减弱动态时，关闭按钮直接返回底栏", () => {
  const { animations, onClose } = openCatalog(true);
  fireEvent.click(screen.getByRole("button", { name: "关闭全部功能" }));
  expect(animations).toHaveLength(0);
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "全部功能模块" }));
});
