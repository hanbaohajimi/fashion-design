// @vitest-environment jsdom
import { createRef, type HTMLAttributes, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WarmTooltip, { TooltipButton, WarmTooltipGroup } from "./WarmTooltip";
import { Menu } from "./command-menu";

vi.mock("motion/react", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  useReducedMotion: () => true,
  motion: { span: ({ children, className, style, id, role }: HTMLAttributes<HTMLSpanElement>) => <span className={className} style={style} id={id} role={role}>{children}</span> },
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("PointerEvent", class extends MouseEvent { pointerType: string; constructor(type: string, init: PointerEventInit) { super(type, init); this.pointerType = init.pointerType ?? "mouse"; } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const advance = (time: number) => act(() => vi.advanceTimersByTime(time));

describe("WarmTooltip adapted canvas behavior", () => {
  it("cold delay then warm switching keeps one label and preserves existing description", () => {
    render(<WarmTooltipGroup><WarmTooltip content="上传参考"><button aria-describedby="original">上传</button></WarmTooltip><WarmTooltip content="历史"><button>历史</button></WarmTooltip></WarmTooltipGroup>);
    const first = screen.getByRole("button", { name: "上传" }), second = screen.getByRole("button", { name: "历史" });
    fireEvent.pointerEnter(first, { pointerType: "mouse", buttons: 0 }); advance(399); expect(screen.queryByRole("tooltip")).toBeNull();
    advance(1); expect(screen.getByRole("tooltip").textContent).toBe("上传参考"); expect(first.getAttribute("aria-describedby")).toMatch(/^original /);
    fireEvent.pointerLeave(first); fireEvent.pointerEnter(second, { pointerType: "mouse", buttons: 0 });
    expect(screen.getAllByRole("tooltip")).toHaveLength(1); expect(screen.getByRole("tooltip").textContent).toBe("历史");
    expect(first.getAttribute("aria-describedby")).toBe("original");
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("leaving before delay and unmounting cancel timers and leave no stale portal", () => {
    const view = render(<WarmTooltip content="删除"><button>删除</button></WarmTooltip>);
    const button = screen.getByRole("button", { name: "删除" });
    fireEvent.pointerEnter(button, { pointerType: "mouse" }); fireEvent.pointerLeave(button); advance(600);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerEnter(button, { pointerType: "mouse" }); view.unmount(); advance(600);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("shares the label between native buttons, including disabled controls, without adding layout wrappers", () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    const onPointerDown = vi.fn();
    const { container } = render(<WarmTooltipGroup>
      <TooltipButton ref={ref} aria-label="放大查看" aria-describedby="original" onPointerDown={onPointerDown} onClick={onClick}>＋</TooltipButton>
      <TooltipButton aria-label="撤销" title="没有可撤销的操作" disabled>↶</TooltipButton>
    </WarmTooltipGroup>);
    const zoom = screen.getByRole("button", { name: "放大查看" });
    const undo = screen.getByRole("button", { name: "撤销" });
    expect(ref.current).toBe(zoom);
    expect(Array.from(container.children)).toEqual([zoom, undo]);
    expect(zoom.hasAttribute("title")).toBe(false);

    fireEvent.pointerEnter(zoom, { pointerType: "mouse" });
    advance(400);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toBe("放大查看");
    expect(zoom.getAttribute("aria-describedby")).toBe(`original ${tooltip.id}`);
    fireEvent.pointerLeave(zoom);
    fireEvent.pointerEnter(undo, { pointerType: "mouse" });
    expect(screen.getByRole("tooltip")).toBe(tooltip);
    expect(tooltip.textContent).toBe("没有可撤销的操作");
    expect(zoom.getAttribute("aria-describedby")).toBe("original");

    fireEvent.pointerDown(zoom, { pointerType: "mouse" });
    fireEvent.click(zoom);
    expect(onPointerDown).toHaveBeenCalledOnce();
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("keeps a changing label inside its open dialog and dismisses it when focus leaves", () => {
    const view = (title: string) => <dialog open aria-label="图片预览"><TooltipButton aria-label="播放控制" title={title}>▷</TooltipButton></dialog>;
    const { rerender } = render(view("播放"));
    const button = screen.getByRole("button", { name: "播放控制" });
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    advance(400);
    const tooltip = screen.getByRole("tooltip");
    expect(screen.getByRole("dialog").contains(tooltip)).toBe(true);
    expect(tooltip.textContent).toBe("播放");
    rerender(view("暂停"));
    expect(tooltip.textContent).toBe("暂停");
    fireEvent.blur(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("shows a responsive control's tooltip only while its text label is hidden", () => {
    render(<TooltipButton aria-label="查看结果历史" visibleLabelSelector="[data-label]">
      <span aria-hidden="true">↶</span><span data-label>历史</span>
    </TooltipButton>);
    const button = screen.getByRole("button", { name: "查看结果历史" });
    const caption = screen.getByText("历史");
    const rect = new DOMRect(0, 0, 24, 16);
    const visible = Object.assign([rect], { item: (index: number) => index === 0 ? rect : null });
    const hidden = Object.assign([], { item: () => null });
    const layout = vi.spyOn(caption, "getClientRects").mockReturnValue(visible);

    fireEvent.pointerEnter(button);
    advance(400);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerLeave(button);
    layout.mockReturnValue(hidden);
    fireEvent.pointerEnter(button);
    advance(400);
    expect(screen.getByRole("tooltip").textContent).toBe("查看结果历史");
    layout.mockReturnValue(visible);
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("lets labelled menu triggers stand on their own and names opt-in icon triggers", () => {
    render(<WarmTooltipGroup>
      <Menu label="项目菜单" trigger={<span>秋冬系列</span>}><button>返回</button></Menu>
      <Menu label="添加节点" tooltip trigger={<span aria-hidden="true">＋</span>}><button>图片</button></Menu>
    </WarmTooltipGroup>);
    fireEvent.pointerEnter(screen.getByRole("button", { name: "项目菜单" }));
    advance(400);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerEnter(screen.getByRole("button", { name: "添加节点" }));
    advance(400);
    expect(screen.getByRole("tooltip").textContent).toBe("添加节点");
  });
});
