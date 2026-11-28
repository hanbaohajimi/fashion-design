import sharp from "sharp";

export class IncompleteOrbitError extends Error {
  constructor() { super("本次生成没有形成完整的一圈，可以重新生成"); }
}

export function frameAt<T>(frames: readonly T[], index: number): T {
  const frame = frames[index];
  if (frame === undefined) throw new IncompleteOrbitError();
  return frame;
}

const width = 64;
const height = 96;
const thumbnail = (frame: string | Buffer) => sharp(frame).flatten({ background: "white" })
  .resize(width, height, { fit: "fill" }).toColourspace("srgb").removeAlpha().raw().toBuffer();
const backdrop = (rgb: Buffer, row: number) => [0, 1, 2].map(channel =>
  (rgb.readUInt8(row + 9 + channel) + rgb.readUInt8(row + (width - 4) * 3 + channel)) / 2);

function torsoSpan(rgb: Buffer) {
  const spans: number[] = [];
  for (let y = 20; y < 48; y += 2) {
    const row = y * width * 3;
    const [red = 0, green = 0, blue = 0] = backdrop(rgb, row);
    let first = width, last = -1;
    for (let x = 0; x < width; x++) {
      const i = row + 3 * x;
      if (Math.max(Math.abs(rgb.readUInt8(i) - red), Math.abs(rgb.readUInt8(i + 1) - green), Math.abs(rgb.readUInt8(i + 2) - blue)) > 24) {
        first = Math.min(x, first); last = x;
      }
    }
    if (last - first >= 2) spans.push(last - first + 1);
  }
  return spans.sort((a, b) => a - b)[Math.floor(spans.length / 2)] ?? 0;
}

function appearanceChange(a: Buffer, b: Buffer) {
  let change = 0;
  for (let y = 5; y < 87; y++) {
    for (let x = 9; x < width - 9; x++) {
      const i = (y * width + x) * 3;
      const difference = Math.abs(a.readUInt8(i) - b.readUInt8(i)) + Math.abs(a.readUInt8(i + 1) - b.readUInt8(i + 1)) + Math.abs(a.readUInt8(i + 2) - b.readUInt8(i + 2));
      change += Math.max(0, difference - 9); // Ignore small codec and backdrop fluctuations during a hold.
    }
  }
  return change;
}

export async function measureOrbitMotion(frames: string[]) {
  const images: Buffer[] = [];
  for (let i = 0; i < frames.length; i += 12) images.push(...await Promise.all(frames.slice(i, i + 12).map(thumbnail)));
  const distance = [0];
  for (let i = 1; i < images.length; i++) distance.push(frameAt(distance, i - 1) + appearanceChange(frameAt(images, i - 1), frameAt(images, i)));
  const total = distance.at(-1) || 1;
  return { images, progress: distance.map(value => value / total), spans: images.map(torsoSpan) };
}

/** Profiles narrow twice in a full turn. Find them on travelled motion so pauses do not shift the back. */
export function silhouetteAnchors(progress: number[], spans: number[]): number[] | undefined {
  const smooth = spans.map((_, i) => {
    const window = spans.slice(Math.max(0, i - 3), i + 4);
    return window.reduce((sum, value) => sum + value, 0) / window.length;
  });
  const spanRange = Math.max(...smooth) - Math.min(...smooth);
  if (spanRange < 4 || progress.at(-1) !== 1) return undefined;
  function landmark(target: number, low: number, high: number, narrow: boolean) {
    let winner = -1, best = Infinity;
    for (const [i, phase] of progress.entries()) {
      if (phase < low || phase > high) continue;
      const span = frameAt(smooth, i);
      const score = (narrow ? span : -span) / spanRange + Math.abs(phase - target) * 0.9;
      if (score < best) { best = score; winner = i; }
    }
    return winner;
  }
  const positions: [number, number, number, number, number] = [progress.findIndex(n => n >= 0.005), landmark(0.25, 0.12, 0.39, true),
    landmark(0.5, 0.39, 0.61, false), landmark(0.75, 0.61, 0.88, true), progress.findIndex(n => n >= 0.995)];
  if (positions.some((i, quarter) => i < 0 || (quarter > 0 && i <= frameAt(positions, quarter - 1)))) return undefined;
  const [front, side, back, other, end] = positions;
  if (Math.max(frameAt(smooth, side), frameAt(smooth, other)) * 1.2 >
      Math.min(frameAt(smooth, front), frameAt(smooth, back), frameAt(smooth, end))) return undefined;
  return positions;
}

function referenceForeground(reference: Buffer) {
  const pixels: number[] = [];
  for (let y = 5; y < 87; y++) {
    const row = y * width * 3;
    const [red = 0, green = 0, blue = 0] = backdrop(reference, row);
    for (let x = 9; x < width - 9; x++) {
      const pixel = row + x * 3;
      if (Math.max(Math.abs(reference.readUInt8(pixel) - red), Math.abs(reference.readUInt8(pixel + 1) - green),
        Math.abs(reference.readUInt8(pixel + 2) - blue)) > 24) pixels.push(pixel);
    }
  }
  return pixels;
}

/** Match the published garment positions without comparing their matted backgrounds. */
export async function matchPublishedViews(images: Buffer[], views: Buffer[]) {
  const references = await Promise.all(views.map(thumbnail));
  const positions: number[] = [];
  for (const [quarter, reference] of [...references, frameAt(references, 0)].entries()) {
    const foreground = referenceForeground(reference);
    const first = Math.max((positions.at(-1) ?? -1) + 1, Math.floor((quarter === 4 ? 0.75 : 0) * images.length));
    const last = Math.min(images.length - (4 - quarter), quarter === 0 ? Math.ceil(images.length * 0.25) : images.length);
    let winner = first, best = Infinity;
    for (let i = first; i < last; i++) {
      const candidate = frameAt(images, i);
      let difference = 0;
      for (const pixel of foreground) {
        difference += Math.abs(reference.readUInt8(pixel) - candidate.readUInt8(pixel)) +
          Math.abs(reference.readUInt8(pixel + 1) - candidate.readUInt8(pixel + 1)) +
          Math.abs(reference.readUInt8(pixel + 2) - candidate.readUInt8(pixel + 2));
      }
      if (!foreground.length) difference = appearanceChange(reference, candidate);
      if (difference < best) { winner = i; best = difference; }
    }
    positions.push(winner);
  }
  return positions;
}

/** Interpolate by appearance change between consecutive landmarks, not by elapsed video time. */
export function motionFrameIndex(progress: number[], anchors: number[], frame: number, count: number) {
  const position = 4 * frame / count;
  const quarter = Math.min(3, Math.floor(position));
  const first = frameAt(anchors, quarter), last = frameAt(anchors, quarter + 1);
  const fraction = position - quarter;
  if (!fraction) return first;
  const length = frameAt(progress, last) - frameAt(progress, first);
  if (!length) return Math.round(first + (last - first) * fraction);
  const target = frameAt(progress, first) + length * fraction;
  let lo = first, hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (frameAt(progress, mid) < target) lo = mid + 1; else hi = mid;
  }
  return lo > first && target - frameAt(progress, lo - 1) < frameAt(progress, lo) - target ? lo - 1 : lo;
}
