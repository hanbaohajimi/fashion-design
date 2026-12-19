import type { CanvasCreation, CanvasCreationDraft } from "@fashion/shared";
import type { WorkflowEdge } from "./workflow-api";

export interface ScreenRect { x: number; y: number; w: number; h: number }

export function emptyCreationPosition(occupied: readonly ScreenRect[], preferred: { x: number; y: number }, size = { w: 340, h: 440 }) {
  for (let index = 0; index < 400; index++) {
    const point = { x: preferred.x + (index % 8) * (size.w + 80), y: preferred.y + Math.floor(index / 8) * (size.h + 80) };
    if (!occupied.some((box) => point.x < box.x + box.w + 32 && point.x + size.w + 32 > box.x && point.y < box.y + box.h + 32 && point.y + size.h + 32 > box.y)) return point;
  }
  return { x: Math.max(preferred.x, ...occupied.map((box) => box.x + box.w)) + 100, y: preferred.y };
}

/** The image composer follows the artwork in screen coordinates. */
export function creationOverlayLayout(rect: ScreenRect, viewport: { w: number; h: number }) {
  const margin = 20;
  const width = Math.max(280, Math.min(660, viewport.w - margin * 2));
  const x = Math.max(margin, Math.min(rect.x + rect.w / 2 - width / 2, viewport.w - width - margin));
  const toolbarWidth = Math.max(280, Math.min(720, viewport.w - margin * 2));
  const toolbarX = Math.max(margin, Math.min(rect.x + rect.w / 2 - toolbarWidth / 2, viewport.w - toolbarWidth - margin));
  const compact = viewport.w < 700 || viewport.h < 650;
  const composerHeight = compact ? 226 : 230;
  const composerBottom = viewport.h - 90;
  const topClearance = viewport.w < 700 ? 132 : 76;
  return {
    x, width, compact, toolbarX, toolbarWidth,
    toolbarY: Math.max(topClearance, Math.min(rect.y - 78, viewport.h - composerHeight - 140)),
    imageComposer: { left: rect.x + (rect.w - width) / 2, top: rect.y + rect.h + 16 },
    composerBottom,
    composerY: compact ? Math.max(80, composerBottom - composerHeight) : Math.max(100, Math.min(rect.y + rect.h + 16, composerBottom - composerHeight)),
  };
}

/** Keep attached controls centered. An expanded editor can use either side of the assistant. */
export function fitComposerBesideAssistant(panel: ScreenRect, assistant: ScreenRect, expanded: boolean) {
  const gap = 16;
  if (assistant.w <= 0 || assistant.h <= 0 ||
      panel.y + panel.h <= assistant.y || panel.y >= assistant.y + assistant.h ||
      panel.x + panel.w <= assistant.x || panel.x >= assistant.x + assistant.w) return null;

  const left = assistant.x - gap;
  const right = assistant.x + assistant.w + gap;
  const before = left - panel.x;
  const after = panel.x + panel.w - right;
  const available = Math.max(before, after);
  if (available < 272) return null; // Even the compact footer needs room for its actions.
  if (expanded) return before >= after ? { left: panel.x, width: before } : { left: right, width: after };

  const center = panel.x + panel.w / 2;
  const minimum = Math.min(380, available);
  const centered = 2 * Math.max(left - center, center - right);
  if (centered >= minimum) return { left: center - centered / 2, width: centered };

  // In a narrow window the surface can extend behind the assistant. Keep
  // its center on the image and reserve the covered part as empty padding.
  const inset = minimum - centered;
  const width = minimum + inset;
  return {
    left: center - width / 2, width,
    [before >= after ? "--composer-inset-right" : "--composer-inset-left"]: `${inset}px`,
  };
}

export function connectionCurve(from: { x: number; y: number }, to: { x: number; y: number }) {
  const bend = Math.max(60, Math.abs(to.x - from.x) * 0.45);
  return `M${from.x},${from.y} C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}`;
}

interface ConnectionPlacement {
  id: string;
  creationId: string;
  nodeId: string;
  rect: ScreenRect;
}

/** Source and target geometry stays in page coordinates as the camera moves. */
export function creationConnectionLines(
  placements: readonly ConnectionPlacement[],
  creations: readonly Pick<CanvasCreation, "id" | "draft">[],
  drafts: Readonly<Record<string, CanvasCreationDraft>>,
  edges: readonly Pick<WorkflowEdge, "sourceNodeId" | "targetNodeId">[],
) {
  const byCreation = new Map<string, ConnectionPlacement>();
  const byNode = new Map<string, ConnectionPlacement>();
  for (const shape of placements) {
    if (shape.creationId && !byCreation.has(shape.creationId)) byCreation.set(shape.creationId, shape);
    if (shape.nodeId && !byNode.has(shape.nodeId)) byNode.set(shape.nodeId, shape);
  }

  const lines: { id: string; from: ScreenRect; to: ScreenRect; draft: boolean }[] = [];
  for (const creation of creations) {
    const target = byCreation.get(creation.id);
    if (!target) continue;
    for (const input of (drafts[creation.id] ?? creation.draft).inputs) {
      const source = input.creationId ? byCreation.get(input.creationId) : input.nodeId && byNode.get(input.nodeId);
      if (source) lines.push({ id: `${creation.id}:${input.id}`, from: source.rect, to: target.rect, draft: true });
    }
  }

  // Legacy graphs connect source artwork to a tool and then its output.
  const incoming = new Map<string, Set<string>>();
  for (const edge of edges) {
    const inputs = incoming.get(edge.targetNodeId);
    if (inputs) inputs.add(edge.sourceNodeId);
    else incoming.set(edge.targetNodeId, new Set([edge.sourceNodeId]));
  }
  for (const target of placements) {
    if (target.creationId || !target.nodeId) continue;
    const tools = incoming.get(target.nodeId);
    if (!tools) continue;
    const seen = new Set<string>();
    for (const tool of tools) {
      for (const id of incoming.get(tool) ?? []) {
        const source = byNode.get(id);
        if (source && !seen.has(id)) {
          seen.add(id);
          lines.push({ id: `legacy:${id}:${target.id}`, from: source.rect, to: target.rect, draft: false });
        }
      }
    }
  }
  return lines;
}
