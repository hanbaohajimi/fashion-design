import type { WorkflowNode } from "./workflow-api";
import { displayNodeTitle, nodeImageUrl } from "./workflow-graph";
import { readCanvasImageDimensions } from "./canvas-image-sizing";
import { referenceLabels, referenceTypeLabel } from "./AssistantReferencePreview";

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();

/** Follow the selected node's own file or design asset. Unknown historic URLs stay on that node. */
export function referenceInspectionUrl(node: WorkflowNode) {
  if (node.type === "media" || node.payload.mediaKind === "video" || node.payload.mediaKind === "audio") return "";
  const direct = clean(node.payload.url);
  const url = !clean(node.payload.imageUrl) && /^(https?:\/\/|\/)/u.test(direct) ? direct : nodeImageUrl(node);
  const path = url.split("?")[0];
  const fileId = clean(node.payload.fileAssetId);
  if (fileId) {
    const file = `/api/files/${encodeURIComponent(fileId)}`;
    const name = clean(node.payload.sourceName) || node.title;
    if ((path === file + "/thumbnail/256" || path === file + "/thumbnail/1024") && !/\.hei[cf]$/iu.test(name)) {
      return file + "/content";
    }
  }
  const id = clean(node.payload.assetId);
  if (id) {
    const asset = `/api/design-assets/${encodeURIComponent(id)}`;
    if (path === asset + "/thumbnail") return asset + "/content";
  }
  return url;
}

function sourceDetails(node: WorkflowNode) {
  const file = clean(node.payload.sourceName);
  const text = clean(node.payload.text);
  if (node.type === "swatch") {
    const colors = Array.isArray(node.payload.colors) ? node.payload.colors.flatMap(entry => {
      if (!entry || typeof entry !== "object") return [];
      const { name, hex } = entry as { name?: unknown; hex?: unknown };
      return [clean(name), clean(hex)].filter(Boolean).join(" ");
    }).filter(Boolean).join("、") : "";
    return colors || clean(node.payload.color) || text;
  }
  const size = nodeImageUrl(node) ? readCanvasImageDimensions(node.payload.width, node.payload.height) ??
    readCanvasImageDimensions(node.payload.imageWidth, node.payload.imageHeight) : null;
  return [file && file !== displayNodeTitle(node) && `来源文件：${file}`, size && `${size.width} × ${size.height} px`, text].filter(Boolean).join("　");
}

export function indexAssistantReferences(nodes: readonly WorkflowNode[]) {
  const labels = referenceLabels(nodes);
  return nodes.filter(node => node.type !== "media").map(node => {
    const label = labels.get(node.id) ?? displayNodeTitle(node);
    const type = referenceTypeLabel(node);
    const detail = sourceDetails(node);
    return { node, label, type, detail, image: referenceInspectionUrl(node), search: normalize([label, type, detail].join(" ")) };
  });
}

export type ReferenceChoice = ReturnType<typeof indexAssistantReferences>[number];
export function referenceSearchWords(query: string) {
  return normalize(query).trim().split(/\s+/u).filter(Boolean);
}

export function referenceExcerpt(detail: string, words: readonly string[]) {
  if (detail.length <= 160) return detail;
  const searchable = normalize(detail);
  const offsets = words.map(word => searchable.indexOf(word)).filter(index => index >= 0);
  const start = offsets.length ? Math.max(0, Math.min(Math.min(...offsets) - 20, detail.length - 160)) : 0;
  return (start ? "…" : "") + detail.slice(start, start + 160) + (start + 160 < detail.length ? "…" : "");
}
