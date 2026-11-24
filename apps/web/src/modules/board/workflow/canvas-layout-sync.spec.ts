import type { CanvasDocumentView } from "@fashion/shared";
import { expect, it } from "vitest";
import { captureCanvasBindings } from "./canvas-layout-sync";

it("保存布局保留尚未投影的服务端摆放，已经删除的实例不会被重新绑定", () => {
  const base: CanvasDocumentView = {
    projectId: "project", canEdit: true, revision: 4, formatVersion: 1, initializedFrom: "workflow",
    snapshot: { store: { "shape:persisted": { typeName: "shape", id: "shape:persisted" } } },
    bindings: [
      { shapeId: "shape:waiting", nodeId: "new", removed: false },
      { shapeId: "shape:persisted", nodeId: "deleted-from-layout", removed: false },
      { shapeId: "shape:projected", nodeId: "deleted-before-first-save", removed: false },
      { shapeId: "shape:removed", nodeId: "removed-elsewhere", removed: true },
    ],
  };
  const seen = new Map([["shape:projected", "deleted-before-first-save"]]);
  expect(captureCanvasBindings({}, seen, base)).toEqual([{ shapeId: "shape:waiting", nodeId: "new" }]);
});
