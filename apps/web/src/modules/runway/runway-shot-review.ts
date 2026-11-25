import type { RunwayMediaView, RunwayRunView } from "@fashion/shared";
import { RUNWAY_MEDIA_LABELS, runwayMediaSlots } from "./runway-ui";

export type ShotStage = "tryon" | "storyboard";
type OrderedImage = { media: RunwayMediaView; slot: number };
export type ShotPicture = { label: string; media: RunwayMediaView | null };

export function runwayShotReview(run: RunwayRunView, stage: ShotStage) {
  const pending = run.status === "WAITING_INPUT" && run.pendingInput?.kind === "confirm" &&
    run.pendingInput.stage === stage ? run.pendingInput : null;
  const ids = Array.isArray(pending?.mediaIds) ? pending.mediaIds : undefined;
  const byStage = run.state.mediaByStage;
  const indexed = !!byStage && typeof byStage === "object" && Array.isArray((byStage as Record<string, unknown>)[stage]);
  const byId = new Map(run.media.map(item => [item.id, item]));
  // Current manifests preserve empty slots during a selective redo. Old runs can still show their review list.
  const slots = indexed ? runwayMediaSlots(run, stage) : ids ? ids.map(id => byId.get(id) ?? null)
    : pending ? [] : runwayMediaSlots(run, stage, "all");
  const rows: OrderedImage[] = [];
  slots.forEach((media, slot) => {
    if (media?.kind === stage && media.mimeType.startsWith("image/") && (!ids || ids.includes(media.id))) rows.push({ media, slot });
  });
  const currentIds = new Set(rows.map(row => row.media.id));
  const complete = Boolean(pending && (pending.mediaIds === undefined || ids) && (indexed || ids) && rows.length && rows.length === slots.length &&
    rows.length === currentIds.size && (!ids || (ids.length === rows.length && ids.every(id => currentIds.has(id)))));
  const sources = (slot: number): ShotPicture[] => {
    if (!indexed) return [];
    if (stage === "storyboard") return [
      { label: "对应试衣", media: runwayMediaSlots(run, "tryon")[slot] ?? null },
      { label: "秀场背景", media: runwayMediaSlots(run, "background")[0] ?? null },
    ];
    const pair = Array.isArray(run.state.pairings) ? run.state.pairings[slot] : undefined;
    const model = byId.get(pair?.modelMediaId);
    const cloth = byId.get(pair?.clothMediaId);
    return [
      { label: "配对模特", media: model?.kind === "model" ? model : null },
      { label: "配对服装", media: cloth?.kind === "cloth" ? cloth : null },
    ];
  };
  return { rows, complete, sources };
}

export function shotLabel(stage: ShotStage, slot: number) {
  return `${RUNWAY_MEDIA_LABELS[stage]} ${slot + 1}`;
}
