// @vitest-environment jsdom

import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FabricVirtualGrid } from "./FabricVirtualGrid";
import type { Fabric } from "./fabric-types";
import { useComparisonMotion } from "./use-comparison-motion";

vi.mock("react-virtuoso", () => ({
  VirtuosoGrid: ({
    data,
    itemContent,
  }: {
    data: readonly Fabric[];
    itemContent: (index: number, fabric: Fabric) => ReactNode;
  }) => (
    <div>
      {data.map((fabric, index) => (
        <div key={fabric.id}>{itemContent(index, fabric)}</div>
      ))}
    </div>
  ),
}));

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function sample(id: string): Fabric {
  return {
    id,
    canManage: false,
    mainFileId: id,
    mainImageUrl: `/${id}.png`,
    scope: "preset",
    tags: [id],
    createdAt: "2026-11-14T00:00:00Z",
    updatedAt: "2026-11-14T00:00:00Z",
    details: { name: id },
  };
}

describe("面料虚拟列表的翻面状态", () => {
  it("切换对比模式只移动可见卡片，减弱动态立即取消并跳过后续位移", () => {
    const preference = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => preference);
    const { container } = render(<FabricVirtualGrid fabrics={[sample("A"), sample("B")]} />);
    const [visible, offscreen] = screen.getAllByRole("article");
    if (!visible || !offscreen) throw new Error("样布卡片未挂载");
    let top = 100;
    visible.getBoundingClientRect = () => new DOMRect(0, top, 200, 300);
    offscreen.getBoundingClientRect = () => new DOMRect(0, top + window.innerHeight, 200, 300);
    const cancel = vi.fn();
    visible.animate = vi.fn(() => ({ cancel, finished: new Promise(() => {}) }) as unknown as Animation);
    offscreen.animate = vi.fn();
    const { result, rerender } = renderHook((active) => useComparisonMotion(active), { initialProps: false });
    result.current.list.current = container;
    result.current.capture();
    top += 68;
    rerender(true);
    expect(visible.animate).toHaveBeenCalledExactlyOnceWith(
      [{ transform: "translateY(-68px)" }, { transform: "none" }],
      expect.objectContaining({ duration: 180 }),
    );
    expect(offscreen.animate).not.toHaveBeenCalled();
    preference.matches = true;
    preference.dispatchEvent(new Event("change"));
    expect(cancel).toHaveBeenCalledOnce();
    result.current.capture();
    top -= 68;
    rerender(false);
    expect(visible.animate).toHaveBeenCalledOnce();
  });

  it("按面料ID独立保留状态，卸载重挂及排序不会串卡片", () => {
    const a = sample("面料A");
    const b = sample("面料B");
    const { rerender, unmount } = render(
      <FabricVirtualGrid fabrics={[a, b]} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "查看面料规格：面料A" }),
    );
    expect(
      screen.getByRole("button", { name: "查看面料规格：面料B" }),
    ).toBeTruthy();
    rerender(<FabricVirtualGrid fabrics={[b]} />);
    expect(
      screen.queryByRole("button", { name: "返回面料图片：面料A" }),
    ).toBeNull();
    rerender(<FabricVirtualGrid fabrics={[b, a]} />);
    expect(
      screen.getByRole("button", { name: "返回面料图片：面料A" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "查看面料规格：面料B" }),
    );
    expect(
      screen.getAllByRole("button", { name: /返回面料图片：/ }),
    ).toHaveLength(2);
    unmount();
    render(<FabricVirtualGrid fabrics={[a, b]} />);
    expect(
      screen.getAllByRole("button", { name: /查看面料规格：/ }),
    ).toHaveLength(2);
  });
});
