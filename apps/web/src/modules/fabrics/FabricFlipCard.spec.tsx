// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { animate, type MotionValue } from "motion/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FabricCard } from "./FabricCard";
import type { Fabric } from "./fabric-types";

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, animate: vi.fn(actual.animate) };
});

const fabric: Fabric = {
  id: "fabric-flip",
  canManage: true,
  mainFileId: "file-flip",
  mainImageUrl: "/fabric.png",
  scope: "user",
  tags: ["春夏", "透气"],
  createdAt: "2026-11-14T00:00:00Z",
  updatedAt: "2026-11-14T00:00:00Z",
  details: {
    name: "棉麻斜纹",
    code: "FM-017",
    category: "梭织",
    composition: [
      { fiber: "棉", percent: 60 },
      { fiber: "亚麻", percent: 40 },
    ],
    weightGsm: 185,
    widthCm: 148,
    stretch: "微弹",
    weave: "斜纹",
    supplier: "苏州面料工坊",
  },
};

let preference: EventTarget & { matches: boolean };
beforeEach(() => {
  preference = Object.assign(new EventTarget(), {
    matches: true,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
  vi.stubGlobal("matchMedia", () => preference);
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("面料库双面卡片", () => {
  it("正面只有图片，翻面后展示真实规格并将焦点移到当前面", () => {
    render(<FabricCard fabric={fabric} />);
    const article = screen.getByRole("article", { name: "棉麻斜纹，面料卡片" });
    const front = screen.getByRole("button", {
      name: "查看面料规格：棉麻斜纹",
    });
    expect(article.draggable).toBe(false);
    expect(
      screen.queryByRole("button", { name: "完整档案：棉麻斜纹" }),
    ).toBeNull();
    expect(
      within(front.parentElement ?? article).getByRole("img", {
        name: "棉麻斜纹",
      }),
    ).toBeTruthy();
    expect(front.parentElement?.textContent).toBe("");

    fireEvent.click(front);
    const back = screen.getByRole("button", { name: "返回面料图片：棉麻斜纹" });
    expect(document.activeElement).toBe(back);
    for (const value of [
      "棉 60% / 亚麻 40%",
      "185 g/m²",
      "148 cm",
      "微弹",
      "斜纹",
      "苏州面料工坊",
    ]) {
      expect(within(back).getByText(value)).toBeTruthy();
    }
    expect(front.closest("[aria-hidden]")?.hasAttribute("inert")).toBe(true);
    fireEvent.click(within(back).getByText("185 g/m²"));
    expect(document.activeElement).toBe(front);
    expect(
      screen.queryByRole("button", { name: "完整档案：棉麻斜纹" }),
    ).toBeNull();
  });

  it("加入项目和打开档案不会同时翻面，处理中禁止重复加入", () => {
    const add = vi.fn();
    const { rerender } = render(<FabricCard fabric={fabric} onAdd={add} />);
    fireEvent.click(
      screen.getByRole("button", { name: "查看面料规格：棉麻斜纹" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "加入当前项目" }));
    expect(add).toHaveBeenCalledExactlyOnceWith(fabric);
    expect(
      screen.getByRole("button", { name: "返回面料图片：棉麻斜纹" }),
    ).toBeTruthy();

    rerender(<FabricCard fabric={fabric} onAdd={add} adding addDisabled />);
    const adding = screen.getByRole("button", {
      name: "正在加入…",
    }) as HTMLButtonElement;
    expect(adding.disabled).toBe(true);
    fireEvent.click(adding);
    expect(add).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "完整档案：棉麻斜纹" }));
    expect(screen.getByRole("dialog", { name: "管理或删除面料" })).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "返回面料图片：棉麻斜纹",
        hidden: true,
      }),
    ).toBeTruthy();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("系统偏好切换后沿用当前卡片，减弱动态立即结束正在进行的翻面", () => {
    const spring = vi.mocked(animate).mockClear();
    render(<FabricCard fabric={fabric} />);
    const front = screen.getByRole("button", { name: "查看面料规格：棉麻斜纹" });
    fireEvent.click(front);
    expect(spring).not.toHaveBeenCalled();
    preference.matches = false;
    preference.dispatchEvent(new Event("change"));
    fireEvent.click(screen.getByRole("button", { name: "返回面料图片：棉麻斜纹" }));
    expect(spring).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), 0, expect.objectContaining({ stiffness: 170, damping: 20 }),
    );
    const turn = spring.mock.calls[0]?.[0] as MotionValue<number>;
    preference.matches = true;
    act(() => { preference.dispatchEvent(new Event("change")); });
    expect(turn.get()).toBe(0);
    fireEvent.click(front);
    expect(turn.get()).toBe(180);
    expect(spring).toHaveBeenCalledTimes(1);
  });

  it("档案退出期间保留原内容，完成后卸载并还焦给当前卡片", () => {
    preference.matches = false;
    const animations: { onfinish: (() => void) | null }[] = [];
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
      this.open = true;
      this.animate = () => {
        const animation = { onfinish: null, cancel: vi.fn() };
        animations.push(animation);
        return animation as unknown as Animation;
      };
    });
    render(<FabricCard fabric={fabric} flipped />);
    const trigger = screen.getByRole("button", { name: "完整档案：棉麻斜纹" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    act(() => animations.at(-1)?.onfinish?.());
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(dialog.dataset.phase).toBe("closing");
    expect(dialog.isConnected).toBe(true);
    act(() => animations.at(-1)?.onfinish?.());
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("勾选面料独立于翻面，满额时只允许移除已选项", () => {
    const onCompare = vi.fn();
    const { rerender } = render(<FabricCard fabric={fabric} onCompare={onCompare} />);
    const pick = screen.getByRole("button", { name: "对比选项：棉麻斜纹" });
    fireEvent.click(pick);
    expect(onCompare).toHaveBeenCalledExactlyOnceWith(fabric);
    rerender(<FabricCard fabric={fabric} onCompare={onCompare} compared compareFull />);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pick);
    rerender(<FabricCard fabric={fabric} onCompare={onCompare} compareFull />);
    expect(pick.hasAttribute("disabled")).toBe(true);
    fireEvent.click(pick);
    expect(onCompare).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "查看面料规格：棉麻斜纹" })).toBeTruthy();
  });

  it("没有规格或图片加载失败时仍能查看背面，不推测面料物性", () => {
    render(<FabricCard fabric={{ ...fabric, details: null }} />);
    fireEvent.error(screen.getByRole("img", { name: "春夏、透气" }));
    expect(screen.getByText("图片暂时无法加载")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "查看面料规格：春夏、透气" }),
    );
    const back = screen.getByRole("button", {
      name: "返回面料图片：春夏、透气",
    });
    expect(within(back).getByText("未命名面料")).toBeTruthy();
    expect(within(back).getByText("暂无规格")).toBeTruthy();
    expect(within(back).queryByText("克重")).toBeNull();
  });

  it("长名称和多成分资料原样保留", () => {
    const name = "长名称棉麻混纺面料".repeat(8);
    const fibers = Array.from({ length: 12 }, (_, index) => ({
      fiber: `纤维${index + 1}`,
      percent: index === 11 ? 12 : 8,
    }));
    render(
      <FabricCard
        fabric={{
          ...fabric,
          details: { ...fabric.details, name, composition: fibers },
        }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: `查看面料规格：${name}` }),
    );
    const back = screen.getByRole("button", { name: `返回面料图片：${name}` });
    const caption = within(back).getByText(name);
    expect(caption.closest("[data-warm-tooltip-trigger], [title]")).toBeNull();
    expect(back.textContent).toContain("纤维12 12%");
  });

  it("紧凑卡片继续展示原有管理、加入和白板拖拽能力", () => {
    render(<FabricCard compact fabric={fabric} onAdd={vi.fn()} />);
    expect(
      screen.getByRole("article", { name: "棉麻斜纹，拖拽到白板" }).draggable,
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "管理面料：棉麻斜纹" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "加入当前项目" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "查看面料规格：棉麻斜纹" }),
    ).toBeNull();
  });
});
