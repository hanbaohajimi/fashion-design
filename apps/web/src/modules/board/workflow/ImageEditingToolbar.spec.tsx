// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImageEditingToolbar } from "./ImageEditingToolbar";
import { ImageEditComposer } from "./MaskedImageEditControls";
import { useCanvasCommand } from "./use-canvas-command";
import { useMaskedImageEdit } from "./use-masked-image-edit";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });

function openTools(mode: string) {
  const onRatio = vi.fn(), onMode = vi.fn(), onSubmit = vi.fn(), onWorkspaceKey = vi.fn();
  function Editor() {
    const command = useCanvasCommand("project", "coat");
    const edit = useMaskedImageEdit({ assetId: "coat", projectId: "project", command, locked: false,
      swatches: [], size: { width: 600, height: 800 } });
    return <section aria-label="图片工作区" onKeyDown={onWorkspaceKey}>
      <ImageEditingToolbar mode={mode} edit={edit} sourceReady locked={false} busy={false} pending={false}
        commentCount={0} canSendComments={false} retryComments={false} onSendComments={vi.fn()}
        onExitTool={vi.fn()} onErase={vi.fn()} onMode={onMode} onRatio={onRatio} />
      <ImageEditComposer edit={edit} busy={false} locked={false} pending={false} onSubmit={onSubmit} />
    </section>;
  }
  render(<Editor />);
  return { onRatio, onMode, onSubmit, onWorkspaceKey };
}

it("按形状网格移动焦点，重新打开时优先定位选中的形状", () => {
  const { onWorkspaceKey } = openTools("inpaint");
  const shapes = button("形状");
  fireEvent.click(shapes);
  expect(document.activeElement).toBe(button("直线"));
  fireEvent.keyDown(button("直线"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(button("三角形"));
  fireEvent.keyDown(button("三角形"), { key: "ArrowLeft" });
  expect(document.activeElement).toBe(button("椭圆"));
  expect(onWorkspaceKey).not.toHaveBeenCalled();
  fireEvent.click(button("椭圆"));
  expect(document.activeElement).toBe(shapes);
  fireEvent.click(shapes);
  expect(document.activeElement).toBe(button("椭圆"));
  fireEvent.keyDown(button("椭圆"), { key: "Escape" });
  expect(document.activeElement).toBe(shapes);
  expect(shapes.getAttribute("aria-expanded")).toBe("false");
});

it("墨色浮层包含自定义色及两行色样，方向键不提交选择", () => {
  openTools("inpaint");
  const ink = button("墨色");
  fireEvent.click(ink);
  expect(document.activeElement).toBe(button("红色"));
  fireEvent.keyDown(button("红色"), { key: "Home" });
  const custom = screen.getByLabelText("自定义墨色");
  expect(document.activeElement).toBe(custom);
  fireEvent.keyDown(custom, { key: "ArrowDown" });
  expect(document.activeElement).toBe(button("绿色"));
  expect(button("红色").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("绿色"));
  fireEvent.click(ink);
  expect(document.activeElement).toBe(button("绿色"));
  act(() => screen.getByLabelText("局部修改说明").focus());
  expect(screen.queryByRole("dialog", { name: "选择墨色" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByLabelText("局部修改说明"));
});

it("画幅菜单内左右键不切换同批图片，只有确认所选比例才发起生成", () => {
  const { onRatio, onWorkspaceKey } = openTools("view");
  const ratios = button("调整大小");
  fireEvent.keyDown(ratios, { key: "ArrowUp" });
  const first = screen.getByRole("menuitem", { name: /方形/ });
  const last = screen.getByRole("menuitem", { name: /宽屏/ });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowRight" });
  expect(document.activeElement).toBe(first);
  expect(onWorkspaceKey).not.toHaveBeenCalled();
  fireEvent.keyDown(first, { key: "ArrowDown", isComposing: true });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "Escape" });
  expect(document.activeElement).toBe(ratios);
  expect(onRatio).not.toHaveBeenCalled();
  fireEvent.click(ratios);
  fireEvent.click(screen.getByRole("menuitem", { name: /竖幅/ }));
  expect(onRatio).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ratio: "3:4" }));
});

it("高级工具标示当前模式，按 Esc 返回更多按钮且不切换工具", () => {
  const { onMode } = openTools("adjust");
  fireEvent.click(button("更多"));
  const current = screen.getByRole("menuitem", { name: "色彩与明暗" });
  expect(document.activeElement).toBe(current);
  expect(current.getAttribute("aria-current")).toBe("true");
  fireEvent.keyDown(current, { key: "Escape" });
  expect(document.activeElement).toBe(button("更多"));
  expect(onMode).not.toHaveBeenCalled();
});

it("中文候选确认的伴生回车和 Shift 换行不会提交图片修改", () => {
  const { onSubmit } = openTools("inpaint");
  const field = screen.getByLabelText("局部修改说明");
  fireEvent.compositionStart(field);
  fireEvent.change(field, { target: { value: "收窄领口" } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  fireEvent.compositionEnd(field);
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onSubmit).toHaveBeenCalledOnce();
});
