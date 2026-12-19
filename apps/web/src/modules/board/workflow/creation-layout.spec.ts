import { describe, expect, it } from "vitest";
import { emptyCanvasCreationDraft } from "@fashion/shared";
import { creationConnectionLines, creationOverlayLayout, emptyCreationPosition, fitComposerBesideAssistant } from "./creation-layout";

describe("创作界面定位", () => {
  it("紧凑视口为文本和视频工具保留显示区域", () => {
    for (const x of [-500, 0, 350, 1500]) {
      const layout = creationOverlayLayout({ x, y: 600, w: 400, h: 500 }, { w: 390, h: 844 });
      expect(layout.x).toBeGreaterThanOrEqual(20); expect(layout.x + layout.width).toBeLessThanOrEqual(370);
      expect(layout.composerY).toBeLessThan(650); expect(layout.compact).toBe(true);
    }
  });
  it("图片创作框在常规与紧凑视口中始终对齐图片底边和中心", () => {
    for (const viewport of [{ w: 1440, h: 900 }, { w: 820, h: 560 }]) {
      for (const rect of [
        { x: -500, y: -420, w: 400, h: 350 },
        { x: 320, y: 220, w: 400, h: 350 },
        { x: viewport.w - 100, y: viewport.h - 130, w: 400, h: 350 },
      ]) {
        const { imageComposer, width } = creationOverlayLayout(rect, viewport);
        expect(imageComposer.left + width / 2).toBe(rect.x + rect.w / 2);
        expect(imageComposer.top - (rect.y + rect.h)).toBe(16);
      }
    }
  });
  it("浮窗在任意一侧时对称收窄图片创作框，保留 16px 间距", () => {
    const panel = { x: 396, y: 159, w: 660, h: 233 };
    const assistant = { x: 1015, y: 244, w: 400, h: 640 };
    expect(fitComposerBesideAssistant(panel, assistant, false)).toEqual({ left: 453, width: 546 });
    expect(fitComposerBesideAssistant(panel, { ...assistant, x: 37 }, false)).toEqual({ left: 453, width: 546 });
  });
  it("展开后在助手左右选择可用空间更大的一侧", () => {
    const panel = { x: 20, y: 80, w: 1400, h: 724 };
    const assistant = { x: 1015, y: 244, w: 400, h: 640 };
    expect(fitComposerBesideAssistant(panel, assistant, true)).toEqual({ left: 20, width: 979 });
    expect(fitComposerBesideAssistant(panel, { ...assistant, x: 25 }, true)).toEqual({ left: 441, width: 979 });
  });
  it("窄窗口在被遮挡的一侧留白，保留可操作宽度且不移动创作框中心", () => {
    const panel = { x: 178, y: 536, w: 660, h: 233 };
    const assistant = { x: 600, y: 176, w: 400, h: 640 };
    expect(fitComposerBesideAssistant(panel, assistant, false)).toEqual({
      left: 204, width: 608, "--composer-inset-right": "228px",
    });
    expect(fitComposerBesideAssistant(panel, { ...assistant, x: 16 }, false)).toEqual({
      left: 204, width: 608, "--composer-inset-left": "228px",
    });
  });
  it("没有遮挡或宽度不足时保留原布置，不把控件压缩到不可用", () => {
    const panel = { x: 396, y: 159, w: 660, h: 233 };
    const assistant = { x: 1015, y: 244, w: 400, h: 640 };
    for (const rect of [{ ...assistant, w: 0 }, { ...assistant, y: 392 }, { ...assistant, x: 1056 }, { ...assistant, x: 610 }]) {
      expect(fitComposerBesideAssistant(panel, rect, false)).toBeNull();
    }
  });
  it("新增目标避开已有素材，不调整原来的布局", () => {
    const shapes = [{ x: 0, y: 0, w: 340, h: 440 }, { x: 420, y: 0, w: 340, h: 440 }];
    const before = structuredClone(shapes), result = emptyCreationPosition(shapes, { x: 0, y: 0 });
    expect(result.x).toBeGreaterThanOrEqual(800); expect(shapes).toEqual(before);
  });
});

it("同一素材多处摆放时连接首个可见来源，旧图保留每个目标摆放且合并重复来源", () => {
  const place = (id: string, nodeId: string, creationId = "", x = 0) => ({
    id, nodeId, creationId, rect: { x, y: 0, w: 300, h: 400 },
  });
  const source = place("first", "fabric", "", 20);
  const target = place("creation", "output", "design", 550);
  const legacy = place("look-1", "look", "", 1200);
  const copy = place("look-2", "look", "", 1750);
  const draft = emptyCanvasCreationDraft();
  const lines = creationConnectionLines(
    [source, place("second", "fabric", "", 5000), target, legacy, copy],
    [{ id: "design", draft }],
    { design: { ...draft, inputs: [{ id: "input", nodeId: "fabric" }, { id: "hidden", creationId: "off-page" }] } },
    [
      { sourceNodeId: "fabric", targetNodeId: "tool" },
      { sourceNodeId: "fabric", targetNodeId: "other-tool" },
      { sourceNodeId: "tool", targetNodeId: "look" },
      { sourceNodeId: "other-tool", targetNodeId: "look" },
      { sourceNodeId: "hidden-asset", targetNodeId: "tool" },
    ],
  );
  expect(lines).toEqual([
    { id: "design:input", from: source.rect, to: target.rect, draft: true },
    { id: "legacy:fabric:look-1", from: source.rect, to: legacy.rect, draft: false },
    { id: "legacy:fabric:look-2", from: source.rect, to: copy.rect, draft: false },
  ]);
});
