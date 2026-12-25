// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PublicLanding } from "./PublicLanding";
import { RunwayGallery } from "./RunwayGallery";

vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/link", () => ({ default: "a" }));
vi.mock("../../components/WarmTooltip", () => ({ TooltipButton: "button" }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function gallery(withStory = false) {
  vi.useFakeTimers();
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  class Observer {
    observe = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(810);
  const { container } = render(withStory ? <PublicLanding /> : <RunwayGallery />);
  const stage = screen.getByRole("group", { name: /系列造型/ });
  Object.assign(stage, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
  const figures = Array.from(stage.querySelectorAll<HTMLElement>("[data-figure]"));
  const animations = figures.map((figure) => {
    const animate = vi.fn((_frames: Keyframe[], options: { delay: number; duration: number }) =>
      ({ ...options, playState: "running", cancel: vi.fn() }));
    Object.assign(figure, { animate });
    return animate;
  });
  const button = (name: string) => screen.getByRole("button", { name });
  const click = (name: string) => fireEvent.click(button(name), { detail: 1 });
  return { stage, figures, animations, media, button, click, deck: container.firstElementChild };
}

it("换款中按下、停留后再拖动，以当前姿态接手且每帧只画最后一次输入", () => {
  const { stage, figures, button, click } = gallery();
  const firstFrame = figures[0]?.style.transform;
  vi.advanceTimersByTime(1300);
  expect(figures[0]?.style.transform).not.toBe(firstFrame);
  const firstSlot = button("查看罗纹背心");
  click("下一套造型");
  const pointer = { isPrimary: true, pointerId: 1, button: 0, clientY: 350 };
  fireEvent.pointerDown(stage, { ...pointer, clientX: 700 });
  vi.advanceTimersByTime(1300);
  const settled = figures[1]?.style.transform;
  fireEvent.pointerMove(stage, { ...pointer, clientX: 675 });
  fireEvent.pointerMove(stage, { ...pointer, clientX: 654 });
  expect(button("查看灯芯绒夹克")).toBe(firstSlot);
  expect(figures[1]?.style.transform).toBe(settled);
  vi.advanceTimersToNextFrame();
  expect(figures[1]?.style.transform).not.toBe(settled);
  fireEvent.pointerCancel(stage, pointer);
  vi.advanceTimersByTime(1300);
  expect(figures[1]?.style.transform).toBe(settled);
});

it("九宫格按距离错峰，标签跟随各自落位，反向中开启减弱动态会清理动画", () => {
  const { click, figures, animations, media } = gallery();
  click("九宫格");
  const grid = animations.map((animate) => animate.mock.results[0]?.value);
  expect(grid[1]?.delay).toBeGreaterThan(grid[0]?.delay);
  expect(grid[4]?.delay).toBeGreaterThan(grid[1]?.delay);
  expect(grid[8]?.delay).toBe(grid[1]?.delay);
  grid.forEach(({ delay, duration }, i) => {
    const labelStart = Number.parseFloat(figures[i]?.style.getPropertyValue("--caption-delay") ?? "");
    expect(delay + duration).toBeLessThan(800);
    expect(delay + duration - labelStart).toBe(100);
  });
  click("环形");
  for (const animation of grid) expect(animation.cancel).toHaveBeenCalledOnce();
  click("下一套造型");
  media.matches = true;
  act(() => { media.dispatchEvent(new Event("change")); });
  for (const animate of animations) expect(animate.mock.results.at(-1)?.value.cancel).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /自动换款/ })).toBeNull();
});

it("键盘切换和详情连换立即展示单品，退出聚焦当前造型", () => {
  const { button, animations, deck } = gallery();
  fireEvent.click(button("九宫格"), { detail: 0 });
  fireEvent.click(button("造型 01 Somewhere Else"), { detail: 0 });
  expect(deck?.getAttribute("data-enter")).toBe("false");
  expect(document.activeElement).toBe(button("关闭款式单"));
  fireEvent.keyDown(button("关闭款式单"), { key: "ArrowRight" });
  expect(button("01 灯芯绒夹克").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(button("关闭款式单"), { key: "Escape" });
  expect(document.activeElement).toBe(button("造型 02 Dial-Up"));
  for (const animate of animations) expect(animate).not.toHaveBeenCalled();
});

it("从九宫格切换按钮可直接按方向键、Home 和 End，点击名称打开同一款", () => {
  const { button } = gallery();
  fireEvent.click(button("九宫格"), { detail: 0 });
  const first = button("造型 01 Somewhere Else");
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  const fourth = button("造型 04 Low Battery");
  expect(document.activeElement).toBe(fourth);
  fireEvent.keyDown(fourth, { key: "End" });
  const last = button("造型 09 Paper Maps");
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Home" });
  expect(document.activeElement).toBe(first);
  fireEvent.click(within(fourth).getByText("Low Battery"));
  expect(button("01 黄色冲锋衣").getAttribute("aria-pressed")).toBe("true");
});

it("造型目录支持上下循环和首尾定位，确认时才切换当前造型", () => {
  const { click, button } = gallery();
  const dialog = screen.getByRole<HTMLDialogElement>("dialog", { hidden: true });
  Object.assign(dialog, {
    showModal() { dialog.open = true; },
    close() { dialog.open = false; },
  });
  click("LOOKS");
  const rows = within(dialog);
  const first = rows.getByRole("button", { name: /Somewhere Else/ });
  const last = rows.getByRole("button", { name: /Paper Maps/ });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowUp" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "End" });
  expect(document.activeElement).toBe(last);
  expect(first.getAttribute("aria-current")).toBe("true");
  fireEvent.click(last, { detail: 0 });
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(button("造型 09 Paper Maps"));
});

it("从手记打开第一套的衬衫，换款后返回原视图和当前造型", () => {
  const { button, stage, click } = gallery(true);
  const scrollIntoView = vi.fn();
  Object.assign(stage, { scrollIntoView });
  click("九宫格");
  fireEvent.keyDown(button("造型 01 Somewhere Else"), { key: "End" });
  click("查看蓝白条纹衬衫款式单");
  expect(scrollIntoView).toHaveBeenCalledOnce();
  expect(button("02 蓝白条纹衬衫").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(button("关闭款式单"));
  fireEvent.keyDown(button("关闭款式单"), { key: "ArrowRight" });
  fireEvent.keyDown(button("关闭款式单"), { key: "Escape" });
  expect(stage.closest("[data-lookbook]")?.getAttribute("data-view")).toBe("grid");
  expect(document.activeElement).toBe(button("造型 02 Dial-Up"));
});

it("造型图异常时只切换一次来源，双档不可用后单品资料仍可查", () => {
  const { click } = gallery();
  const image = screen.getByRole("img", { name: "Somewhere Else 全身造型" });
  expect(image.getAttribute("src")).toContain("look-01-sm.webp");
  fireEvent.error(image);
  expect(image.getAttribute("src")).toContain("look-01.webp");
  expect(image.hasAttribute("srcset")).toBe(false);
  fireEvent.error(image);
  expect(screen.getByRole("img", { name: "Somewhere Else 全身造型暂不可用" })).toBeTruthy();
  click("查看蓝白条纹衬衫");
  expect(screen.getByRole("button", { name: /蓝白条纹衬衫/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/翻领和卷起的袖口/)).toBeTruthy();
});
