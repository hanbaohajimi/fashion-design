
/** A prompt projection deliberately never serializes arbitrary node payloads. */
export interface ContextGraphNode {
  readonly id: string;
  readonly kind: string;
  readonly type: string;
  readonly title: string;
  readonly status: string;
  readonly payload: unknown;
}
export interface ContextGraphEdge {
  readonly id: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly sourcePort: string;
  readonly targetPort: string;
}
export interface ContextGraph {
  readonly projectId: string;
  readonly revision: number;
  readonly nodes: readonly ContextGraphNode[];
  readonly edges: readonly ContextGraphEdge[];
}

export function contextObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function contextText(value: unknown, limit = 2_000): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}
export function safeContextText(value: unknown, limit = 2_000): string {
  return contextText(value, limit).replace(/(?:https?:\/\/|s3:\/\/|data:image\/)[^\s"<>]+/giu, "[图片地址已省略]");
}
/** Only scalar values count as quotes; JSON keys and serialization escapes are not evidence. */
export function contextContainsQuote(value: unknown, quote: string): boolean {
  if (typeof value === "string") return value.includes(quote);
  if (typeof value === "number" || typeof value === "boolean") return String(value) === quote;
  if (Array.isArray(value)) return value.some((item) => contextContainsQuote(item, quote));
  return value !== null && typeof value === "object" && Object.values(value).some((item) => contextContainsQuote(item, quote));
}

const scalarKeys = ["prompt", "negativePrompt", "taskType", "width", "height", "quality", "count", "outputFormat", "background"] as const;
export function projectParameters(value: unknown) {
  const source = contextObject(value);
  const result: Record<string, unknown> = {};
  for (const key of scalarKeys) {
    const field = source[key];
    if (typeof field === "string") result[key] = safeContextText(field, key.endsWith("Prompt") || key === "prompt" ? 4_000 : 80);
    else if (typeof field === "number" && Number.isFinite(field) || typeof field === "boolean") result[key] = field as number | boolean;
  }
  if (Array.isArray(source.referenceInputs)) result.referenceInputs = source.referenceInputs.slice(0, 16).map((value) => {
    const input = contextObject(value);
    return { nodeId: contextText(input.nodeId, 128) };
  });
  if (source.mask) {
    const mask = contextObject(source.mask);
    result.mask = { ...(typeof mask.assetId === "string" ? { assetId: contextText(mask.assetId, 128) } : {}), ...(typeof mask.fileAssetId === "string" ? { fileAssetId: contextText(mask.fileAssetId, 128) } : {}) };
  }
  if (Array.isArray(source.palette)) result.palette = source.palette.slice(0, 12).map((value) => {
    const color = contextObject(value);
    return { hex: contextText(color.hex, 7), name: safeContextText(color.name, 48) };
  });
  return result;
}

function textList(value: unknown, count: number, length: number): string[] {
  return (Array.isArray(value) ? value : []).map((item) => safeContextText(item, length)).filter(Boolean).slice(0, count);
}

/** Current swatches store named hex values; legacy text palettes remain readable in order. */
function projectColors(value: unknown): (string | { hex: string; name: string })[] {
  return (Array.isArray(value) ? value : []).slice(0, 24).flatMap((item): (string | { hex: string; name: string })[] => {
    if (typeof item === "string") { const text = safeContextText(item, 40); return text ? [text] : []; }
    const color = contextObject(item);
    const hex = contextText(color.hex, 40);
    return /^#[\da-f]{6}$/iu.test(hex) ? [{ hex, name: safeContextText(color.name, 48) }] : [];
  });
}
export function stringIds(value: unknown): string[] {
  return [...new Set((Array.isArray(value) ? value : []).map((item) => contextText(item, 128)).filter(Boolean))].slice(0, 100);
}

export function projectNode(node: ContextGraphNode, detailed: boolean) {
  const payload = contextObject(node.payload);
  const base = { id: node.id, kind: node.kind, type: node.type, title: safeContextText(node.title, 200), status: node.status };
  if (!detailed) return { ...base, detailIncluded: false as const };
  return {
    ...base, detailIncluded: true as const,
    content: safeContextText(payload.text ?? payload.summary, 2_000),
    assetId: contextText(payload.assetId, 128) || null,
    fileAssetId: contextText(payload.fileAssetId, 128) || null,
    fabricId: contextText(payload.fabricId, 128) || null,
    color: contextText(payload.color, 40), colors: projectColors(payload.colors),
    tags: textList(payload.tags ?? payload.fabricTags, 30, 120),
    rationale: safeContextText(payload.rationale, 800),
    ...(node.kind === "tool" ? { parameters: projectParameters(payload.params), toolVersion: contextText(payload.toolVersion, 40) } : {}),
  };
}

/** Separate upstream/downstream traversals avoid merging sibling branches through a shared parent. */
export function relatedNodeIds(graph: ContextGraph, focus: readonly string[]): Set<string> {
  const result = new Set(focus);
  for (const direction of ["upstream", "downstream"] as const) {
    const seen = new Set(focus);
    const pending = [...focus];
    while (pending.length) {
      const id = pending.pop();
      for (const edge of graph.edges) {
        const next = direction === "upstream"
          ? edge.targetNodeId === id ? edge.sourceNodeId : null
          : edge.sourceNodeId === id ? edge.targetNodeId : null;
        if (next && !seen.has(next)) { seen.add(next); result.add(next); pending.push(next); }
      }
    }
  }
  return result;
}

export function graphTrajectory(graph: ContextGraph) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const tools = graph.nodes.filter((node) => node.kind === "tool");
  const roots = graph.nodes.filter((node) => !graph.edges.some((edge) => edge.targetNodeId === node.id)).map((node) => node.id);
  return {
    roots,
    branches: tools.map((tool) => {
      const inputs = graph.edges.filter((edge) => edge.targetNodeId === tool.id).map((edge) => ({ nodeId: edge.sourceNodeId, port: edge.targetPort }));
      const outputs = graph.edges.filter((edge) => edge.sourceNodeId === tool.id).map((edge) => edge.targetNodeId);
      const sourceText = inputs.map((input) => `${safeContextText(byId.get(input.nodeId)?.title, 100) || input.nodeId}[${input.port}]`).join("、") || "尚未连接输入";
      const outputText = outputs.map((id) => safeContextText(byId.get(id)?.title, 100) || id).join("、") || "尚无输出";
      return { toolNodeId: tool.id, tool: tool.type, status: tool.status, inputs, outputNodeIds: outputs, description: `${sourceText} → ${safeContextText(tool.title, 100)}（${tool.status}）→ ${outputText}` };
    }),
  };
}

export function projectAttempt(attempt: { id: string; toolNodeId: string; ordinal: number; status: string; requestSnapshot: unknown; error: string | null; createdAt: Date; nodeVersionId?: string | null; executionId?: string | null }) {
  const snapshot = contextObject(attempt.requestSnapshot);
  const request = contextObject(snapshot.request);
  return {
    id: attempt.id, toolNodeId: attempt.toolNodeId, ordinal: attempt.ordinal, status: attempt.status,
    nodeVersionId: attempt.nodeVersionId ?? (contextText(snapshot.nodeVersionId, 128) || null),
    executionId: attempt.executionId ?? (contextText(snapshot.executionId, 128) || null),
    graphRevision: typeof snapshot.graphRevision === "number" ? snapshot.graphRevision : null,
    inputNodeIds: stringIds(snapshot.inputNodeIds),
    frozenInputs: (Array.isArray(snapshot.inputSnapshot) ? snapshot.inputSnapshot : []).slice(0, 20).map((value) => {
      const input = contextObject(value);
      return projectNode({ id: contextText(input.id, 128), kind: "asset", type: contextText(input.type, 80), title: contextText(input.title, 200), status: "frozen", payload: input.payload }, true);
    }),
    parameters: projectParameters(Object.keys(request).length ? request : snapshot.params),
    model: contextText(snapshot.model, 120), toolVersion: contextText(snapshot.toolVersion, 40),
    error: safeContextText(attempt.error, 500) || null,
    createdAt: attempt.createdAt.toISOString(),
  };
}
