"use client";

import { useState } from "react";
import type { WorkflowNode } from "./workflow-api";
import { displayNodeTitle, nodeImageUrl } from "./workflow-graph";
import ui from "./assistant-context.module.css";
import { WorkspaceIcon } from "./WorkspaceIcon";

type ReferencePreviewNode = Pick<WorkflowNode, "kind" | "type" | "payload">;
type ReferenceLabelNode = Pick<WorkflowNode, "id" | "title" | "type"> & Partial<Pick<WorkflowNode, "createdAt">>;

export function referenceTypeLabel(node: ReferencePreviewNode) {
  if (node.kind === "tool") return "设计工具";
  if (node.type === "media")
    return node.payload.mediaKind === "audio" ? "音频记录" : "视频记录";
  return (
    (
      {
        candidate: "设计图",
        fabric: "面料",
        sketch: "草图",
        swatch: "色卡",
        reference_text: "文字素材",
        reference_image: "参考图片",
      } as Record<string, string>
    )[node.type] ?? "参考素材"
  );
}

export function referenceLabel(
  node: ReferenceLabelNode,
  nodes: readonly ReferenceLabelNode[],
) {
  return referenceLabels(nodes).get(node.id) ?? displayNodeTitle(node);
}

const labelsByCollection = new WeakMap<readonly ReferenceLabelNode[], ReadonlyMap<string, string>>();
export function referenceLabels(nodes: readonly ReferenceLabelNode[]) {
  const cached = labelsByCollection.get(nodes);
  if (cached) return cached;
  const names = new Map<string, ReferenceLabelNode[]>();
  for (const node of nodes) {
    const title = displayNodeTitle(node);
    const group = names.get(title);
    if (group) group.push(node); else names.set(title, [node]);
  }
  const labels = new Map<string, string>();
  for (const [title, group] of names) {
    if (group.length > 1) group.sort((a, b) =>
      (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
    group.forEach((item, index) => labels.set(item.id, group.length > 1 ? `${title}（${index + 1}）` : title));
  }
  labelsByCollection.set(nodes, labels);
  return labels;
}

export function AssistantReferencePreview({
  node,
  compact = false,
  lazy = false,
}: {
  readonly node: ReferencePreviewNode;
  readonly compact?: boolean;
  readonly lazy?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const thumb = node.payload.thumbnailUrl;
  const url = node.type !== "media" && typeof thumb === "string" && /^(https?:\/\/|\/)/u.test(thumb) ? thumb : nodeImageUrl(node);
  return url && failedUrl !== url ? (
    // Uses the same authenticated preview as the canvas; never crops the garment.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={ui.referencePreview}
      data-compact-reference={compact || undefined}
      src={url}
      loading={lazy ? "lazy" : undefined}
      decoding="async"
      alt=""
      onError={() => setFailedUrl(url)}
    />
  ) : (
    <span
      className={`${ui.referencePreview} ${ui.referencePlaceholder}`}
      data-compact-reference={compact || undefined}
      aria-hidden="true"
    >
      {compact ? (
        <WorkspaceIcon
          name={
            node.type === "reference_text"
              ? "requirements"
              : node.type === "swatch"
                ? "adjust"
                : node.kind === "tool"
                  ? "settings"
                  : "image"
          }
        />
      ) : (
        referenceTypeLabel(node)
          .replace("服装", "")
          .replace("设计", "")
          .replace("素材", "")
          .replace("参考", "") || "素材"
      )}
    </span>
  );
}
