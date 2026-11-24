// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HISTORY_POSITION, navigationPosition, registerTraversalGuard } from "../../navigation";
import { useCanvasNavigationGuard } from "./use-canvas-navigation-guard";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../../navigation", () => ({
  HISTORY_POSITION: "test-position",
  navigationPosition: vi.fn(),
  registerNavigationGuard: () => () => undefined,
  registerTraversalGuard: vi.fn(() => () => undefined),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function traversal(position: number) {
  return new PopStateEvent("popstate", { state: { [HISTORY_POSITION]: position } });
}

describe("白板的历史记录保存保护", () => {
  it("完成一次同一项目内的历史跳转后，仍能拦截下一次离开", async () => {
    const beforeLeave = vi.fn(async () => undefined);
    const move = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    vi.mocked(navigationPosition).mockReturnValue(3);
    renderHook(() => useCanvasNavigationGuard(beforeLeave, () => true));
    const onTraversal = vi.mocked(registerTraversalGuard).mock.lastCall?.[0];
    if (!onTraversal) throw new Error("缺少历史跳转守卫");

    onTraversal(traversal(2));
    await act(async () => { onTraversal(traversal(3)); });
    onTraversal(traversal(2));
    expect(move.mock.calls).toEqual([[1], [-1]]);
    expect(beforeLeave).toHaveBeenCalledOnce();

    vi.mocked(navigationPosition).mockReturnValue(2);
    onTraversal(traversal(1));
    expect(move.mock.calls).toEqual([[1], [-1], [1]]);
  });

  it("同一历史位置的事件继续由浏览器处理", () => {
    vi.mocked(navigationPosition).mockReturnValue(3);
    renderHook(() => useCanvasNavigationGuard(async () => undefined, () => true));
    const onTraversal = vi.mocked(registerTraversalGuard).mock.lastCall?.[0];
    if (!onTraversal) throw new Error("缺少历史跳转守卫");
    const event = traversal(3);
    const stop = vi.spyOn(event, "stopImmediatePropagation");
    onTraversal(event);
    expect(stop).not.toHaveBeenCalled();
  });
});
