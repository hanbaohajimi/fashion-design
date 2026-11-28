import type { ImageAnnotation } from "@fashion/shared";
import type { ImageSize } from "./ImageViewer";

export type MarkupPoint = ImageAnnotation["points"][number];
type AxisDirection = -1 | 0 | 1;
export type MarkupHandle = "start" | "end" | { x: AxisDirection; y: AxisDirection };

export const limit = (value: number, minimum = 0, maximum = 1) =>
  Math.max(minimum, Math.min(maximum, value));

export function isMarkupShape(mark: ImageAnnotation) {
  return mark.kind !== "pen" && mark.kind !== "text";
}

function shapeBounds(start: MarkupPoint, end: MarkupPoint) {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  };
}

const boxHandles = [
  { x: -1, y: -1, label: "左上角", cursor: "nwse-resize" },
  { x: 0, y: -1, label: "上边", cursor: "ns-resize" },
  { x: 1, y: -1, label: "右上角", cursor: "nesw-resize" },
  { x: 1, y: 0, label: "右边", cursor: "ew-resize" },
  { x: 1, y: 1, label: "右下角", cursor: "nwse-resize" },
  { x: 0, y: 1, label: "下边", cursor: "ns-resize" },
  { x: -1, y: 1, label: "左下角", cursor: "nesw-resize" },
  { x: -1, y: 0, label: "左边", cursor: "ew-resize" },
] as const;

export const MARKUP_HANDLE_SIZE = 24;

type Control = { label: string; handle: MarkupHandle; point: MarkupPoint; cursor: string };

export function markupSelection(mark: ImageAnnotation, size: ImageSize, scale: number): {
  frame?: { x: number; y: number; width: number; height: number };
  controls: Control[];
} | undefined {
  const start = mark.points[0];
  const end = mark.points.at(-1);
  if (!start || !end) return;
  if (mark.kind === "line" || mark.kind === "arrow") {
    const dx = (end.x - start.x) * size.width;
    const dy = (end.y - start.y) * size.height;
    const length = Math.hypot(dx, dy);
    const extra = Math.max(0, (MARKUP_HANDLE_SIZE + 4) / scale - length) / 2;
    const x = (length ? dx / length : 1) * extra / size.width;
    const y = (length ? dy / length : 0) * extra / size.height;
    return { controls: [
      { label: "起点", handle: "start", point: { x: start.x - x, y: start.y - y }, cursor: "move" },
      { label: "终点", handle: "end", point: { x: end.x + x, y: end.y + y }, cursor: "move" },
    ] };
  }
  const { left, right, top, bottom } = shapeBounds(start, end);
  const screenWidth = (right - left) * size.width * scale;
  const screenHeight = (bottom - top) * size.height * scale;
  // Give tiny shapes room for separate targets. Resize uses the pointer delta
  // from the displayed handle, so the actual mark never jumps to the larger frame.
  const minFrame = MARKUP_HANDLE_SIZE + 8;
  const width = Math.max(screenWidth, minFrame) / scale;
  const height = Math.max(screenHeight, minFrame) / scale;
  const x = (left + right) * size.width / 2 - width / 2;
  const y = (top + bottom) * size.height / 2 - height / 2;
  const controls = boxHandles.map(handle => ({
    label: handle.label, handle, cursor: handle.cursor,
    point: {
      x: (x + (handle.x + 1) * width / 2) / size.width,
      y: (y + (handle.y + 1) * height / 2) / size.height,
    },
  }));
  return { frame: { x, y, width, height }, controls };
}

function resizeAxis(low: number, high: number, direction: AxisDirection, delta: number, length: number) {
  const minimum = Math.min(high - low, 1 / length);
  if (direction < 0) return [limit(low + delta, 0, high - minimum), high] as const;
  if (direction > 0) return [low, limit(high + delta, low + minimum, 1)] as const;
  return [low, high] as const;
}

export function resizeMarkup(mark: ImageAnnotation, handle: MarkupHandle, delta: MarkupPoint, size: ImageSize): ImageAnnotation {
  const start = mark.points[0];
  const end = mark.points.at(-1);
  if (!start || !end) return mark;
  if (typeof handle === "string") {
    const point = handle === "start" ? start : end;
    const next = { x: limit(point.x + delta.x), y: limit(point.y + delta.y) };
    if (next.x === point.x && next.y === point.y) return mark;
    const points = mark.points.length > 1 ? [...mark.points] : [start, end];
    points[handle === "start" ? 0 : points.length - 1] = next;
    return { ...mark, points };
  }
  const { left, right, top, bottom } = shapeBounds(start, end);
  const [nextLeft, nextRight] = resizeAxis(left, right, handle.x, delta.x, size.width);
  const [nextTop, nextBottom] = resizeAxis(top, bottom, handle.y, delta.y, size.height);
  if (nextLeft === left && nextRight === right && nextTop === top && nextBottom === bottom) return mark;
  return { ...mark, points: [{ x: nextLeft, y: nextTop }, { x: nextRight, y: nextBottom }] };
}
