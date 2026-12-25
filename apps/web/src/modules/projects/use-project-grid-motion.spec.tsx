// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectGridMotion } from "./use-project-grid-motion";

function Grid({ ids, scope = "grid" }: { ids: string; scope?: string | null }) {
  const projects = [...ids].map((id) => ({
    id, name: id, archived: false, assetCount: 0, coverAssetId: null, coverUrl: null,
    createdAt: "2026-12-01", updatedAt: "2026-12-01",
  }));
  const ref = useProjectGridMotion(projects, scope);
  return (
    <section ref={ref}>
      {projects.map(({ id }) => (
        <article key={id} data-project-card data-project-id={id}>
          <a href={`/${id}`} id={id}>{id}</a>
        </article>
      ))}
    </section>
  );
}

const animate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
const runs: {
  node: HTMLElement;
  frames: Keyframe[];
  progress: number;
  cancel: () => void;
  onfinish: (() => void) | null;
}[] = [];
let resize: () => void;
let columns: number;
let media: EventTarget & { matches: boolean };

beforeEach(() => {
  columns = 3;
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.tagName === "SECTION") return new DOMRect(20, 50, columns * 100, 240);
    const cards = this.parentElement?.querySelectorAll("[data-project-card]") ?? [];
    const index = [...cards].indexOf(this);
    return new DOMRect(20 + index % columns * 100, 50 + Math.floor(index / columns) * 80, 90, 70);
  });
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[]) {
      const run = {
        node: this, frames, progress: 0, cancel: vi.fn(), onfinish: null,
        effect: { getComputedTiming: () => ({ progress: run.progress }) },
      };
      runs.push(run);
      return run;
    },
  });
});

afterEach(() => {
  cleanup();
  if (animate) Object.defineProperty(HTMLElement.prototype, "animate", animate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  runs.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mounted() {
  const view = render(<Grid ids="abc" />);
  runs.forEach((run) => run.onfinish?.());
  runs.length = 0;
  return view;
}

it("连续归档沿用运动中的位置，回执不打断补位，撤销接续尚未淡出的卡片", () => {
  const view = mounted();
  view.rerender(<Grid ids="bc" />);
  const move = runs.find((run) => run.node.dataset.projectId === "c");
  expect(move?.frames[0]?.transform).toBe("translate(100px, 0px)");
  runs.forEach((run) => { run.progress = run.node.inert ? .5 : .4; });
  view.rerender(<Grid ids="bc" />);
  expect(move?.cancel).not.toHaveBeenCalled();
  view.rerender(<Grid ids="c" />);
  expect(move?.cancel).toHaveBeenCalledOnce();
  const next = runs.findLast((run) => run.node.dataset.projectId === "c");
  expect(next?.frames[0]?.transform).toBe("translate(160px, 0px)");
  const removed = runs.find((run) => run.node.inert && run.node.textContent === "b");
  expect(removed?.node.style.left).toBe("60px");
  expect(removed?.node.querySelector("[id]")).toBeNull();
  expect(view.container.querySelectorAll("[aria-hidden=true]")).toHaveLength(2);

  view.rerender(<Grid ids="ac" />);
  const undo = runs.findLast((run) => run.node.dataset.projectId === "a");
  expect(undo?.frames[0]).toMatchObject({ transform: "translate(0px, 3px)", opacity: .5 });
  expect(view.container.querySelectorAll("[aria-hidden=true]")).toHaveLength(1);
  removed?.onfinish?.();
  expect(view.container.querySelector("[aria-hidden=true]")).toBeNull();
});

it("目录改变网格列数后从新布局补位，同帧二次变宽不复用旧位置", () => {
  const view = mounted();
  columns = 2;
  resize();
  view.rerender(<Grid ids="bc" />);
  expect(runs.find((run) => run.node.dataset.projectId === "b")?.frames[0]?.transform).toBe("translate(100px, 0px)");
  const move = runs.find((run) => run.node.dataset.projectId === "c");
  expect(move?.frames[0]).toMatchObject({ transform: "translate(6px, 0px)", opacity: 0 });
  const origin = runs.find((run) => run.node.inert && run.node.textContent === "c");
  expect(origin?.node.style.top).toBe("80px");
  expect(origin?.node.style.left).toBe("0px");
  expect(origin?.frames[1]).toMatchObject({ transform: "translate(-6px, 0px)", opacity: 0 });
  const prior = runs.length;
  columns = 3;
  view.rerender(<Grid ids="c" />);
  expect(runs).toHaveLength(prior);
  expect(view.container.querySelector("[aria-hidden=true]")).toBeNull();
});

it("整行换位的副本不接收焦点，撤销时只保留当前行的交接", () => {
  const view = render(<Grid ids="abcdef" />);
  runs.forEach((run) => run.onfinish?.());
  runs.length = 0;
  view.rerender(<Grid ids="bcdef" />);
  const copy = runs.find((run) => run.node.inert && run.node.textContent === "d");
  expect(copy?.node.getAttribute("aria-hidden")).toBe("true");
  expect(copy?.node.querySelector("[id]")).toBeNull();
  expect(view.getAllByRole("link", { name: "d" })).toHaveLength(1);
  runs.forEach((run) => { run.progress = .65; });
  view.rerender(<Grid ids="abcdef" />);
  expect(copy?.cancel).toHaveBeenCalledOnce();
  expect(copy?.node.isConnected).toBe(false);
  const returning = runs.findLast((run) => run.node.dataset.projectId === "d");
  expect(returning?.frames[0]).toMatchObject({ transform: "translate(-6px, 0px)", opacity: 0 });
  runs.forEach((run) => run.onfinish?.());
  expect(view.container.querySelector("[aria-hidden=true]")).toBeNull();
});

it("加载更多后键盘落在新卡片时立即呈现焦点，其余入场不受影响", () => {
  const view = mounted();
  view.rerender(<Grid ids="abcde" />);
  expect(runs).toHaveLength(2);
  const first = view.getByRole("link", { name: "d" });
  const matches = first.matches.bind(first);
  vi.spyOn(first, "matches").mockImplementation((selector) => selector === ":focus-visible" || matches(selector));
  first.focus();
  expect(document.activeElement).toBe(first);
  expect(runs[0]?.cancel).toHaveBeenCalledOnce();
  expect(runs[1]?.cancel).not.toHaveBeenCalled();
  view.unmount();
  expect(runs[1]?.cancel).toHaveBeenCalledOnce();
});

it("切换结果、占位数据及减少动态时不补播，偏好变化立即取消离场", () => {
  const view = mounted();
  view.rerender(<Grid ids="bc" scope="list" />);
  view.rerender(<Grid ids="bc" scope={null} />);
  view.rerender(<Grid ids="ac" scope="search" />);
  expect(runs).toHaveLength(0);
  view.rerender(<Grid ids="c" scope="search" />);
  expect(runs.length).toBeGreaterThan(0);
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  runs.forEach((run) => expect(run.cancel).toHaveBeenCalledOnce());
  expect(view.container.querySelector("[aria-hidden=true]")).toBeNull();
  const count = runs.length;
  view.rerender(<Grid ids="abc" scope="search" />);
  expect(runs).toHaveLength(count);
});
