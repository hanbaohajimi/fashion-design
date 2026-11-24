import { describe, expect, it } from "vitest";
import { sanitizeCanvasRecords } from "@fashion/shared";

const note = (id: string, meta = {}) => ({ id, typeName: "shape", type: "fashion-note", x: 20, y: 30, props: { w: 280, h: 220, text: "旧便签内容" }, meta });
describe("便签退役", () => {
  it("删除旧便签与其绑定，不改变图片、视野或原快照", () => {
    const snapshot = { document: { store: { note: note("note"), image: { id: "image", typeName: "shape", type: "fashion-image", props: { role: "reference" }, x: 60 }, link: { id: "link", typeName: "binding", fromId: "image", toId: "note" } } }, session: { camera: { x: 9, y: 10, z: .7 } } };
    const result = sanitizeCanvasRecords(snapshot);
    expect(result.removedShapeIds).toEqual(["note"]);
    expect(result.snapshot).toEqual({ document: { store: { image: snapshot.document.store.image } }, session: snapshot.session });
    expect(snapshot.document.store.note.props.text).toBe("旧便签内容");
  });
  it("已经绑定的旧便签仍从布局移除", () => {
    const result = sanitizeCanvasRecords({ store: { old: note("old") } }, [{ id: "material" }], [{ shapeId: "old", nodeId: "material" }]);
    expect(result.snapshot).toEqual({ store: {} });
    expect(result.removedShapeIds).toEqual(["old"]);
  });
  it("过时缓存里的已退役文字也不会恢复，其他新文本保持可用", () => {
    const text = { id: "new", typeName: "shape", type: "fashion-text", props: { text: "新内容" } };
    const result = sanitizeCanvasRecords({ legacyRecords: [note("old", { canvasNodeId: "deleted" }), text] }, [{ id: "deleted" }]);
    expect(result.snapshot.legacyRecords).toEqual([text]);
  });
});

it("恢复浏览器草稿时忽略退役趋势对象和关联线，保留普通项目素材", () => {
  const fabric = { id: "shape:fabric", typeName: "shape", type: "fashion-image", props: { role: "reference" } };
  const report = { id: "shape:report", typeName: "shape", type: "fashion-text" };
  const creation = { id: "shape:creation", typeName: "shape", type: "fashion-creation", props: { module: "trends" } };
  const swatch = { id: "shape:trend-1-swatch", typeName: "shape", type: "fashion-swatch" };
  const link = { id: "binding:report", typeName: "binding", fromId: fabric.id, toId: report.id };
  const result = sanitizeCanvasRecords(
    { store: { fabric, report, creation }, legacyRecords: [swatch, link] },
    [{ id: "fabric" }],
    [
      { shapeId: fabric.id, nodeId: "fabric" },
      { shapeId: report.id, nodeId: "retired-report", removed: true },
    ],
  );

  expect(result.snapshot).toEqual({ store: { fabric }, legacyRecords: [] });
});

it("根据节点身份清理旧约束及评价的摆放和连线，保留同名的用户文字", () => {
  const text = (id: string, nodeId: string) => ({
    id, typeName: "shape", type: "fashion-text", meta: { canvasNodeId: nodeId },
    props: { title: "设计约束", text: "设计约束" },
  });
  const old = text("old-shape", "old-node");
  const copy = text("old-copy", "old-node");
  const current = text("current-shape", "current-node");
  const edge = { typeName: "binding", fromId: copy.id, toId: current.id };
  const snapshot = { document: { store: { old, current, edge } }, legacyRecords: [copy, current] };
  const cleaned = sanitizeCanvasRecords(snapshot,
    [{ id: "old-node", type: "constraint" }, { id: "old-review", type: "evaluation" }, { id: "current-node", type: "reference_text" }],
    [{ shapeId: old.id, nodeId: "old-node" }, { shapeId: "reserved", nodeId: "old-review" }],
  );
  expect(cleaned.snapshot).toEqual({ document: { store: { current } }, legacyRecords: [current] });
  expect(new Set(cleaned.removedShapeIds)).toEqual(new Set([old.id, copy.id, "reserved"]));
  expect(snapshot.document.store.old.props.text).toBe("设计约束");
});
