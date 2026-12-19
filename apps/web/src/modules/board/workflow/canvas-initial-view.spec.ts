// @vitest-environment jsdom
import { Box, type Editor } from "tldraw";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fitCanvasContents, initializeCanvasView } from "./canvas-placements";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn() }));
});
afterAll(() => { vi.unstubAllGlobals(); });

function workspace(width = 1271, contentWidth = 665, zoom = 1) {
  const viewport = new Box(72, 28, width, 800);
  const bounds = new Box(-120, 360, contentWidth, 380);
  const host = document.createElement("div");
  host.dataset.assistantWindow = "floating";
  const container = document.createElement("div");
  const assistant = document.createElement("dialog");
  assistant.dataset.floating = "true";
  assistant.open = true;
  host.append(container, assistant);
  const measure = vi.spyOn(assistant, "getBoundingClientRect").mockReturnValue(
    new DOMRect(viewport.x + width - 416, viewport.y + 76, 400, 640),
  );
  const setCamera = vi.fn<(camera: { x: number; y: number; z: number }) => void>();
  const zoomToBounds = vi.fn();
  const editor = {
    getContainer: () => container,
    getViewportScreenBounds: () => viewport,
    getCurrentPageShapes: () => [{ type: "fashion-image", id: "shape:look" }],
    isShapeHidden: () => false,
    getShapeMaskedPageBounds: () => bounds,
    getZoomLevel: () => zoom,
    getCameraOptions: () => ({ zoomSteps: [0.1, 1, 2] }),
    getBaseZoom: () => 1,
    zoomToBounds,
    setCamera,
  } as unknown as Editor;
  const projected = () => {
    const camera = setCamera.mock.calls[0]?.[0];
    if (!camera) throw new Error("缺少首屏视野");
    const { x, y, z } = camera;
    return { left: (bounds.x + x) * z, right: (bounds.maxX + x) * z, centerY: (bounds.center.y + y) * z, z };
  };
  return { editor, assistant, host, measure, viewport, zoomToBounds, setCamera, projected };
}

describe("画布首次打开", () => {
  it.each([1271, 1431])("在 %i 宽的实际绘图区保留原缩放并避开右侧助手", width => {
    const { editor, projected } = workspace(width);
    initializeCanvasView(editor, null, false);
    const image = projected();
    expect(image.z).toBe(1);
    expect(image.left).toBeGreaterThanOrEqual(32);
    expect(image.right).toBeLessThanOrEqual(width - 416 - 32);
    expect(image.centerY).toBe(400);
  });

  it("助手在左侧时按实际宽度避让，仅缩小到能够放下内容", () => {
    const { editor, measure, viewport, projected } = workspace(1240, 800);
    measure.mockReturnValue(new DOMRect(viewport.x + 16, viewport.y + 80, 480, 640));
    initializeCanvasView(editor, null, false);
    const image = projected();
    expect(image.left).toBeCloseTo(16 + 480 + 32);
    expect(image.right).toBeCloseTo(1240 - 32);
    expect(image.z).toBeCloseTo(0.85);
    expect(image.centerY).toBeCloseTo(400);
  });

  it("极窄空隙保留至少八成原适配比例，不把对象移出绘图区", () => {
    const { editor, projected } = workspace(900, 1320, 0.5);
    initializeCanvasView(editor, null, false);
    expect(projected().z).toBeCloseTo(0.4);
    expect(projected().left).toBeCloseTo(32);
  });

  it.each(["收起", "停靠", "不重叠", "空白"] as const)("%s 时保持常规全图适配", mode => {
    const { editor, host, assistant, measure, setCamera, zoomToBounds } = workspace();
    if (mode === "收起") assistant.open = false;
    if (mode === "停靠") host.dataset.assistantWindow = "docked";
    if (mode === "不重叠") measure.mockReturnValue(new DOMRect(800, 700, 400, 440));
    if (mode === "空白") editor.getCurrentPageShapes = () => [];
    initializeCanvasView(editor, null, false);
    expect(zoomToBounds).toHaveBeenCalledTimes(mode === "空白" ? 0 : 1);
    expect(setCamera).not.toHaveBeenCalled();
  });

  it("个人视野优先，已有会话与手动查看全图都不自动避让", () => {
    const { editor, setCamera, zoomToBounds, measure } = workspace();
    const personal = { x: -70, y: 200, z: 1.5 };
    initializeCanvasView(editor, personal, true);
    expect(setCamera).toHaveBeenCalledExactlyOnceWith(personal);
    initializeCanvasView(editor, null, true);
    expect(zoomToBounds).not.toHaveBeenCalled();
    fitCanvasContents(editor);
    expect(zoomToBounds).toHaveBeenCalledOnce();
    expect(setCamera).toHaveBeenCalledOnce();
    expect(measure).not.toHaveBeenCalled();
  });
});
