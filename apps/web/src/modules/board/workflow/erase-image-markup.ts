import { MAX_ANNOTATION_ERASURES, MAX_ERASURE_POINTS, type ImageAnnotation, type ImageAnnotationErasure } from "@fashion/shared";
import type { ImageSize } from "./ImageViewer";
import type { MarkupPoint } from "./image-markup-geometry";

type Interval = readonly [number, number];

function segmentInterval(start: number, end: number): Interval | undefined {
  const low = Math.max(0, start);
  const high = Math.min(1, end);
  return low <= high ? [low, high] : undefined;
}

function axisInterval(value: number, delta: number, low: number, high: number): Interval | undefined {
  if (delta === 0) return value >= low && value <= high ? [0, 1] : undefined;
  const a = (low - value) / delta;
  const b = (high - value) / delta;
  return segmentInterval(Math.min(a, b), Math.max(a, b));
}

function diskInterval(x: number, y: number, dx: number, dy: number, radius: number): Interval | undefined {
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(x, y) <= radius ? [0, 1] : undefined;
  const cross = x * dy - y * dx;
  const insetSquared = radius * radius - cross * cross / lengthSquared;
  if (insetSquared < 0) return;
  const center = -(x * dx + y * dy) / lengthSquared;
  const inset = Math.sqrt(insetSquared / lengthSquared);
  return segmentInterval(center - inset, center + inset);
}

/** A moving round brush covers a rectangle plus a disk at each endpoint. */
function eraserSegment(from: MarkupPoint, to: MarkupPoint, size: ImageSize, radius: number) {
  const dx = (to.x - from.x) * size.width;
  const dy = (to.y - from.y) * size.height;
  const length = Math.hypot(dx, dy);
  const alongX = length ? dx / length : 1;
  const alongY = length ? dy / length : 0;
  const left = Math.min(from.x, to.x) - radius / size.width;
  const right = Math.max(from.x, to.x) + radius / size.width;
  const top = Math.min(from.y, to.y) - radius / size.height;
  const bottom = Math.max(from.y, to.y) + radius / size.height;
  return (a: MarkupPoint, b: MarkupPoint): Interval | undefined => {
    if ((a.x < left && b.x < left) || (a.x > right && b.x > right)
      || (a.y < top && b.y < top) || (a.y > bottom && b.y > bottom)) return;
    const x = (a.x - from.x) * size.width;
    const y = (a.y - from.y) * size.height;
    const stepX = (b.x - a.x) * size.width;
    const stepY = (b.y - a.y) * size.height;
    const initial = diskInterval(x, y, stepX, stepY, radius);
    if (length === 0) return initial;
    const final = diskInterval(x - dx, y - dy, stepX, stepY, radius);
    const along = axisInterval(x * alongX + y * alongY, stepX * alongX + stepY * alongY, 0, length);
    const across = axisInterval(y * alongX - x * alongY, stepY * alongX - stepX * alongY, -radius, radius);
    const center = along && across ? segmentInterval(Math.max(along[0], across[0]), Math.min(along[1], across[1])) : undefined;
    if (!initial && !center && !final) return;
    // The swept area is convex, so these intersections form one interval.
    return [Math.min(initial?.[0] ?? 1, center?.[0] ?? 1, final?.[0] ?? 1),
      Math.max(initial?.[1] ?? 0, center?.[1] ?? 0, final?.[1] ?? 0)];
  };
}

const samePoint = (a: MarkupPoint | undefined, b: MarkupPoint) => a?.x === b.x && a.y === b.y;

/** Record the brush's shape against existing ink so the editor and model use the same mask. */
export function eraseImageMarkup(marks: ImageAnnotation[], size: ImageSize, from: MarkupPoint, to: MarkupPoint, radius: number, touched: Set<string>) {
  let changed = false;
  const next = marks.flatMap(mark => {
    if (mark.kind !== "pen" && mark.kind !== "line") return [mark];
    const start = mark.points[0];
    if (!start) return [mark];
    const inkRadius = mark.width / 2;
    const hit = eraserSegment(from, to, size, radius + inkRadius);
    if (!mark.points.some((point, index) => hit(mark.points[index - 1] ?? point, point))) return [mark];
    if (radius >= inkRadius) {
      const covers = eraserSegment(from, to, size, radius - inkRadius);
      if (mark.points.every(point => covers(point, point))) {
        changed = true;
        return [];
      }
    }
    const first = { x: from.x - start.x, y: from.y - start.y };
    const last = { x: to.x - start.x, y: to.y - start.y };
    const strokes = mark.erasures ?? [];
    const previous = strokes.at(-1);
    const width = radius * 2;
    if (previous?.width === width && samePoint(previous.points.at(-1), first)) {
      if (samePoint(first, last)) return [mark];
      if (touched.has(mark.id) && previous.points.length < MAX_ERASURE_POINTS) {
        changed = true;
        const erasures = [...strokes.slice(0, -1), { ...previous, points: [...previous.points, last] }];
        return [{ ...mark, erasures }];
      }
    }
    if (strokes.length >= MAX_ANNOTATION_ERASURES) return [mark];
    const end = mark.points.at(-1) ?? start;
    const erasure: ImageAnnotationErasure = {
      width, points: samePoint(first, last) ? [first] : [first, last],
      ...(mark.kind === "line" ? { lineDirection: { x: end.x - start.x, y: end.y - start.y } } : {}),
    };
    touched.add(mark.id);
    changed = true;
    return [{ ...mark, erasures: [...strokes, erasure] }];
  });
  return changed ? next : marks;
}
