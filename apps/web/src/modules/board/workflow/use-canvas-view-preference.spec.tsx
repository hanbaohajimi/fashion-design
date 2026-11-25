// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Editor } from "tldraw";
import { afterEach, expect, it } from "vitest";
import { useCanvasViewPreference } from "./use-canvas-view-preference";

afterEach(() => { cleanup(); localStorage.clear(); });

it("关闭未移动的标签页保留其他标签页更新的位置，主动移动才接管", () => {
  let x = 5;
  const editor = { getCamera: () => ({ x, y: 3, z: 1 }), getViewportScreenBounds: () => ({ w: 1100, h: 800 }),
    store: { listen: () => () => undefined } } as unknown as Editor;
  const working = () => null;
  const view = renderHook(() => useCanvasViewPreference(editor, "project-camera", true, working, false));
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(JSON.parse(localStorage.getItem("project-camera") ?? "{}").x).toBe(5);
  localStorage.setItem("project-camera", JSON.stringify({ x: 130, y: 3, z: 1, w: 1100, h: 800 }));
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(JSON.parse(localStorage.getItem("project-camera") ?? "{}").x).toBe(130);
  x = 27;
  view.unmount();
  expect(JSON.parse(localStorage.getItem("project-camera") ?? "{}").x).toBe(27);
});
