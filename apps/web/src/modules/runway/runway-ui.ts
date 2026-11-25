import type {
  RunwayMediaView,
  RunwayDraft,
  RunwayRunView,
  RunwayStage,
  RunwayStatus,
} from "@fashion/shared";

export type RunwayReferenceKind = RunwayDraft["inputs"][number]["kind"];
export type RunwayReferencePicker = (
  kind: RunwayReferenceKind,
  onPick: (assetIds: readonly string[]) => void,
) => void | Promise<void>;

export const RUNWAY_REFERENCE_LABELS: Record<RunwayReferenceKind, string> = {
  model: "模特",
  cloth: "服装",
  background: "秀场背景",
};

export const RUNWAY_STAGE_LABELS: Record<RunwayStage, string> = {
  prepare: "模特、服装与背景",
  pairing: "模特与服装配对",
  tryon: "试衣核对",
  storyboard: "秀场分镜",
  video: "视频镜头",
  compose: "成片拼接",
  music: "背景音乐",
  finished: "成片",
};
export const RUNWAY_STATUS_LABELS: Record<RunwayStatus, string> = {
  QUEUED: "等待执行",
  RUNNING: "正在制作",
  WAITING_INPUT: "等待确认",
  SUCCEEDED: "制作完成",
  FAILED: "制作失败",
  NEEDS_ATTENTION: "制作结果待确认",
  CANCELED: "已停止后续制作",
};
export const RUNWAY_REVIEWS: Partial<Record<RunwayStage, { step: number; title: string; confirm: string }>> = {
  prepare: { step: 1, title: "核对素材", confirm: "确认素材，进入配对" },
  pairing: { step: 2, title: "确认出场搭配", confirm: "确认搭配，开始试衣" },
  tryon: { step: 3, title: "核对试衣", confirm: "确认试衣，生成分镜" },
  storyboard: { step: 4, title: "核对分镜", confirm: "确认分镜，生成视频" },
};
export const RUNWAY_MEDIA_LABELS: Record<RunwayMediaView["kind"], string> = {
  model: "模特", cloth: "服装", background: "秀场背景", tryon: "试衣", storyboard: "分镜",
  video: "镜头", silent_video: "无配乐成片", music: "背景音乐", final_video: "配乐成片", poster: "成片封面",
};
export function runwayDownloadHref(media: RunwayMediaView) {
  return media.contentUrl + (media.contentUrl.includes("?") ? "&" : "?") + "download=1";
}
/** Keep the worker's line-up positions, including gaps left by a selective fork. */
export function runwayMediaSlots(
  run: RunwayRunView,
  kind: RunwayMediaView["kind"],
  fallback: "all" | "none" = "none",
): (RunwayMediaView | null)[] {
  const byStage = run.state.mediaByStage;
  const ids =
    byStage && typeof byStage === "object"
      ? (byStage as Record<string, unknown>)[kind]
      : undefined;
  if (!Array.isArray(ids)) return fallback === "all" ? run.media.filter(item => item.kind === kind) : [];
  const media = new Map(run.media.filter(item => item.kind === kind).map(item => [item.id, item]));
  return ids.map(id => typeof id === "string" ? media.get(id) ?? null : null);
}

export function stageMedia(run: RunwayRunView, kind: RunwayMediaView["kind"]): RunwayMediaView[] {
  return runwayMediaSlots(run, kind, "all").filter(item => item !== null);
}
export function formatRunwayDuration(durationMs: number | null) {
  if (durationMs === null) return "";
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
