import { describe, expect, it } from "vitest";
import { emptyCanvasCreationDraft } from "@fashion/shared";
import { creationConnectionLines, creationOverlayLayout, emptyCreationPosition } from "./creation-layout";

describe("创作界面定位", () => {
  it("边缘素材的工具和输入框保持在手机可视范围", () => {
    for (const x of [-500, 0, 350, 1500]) {
      const layout = creationOverlayLayout({ x, y: 600, w: 400, h: 500 }, { w: 390, h: 844 });
      expect(layout.x).toBeGreaterThanOrEqual(20); expect(layout.x + layout.width).toBeLessThanOrEqual(370);
      expect(layout.composerY).toBeLessThan(650); expect(layout.compact).toBe(true);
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
