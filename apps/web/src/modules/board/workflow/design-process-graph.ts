import type { DesignProcessView, DesignSourceSnapshot } from "@fashion/shared";
import { WORKFLOW_TOOL_CATALOG } from "@fashion/shared";

interface ProcessImage {
  readonly url: string;
  readonly thumbnail: string;
  readonly versionId?: string;
}

interface ProcessNode {
  readonly id: string;
  readonly kind: "source" | "operation" | "image" | "group";
  readonly title: string;
  readonly detail?: string | undefined;
  readonly colors?: readonly string[] | undefined;
  readonly image?: ProcessImage | undefined;
}

interface ProcessEdge {
  readonly from: string;
  readonly to: string;
  readonly grouped?: boolean;
}

export type PlacedProcessNode = ProcessNode & {
  readonly x: number;
  readonly y: number;
  readonly height: number;
};

const operationNames: Readonly<Record<string, string>> = {
  t2i: "生成设计",
  i2i: "设计变体",
  inpaint: "局部重绘",
  imported: "导入素材",
  generated: "生成设计",
  variation: "设计变体",
  restore: "恢复已有结果",
  restore_version: "恢复已有结果",
  transform: "调整图片",
  upscale: "高清放大",
  adjust: "色彩与明暗",
  orient: "旋转与翻转",
  resize: "调整尺寸",
  crop: "裁剪",
  outpaint: "扩展画面",
  remove_background: "移除背景",
};

export const processNodeWidth = 168;
const imageNodeId = (id: string) => `image:${id}`;
const mediaBase = (resource: string, id: string) => `/api/${resource}/${encodeURIComponent(id)}`;

function snapshotImage(source: DesignSourceSnapshot): ProcessImage | undefined {
  if (source.assetId) {
    const base = mediaBase("design-assets", source.assetId);
    return { url: `${base}/content`, thumbnail: `${base}/thumbnail` };
  }
  if (source.fileAssetId) {
    const base = mediaBase("files", source.fileAssetId);
    return { url: `${base}/content`, thumbnail: `${base}/thumbnail/256` };
  }
  if (source.fabricId) {
    const url = `${mediaBase("fabrics", source.fabricId)}/image`;
    return { url, thumbnail: url };
  }
  return undefined;
}

