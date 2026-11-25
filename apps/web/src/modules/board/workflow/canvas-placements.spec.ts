import { describe, expect, it } from "vitest";
import type { Editor, TLShape } from "tldraw";
import type { WorkflowGraph } from "./workflow-api";
import {
  centerCameraForViewport,
  placementNodeId,
  readCanvasCamera,
  selectedMaterialShapes,
  visibleGeneratedFilePlacements,
} from "./canvas-placements";

describe("explicit canvas placements", () => {
  it("indexes only visible copies of the exact current result, including creation nodes and typed media IDs", () => {
    const nodes = [
      { id: "past", kind: "asset", type: "candidate", payload: { assetId: "past-file", canvasCreationId: "same-creation" } },
      { id: "current", kind: "asset", type: "candidate", payload: { assetId: "result", canvasCreationId: "same-creation" } },
      { id: "clip", kind: "asset", type: "media", payload: { mediaId: "result" } },
    ];
    const shapes = [
      { id: "creation", type: "fashion-creation", props: { creationId: "same-creation" }, meta: { canvasNodeId: "current" } },
      { id: "copy", type: "fashion-image", props: { assetId: "result" }, meta: { canvasNodeId: "current" } },
      { id: "hidden", type: "fashion-image", props: { assetId: "past-file" }, meta: { canvasNodeId: "past" } },
      { id: "syncing", type: "fashion-image", props: { assetId: "result" }, meta: { canvasNodeId: "past" } },
      { id: "media", type: "fashion-media", props: { mediaId: "result" }, meta: { canvasNodeId: "clip" } },
    ];
    const editor = { getCurrentPageShapes: () => shapes, isShapeHidden: (shape: { id: string }) => shape.id === "hidden" } as unknown as Editor;
    const placements = visibleGeneratedFilePlacements(editor, { nodes } as unknown as WorkflowGraph);
    expect([...placements.keys()]).toEqual(["asset:result", "runway:result"]);
    expect(placements.get("asset:result")?.map(shape => shape.id)).toEqual(["creation", "copy"]);
    expect(placements.get("runway:result")?.map(shape => shape.id)).toEqual(["media"]);
  });
  it("expands nested containers, deduplicates children and tolerates stale selection or a cycle", () => {
    const records = [
      { id: "frame", type: "frame" },
      { id: "group", type: "group" },
      { id: "legacy-frame", type: "fashion-frame" },
      { id: "image", type: "fashion-image" },
      { id: "text", type: "text" },
    ];
    const children: Record<string, string[]> = {
      frame: ["group", "legacy-frame"],
      group: ["image", "frame"],
      "legacy-frame": ["text", "image"],
    };
    const editor = {
      getSelectedShapeIds: () => ["frame", "image", "missing"],
      getShape: (id: string) => records.find((record) => record.id === id),
      isShapeHidden: () => false,
      getSortedChildIdsForParent: (id: string) => children[id] ?? [],
    } as unknown as Editor;
    expect(selectedMaterialShapes(editor).map((shape) => shape.id)).toEqual([
      "image",
      "text",
    ]);
  });

  it("explicit container references skip hidden children and whole hidden subtrees", () => {
    const shapes = ["frame", "image", "hidden-image", "hidden-group", "nested"].map(id => ({ id, type: id === "frame" ? "frame" : id === "hidden-group" ? "group" : "fashion-image" }));
    const children: Record<string, string[]> = { frame: ["image", "hidden-image", "hidden-group"], "hidden-group": ["nested"] };
    const editor = { getSelectedShapeIds: () => ["frame", "hidden-image"],
      getShape: (id: string) => shapes.find(shape => shape.id === id),
      isShapeHidden: (shape: { id: string }) => shape.id.startsWith("hidden-"),
      getSortedChildIdsForParent: (id: string) => children[id] ?? [] } as unknown as Editor;
    expect(selectedMaterialShapes(editor).map(shape => shape.id)).toEqual(["image"]);
  });

  it("binds a copied placement only to a real material in this project", () => {
    const graph: WorkflowGraph = {
      projectId: "project",
      revision: 0,
      layoutRevision: 0,

      edges: [],
      nodes: ["asset", "tool"].map((kind) => ({
        id: kind,
        kind: kind as "asset" | "tool",
        type: kind === "asset" ? "reference_image" : "generate_design",
        title: kind,
        payload: {},
        status: "ready",
        x: 0,
        y: 0,
        createdAt: "2026-11-05T00:00:00.000Z",
        updatedAt: "2026-11-05T00:00:00.000Z",
      })),
    };
    const shape = {
      id: "copy",
      meta: { canvasNodeId: "asset" },
    } as unknown as TLShape;
    expect(placementNodeId(shape, new Map(), graph)).toBe("asset");
    expect(
      placementNodeId(shape, new Map([["copy", "tool"]]), graph),
    ).toBeNull();
    expect(
      placementNodeId(
        { ...shape, meta: { canvasNodeId: "other-project" } },
        new Map(),
        graph,
      ),
    ).toBeNull();
  });
});

describe("personal canvas viewport", () => {
  it("keeps the same page center and zoom when the assistant or viewport changes size", () => {
    const before = { w: 1000, h: 800 };
    const after = { w: 390, h: 600 };
    const camera = { x: 120, y: -30, z: 2 };
    const result = centerCameraForViewport(camera, before, after);
    expect(after.w / (2 * result.z) - result.x).toBe(
      before.w / (2 * camera.z) - camera.x,
    );
    expect(after.h / (2 * result.z) - result.y).toBe(
      before.h / (2 * camera.z) - camera.y,
    );
    expect(result.z).toBe(camera.z);
    expect(centerCameraForViewport(result, after, before)).toEqual(camera);
    expect(centerCameraForViewport(camera, before, { w: 1, h: 1 })).toEqual(
      camera,
    );
  });

  it("restores older preferences, adapts saved dimensions, and ignores corrupt camera values", () => {
    expect(readCanvasCamera({ x: 5, y: 10, z: 1 })).toEqual({
      x: 5,
      y: 10,
      z: 1,
    });
    expect(
      readCanvasCamera(
        { x: 5, y: 10, z: 1, w: 1000, h: 800 },
        { w: 400, h: 600 },
      ),
    ).toEqual({ x: -295, y: -90, z: 1 });
    for (const value of [
      null,
      [],
      {},
      { x: 0, y: 0, z: 0 },
      { x: Infinity, y: 0, z: 1 },
      { x: 0, y: NaN, z: 1 },
      { x: 0, y: 0, z: 100 },
      { x: "0", y: 0, z: 1 },
    ])
      expect(readCanvasCamera(value)).toBeNull();
  });
});
