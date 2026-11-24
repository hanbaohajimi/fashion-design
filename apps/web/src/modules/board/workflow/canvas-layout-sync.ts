import { isEqual, loadSnapshot, type Editor, type TLRecord, type TLStoreSnapshot } from "tldraw";
import type { CanvasDocumentView, CanvasSave } from "@fashion/shared";
import { CanvasApiError } from "./canvas-api";

type Snapshot = Record<string, unknown>;
type Records = TLStoreSnapshot["store"];

export function canvasLayout(snapshot: Snapshot): TLStoreSnapshot | undefined {
  if (snapshot.document) return snapshot.document as TLStoreSnapshot;
  if (snapshot.store) return { store: snapshot.store, schema: snapshot.schema } as TLStoreSnapshot;
  return undefined;
}

export function canvasLayoutConflict(): never {
  throw new CanvasApiError("白板同时发生了无法自动合并的修改，本机草稿已保留，请核对后重新载入", 409);
}

/** Apply remote edits to independent records. Concurrent hierarchy changes need explicit resolution. */
function rebaseCanvasRecords(base: Records, local: Records, remote: Records, documentTypes: ReadonlySet<TLRecord["typeName"]>): TLRecord[] {
  const updates: TLRecord[] = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(remote)])) {
    const id = key as TLRecord["id"];
    const before = base[id];
    const after = remote[id];
    const current = local[id];
    const record = after ?? before;
    if (!record || !documentTypes.has(record.typeName)) continue;
    if (isEqual(before, after) || isEqual(current, after)) continue;
    if (!after || (before?.typeName === "shape" && after.typeName === "shape" && before.parentId !== after.parentId))
      canvasLayoutConflict();
    if (isEqual(current, before)) {
      updates.push(after);
      continue;
    }
    // Material projection may have refreshed the props while another window moved the placement.
    if (before?.typeName === "shape" && current?.typeName === "shape" && after.typeName === "shape" &&
      current.type === before.type && current.parentId === before.parentId &&
      (current.x === before.x && current.y === before.y || current.x === after.x && current.y === after.y) &&
      isEqual({ ...before, x: after.x, y: after.y }, after)) {
      updates.push({ ...current, x: after.x, y: after.y });
      continue;
    }
    canvasLayoutConflict();
  }
  const added = new Set(updates.map(record => record.id));
  const available = (id: TLRecord["id"]) => Boolean(local[id]) || added.has(id);
  for (const record of updates) {
    if (record.typeName === "shape" && !available(record.parentId)) canvasLayoutConflict();
    if (record.typeName === "binding" && (!available(record.fromId) || !available(record.toId))) canvasLayoutConflict();
  }
  return updates;
}

export function applyCanvasLayout(editor: Editor, previous: TLStoreSnapshot | undefined, next: TLStoreSnapshot, dirty: boolean) {
  if (!dirty) {
    // tldraw also accepts older stores containing session records and filters them by scope.
    editor.store.mergeRemoteChanges(() => loadSnapshot(editor.store, next));
    return;
  }
  const current = editor.store.getStoreSnapshot();
  const migrate = (snapshot: TLStoreSnapshot) => isEqual(snapshot.schema, current.schema)
    ? snapshot.store : editor.store.migrateSnapshot(snapshot).store;
  const updates = rebaseCanvasRecords(previous ? migrate(previous) : {}, current.store, migrate(next), editor.store.scopedTypes.document);
  if (updates.length) editor.store.mergeRemoteChanges(() => editor.store.put(updates));
}

export function captureCanvasBindings(records: Records, placements: ReadonlyMap<string, string>, base: CanvasDocumentView): CanvasSave["bindings"] {
  const result: CanvasSave["bindings"] = [];
  for (const shape of Object.values(records)) {
    if (shape.typeName !== "shape" || shape.type === "fashion-creation") continue;
    const nodeId = placements.get(shape.id) ?? shape.meta.canvasNodeId;
    if (typeof nodeId === "string" && nodeId) result.push({ shapeId: shape.id, nodeId });
  }
  // Commands and workers can reserve a binding before the graph or shape arrives.
  // Only placements never present in either layout are eligible for this carry-over.
  const original = canvasLayout(base.snapshot)?.store;
  for (const { shapeId, nodeId, removed } of base.bindings) {
    const id = shapeId as TLRecord["id"];
    if (!removed && !placements.has(shapeId) && !records[id] && !original?.[id])
      result.push({ shapeId, nodeId });
  }
  return result;
}