export function buildDesignProcess(view: DesignProcessView, title: string, titles: ReadonlyMap<string, string>) {
  const nodes = new Map<string, ProcessNode>();
  const edges = new Map<string, ProcessEdge>();
  const versions = new Set(view.versions.map((asset) => asset.id));
  const availableImages = new Set([...versions, ...view.steps.flatMap((step) => step.outputs.map((asset) => asset.id))]);
  const referenceTitles = new Map(view.steps.flatMap((step) => step.sources.flatMap((source) =>
    source.assetId && source.title ? [[source.assetId, source.title] as const] : [],
  )));
  const currentId = imageNodeId(view.assetId);
  const stepIds = new Set(view.steps.map((step) => step.id));
  const groups = new Map<string, string[]>();
  let versionNumber = 0;

  const connect = (from: string, to: string, grouped = false) => {
    if (from !== to) edges.set(JSON.stringify([from, to]), { from, to, grouped });
  };
  const addImage = (id: string) => {
    const key = imageNodeId(id);
    if (nodes.has(key)) return key;
    const version = versions.has(id);
    if (version) versionNumber += 1;
    const base = mediaBase("design-assets", id);
    const imageTitle = version ? titles.get(id) || `设计图 ${versionNumber}` : referenceTitles.get(id) || "参考图片";
    nodes.set(key, {
      id: key,
      kind: "image",
      title: id === view.assetId ? title : imageTitle,
      image: {
        url: `${base}/content`,
        thumbnail: `${base}/thumbnail`,
        ...(version ? { versionId: id } : {}),
      },
    });
    return key;
  };

  for (const step of view.steps) {
    const stepId = `step:${step.id}`;
    const label = operationNames[step.tool] ?? WORKFLOW_TOOL_CATALOG.find((tool) => tool.key === step.tool)?.name ?? "设计操作";
    nodes.set(stepId, {
      id: stepId,
      kind: "operation",
      title: label,
      detail: step.snapshotAvailable ? step.intent : "操作详情记录不完整",
    });
    if (step.creationId) {
      const runs = groups.get(step.creationId) ?? [];
      runs.push(stepId);
      groups.set(step.creationId, runs);
    }
    for (const source of step.sources) {
      if (source.assetId && availableImages.has(source.assetId)) {
        connect(addImage(source.assetId), stepId);
      } else {
        const producer = step.textOrigins?.find((origin) => origin.elementId === source.elementId)?.stepId;
        const sourceId = `source:${JSON.stringify([producer, source.elementId, source.assetId, source.fileAssetId, source.fabricId, source.title, source.text, source.colors])}`;
        nodes.set(sourceId, {
          id: sourceId,
          kind: "source",
          title: source.title || "参考素材",
          detail: source.text,
          colors: source.colors,
          image: snapshotImage(source),
        });
        if (producer && producer !== step.id && stepIds.has(producer)) connect(`step:${producer}`, sourceId);
        connect(sourceId, stepId);
      }
    }

    const parents = new Set(step.outputs.map((output) => output.parentAssetId));
    if (parents.size === 1) {
      const parent = step.outputs[0]?.parentAssetId;
      if (parent && availableImages.has(parent)) connect(addImage(parent), stepId);
    }
    for (const output of step.outputs) connect(stepId, addImage(output.id));
  }
  for (const version of view.versions) addImage(version.id);
  addImage(view.assetId);

  for (const [id, runs] of groups) {
    if (runs.length < 2) continue;
    const groupId = `creation:${id}`;
    nodes.set(groupId, { id: groupId, kind: "group", title: "同一创作", detail: `${runs.length} 次出图` });
    for (const run of runs) connect(groupId, run, true);
  }

  const incoming = new Map<string, ProcessEdge[]>();
  const outgoing = new Map<string, ProcessEdge[]>();
  for (const edge of edges.values()) {
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge]);
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  }
  const highlighted = new Set([currentId]);
  const ancestors = [currentId];
  for (const id of ancestors) {
    for (const edge of incoming.get(id) ?? []) {
      if (edge.grouped || highlighted.has(edge.from)) continue;
      highlighted.add(edge.from);
      ancestors.push(edge.from);
    }
  }

  const degree = new Map([...nodes.keys()].map((id) => [id, incoming.get(id)?.length ?? 0]));
  const ready = [...nodes.keys()].filter((id) => degree.get(id) === 0);
  const ranks = new Map<string, number>();
  for (const id of ready) {
    for (const edge of outgoing.get(id) ?? []) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to) ?? 0, (ranks.get(id) ?? 0) + 1));
      const remaining = (degree.get(edge.to) ?? 1) - 1;
      degree.set(edge.to, remaining);
      if (remaining === 0) ready.push(edge.to);
    }
  }

  const columns: ProcessNode[][] = [];
  for (const node of nodes.values()) (columns[ranks.get(node.id) ?? 0] ??= []).push(node);
  const measure = (node: ProcessNode) => node.image ? 158 : node.detail || node.colors?.length ? 86 : 56;
  const gap = 28;
  const heights = columns.map((column) => column.reduce((sum, node) => sum + measure(node), 0) + (column.length - 1) * gap);
  const height = Math.max(...heights);
  const placed = new Map<string, PlacedProcessNode>();
  const lane = (node: ProcessNode) => {
    const parents = (incoming.get(node.id) ?? []).flatMap((edge) => {
      const parent = placed.get(edge.from);
      return parent && !edge.grouped ? [parent.y + parent.height / 2] : [];
    });
    return parents.length ? parents.reduce((sum, y) => sum + y, 0) / parents.length : height / 2;
  };
  columns.forEach((column, index) => {
    column.sort((a, b) => lane(a) - lane(b));
    let y = (height - (heights[index] ?? 0)) / 2;
    for (const node of column) {
      const nodeHeight = measure(node);
      placed.set(node.id, { ...node, x: index * (processNodeWidth + 76), y, height: nodeHeight });
      y += nodeHeight + gap;
    }
  });

  return {
    currentId,
    highlighted,
    nodes: placed,
    edges: [...edges.values()],
    width: (columns.length - 1) * (processNodeWidth + 76) + processNodeWidth,
    height,
    incomplete: view.incomplete || ready.length !== nodes.size,
  };
}
