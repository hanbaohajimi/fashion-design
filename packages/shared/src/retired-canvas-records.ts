import { withoutMaterialPurpose } from "./material-purpose";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
type Material = { id: string; type?: string };

export function isRetiredTrendPayload(payload: JsonObject): boolean {
  return typeof payload.trendItemId === "string" ||
    payload.documentType === "research_report" ||
    payload.researchRole === "moodboard" ||
    payload.researchRole === "moodboard_color" ||
    object(payload.resource).kind === "trend";
}

export function isRetiredTrendShape(value: unknown): boolean {
  const record = object(value);
  if (record.typeName !== "shape") return false;
  const props = object(record.props);
  return String(record.id).startsWith("shape:trend-") ||
    isRetiredTrendPayload(object(record.meta)) ||
    isRetiredTrendPayload(props) ||
    (record.type === "fashion-creation" && props.module === "trends") ||
    (typeof props.url === "string" && props.url.startsWith("/api/boards/trend-assets/"));
}

/** Discard retired objects from saved layouts and browser drafts. */
export function sanitizeCanvasRecords(
  snapshot: JsonObject,
  materials: readonly Material[] = [],
  bindings: readonly { shapeId: string; nodeId: string; removed?: boolean }[] = [],
) {
  const nodes = new Set(materials.map(node => node.id));
  const retiredNodes = new Set(materials
    .filter(node => node.type === "constraint" || node.type === "evaluation")
    .map(node => node.id));
  const removedShapeIds = new Set(
    bindings.filter(binding => retiredNodes.has(binding.nodeId) || (binding.removed && !nodes.has(binding.nodeId))).map(binding => binding.shapeId),
  );
  const cleanRecord = (value: unknown): unknown => {
    const record = object(value);
    if (record.typeName !== "shape") return value;
    const id = String(record.id);
    const nodeId = object(record.meta).canvasNodeId;
    if (removedShapeIds.has(id) || (typeof nodeId === "string" && retiredNodes.has(nodeId)) ||
        isRetiredTrendShape(record) || ["note", "fashion-note", "fashion-connector"].includes(String(record.type))) {
      removedShapeIds.add(id);
      return null;
    }
    if (record.type === "fashion-image") {
      return { ...record, props: { ...withoutMaterialPurpose(object(record.props)), role: "reference" } };
    }
    return value;
  };
  const stores = [object(object(snapshot.document).store), object(snapshot.store)];
  const cleaned = stores.map(store => Object.fromEntries(Object.entries(store).map(([id, value]) => [id, cleanRecord(value)]).filter(([, value]) => value !== null)));
  const legacy = Array.isArray(snapshot.legacyRecords) ? snapshot.legacyRecords.map(cleanRecord).filter(record => record !== null) : undefined;
  const keepsBinding = (value: unknown) => {
    const record = object(value);
    return record.typeName !== "binding" || !removedShapeIds.has(String(record.fromId)) && !removedShapeIds.has(String(record.toId));
  };
  const removeBindings = (store: JsonObject) => Object.fromEntries(Object.entries(store).filter(([, value]) => keepsBinding(value)));
  const next: JsonObject = { ...snapshot,
    ...(snapshot.document ? { document: { ...object(snapshot.document), store: removeBindings(cleaned[0] ?? {}) } } : {}),
    ...(snapshot.store ? { store: removeBindings(cleaned[1] ?? {}) } : {}),
    ...(legacy ? { legacyRecords: legacy.filter(keepsBinding) } : {}),
  };
  return { snapshot: next, removedShapeIds: [...removedShapeIds], retiredNodeIds: retiredNodes };
}
