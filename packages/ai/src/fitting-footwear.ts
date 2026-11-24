import sharp from "sharp";

/** Recover light footwear that portrait matting can mistake for a seamless studio floor. */
export async function restoreFittingFootwear(rgba: Buffer, alpha: Buffer, width: number, height: number) {
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    let opaque = 0;
    for (let x = 0; x < width; x++) if (alpha.readUInt8(y * width + x) >= 200) opaque++;
    if (opaque >= Math.max(3, width * 0.012)) { top = Math.min(top, y); bottom = y; }
  }
  if (bottom <= top || width < 8) return;

  const first = top + Math.floor((bottom - top) * 0.70);
  const bandHeight = Math.min(height, bottom + 1 + Math.ceil(height * 0.025)) - first;
  if (bandHeight < 3) return;
  const area = width * bandHeight;
  const confidence = Buffer.alloc(area);
  const distance = Buffer.alloc(area);
  const queue: number[] = [];
  for (let y = 0; y < bandHeight; y++) {
    const row = (first + y) * width;
    // Both margins must agree on a light, neutral backdrop. Keep the neural matte on other scenes.
    const samples: [number[], number[], number[]] = [[], [], []];
    for (const fraction of [0.08, 0.12, 0.16, 0.20, 0.80, 0.84, 0.88, 0.92]) {
      const pixel = row + Math.min(width - 1, Math.floor(width * fraction));
      if (alpha.readUInt8(pixel) > 16) continue;
      samples.forEach((channel, c) => channel.push(rgba.readUInt8(pixel * 4 + c)));
    }
    if (samples[0].length < 6) continue;
    const [red = 0, green = 0, blue = 0] = samples.map(values => {
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)] ?? 0;
    });
    if (Math.min(red, green, blue) < 212 || Math.max(red, green, blue) - Math.min(red, green, blue) > 15 ||
        samples.some(values => (values.at(-2) ?? 0) - (values[1] ?? 0) > 16)) continue;

    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const pixel = (row + x) * 4;
      const r = red - rgba.readUInt8(pixel);
      const g = green - rgba.readUInt8(pixel + 1);
      const b = blue - rgba.readUInt8(pixel + 2);
      // Neutral floor shadows change brightness much more than chroma.
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const contrast = (r + g + b) / 3;
      confidence[i] = Math.round(255 * Math.max(0, Math.min(1, Math.max((chroma - 5) / 6, (contrast - 30) / 28))));
      if (alpha.readUInt8(row + x) >= 195) { distance[i] = 1; queue.push(i); }
    }
  }

  // Grow only through contrasting, connected source pixels within reach of an opaque limb.
  const reach = Math.min(80, Math.max(4, Math.ceil(Math.min(width, height) * 0.075)));
  const visit = (i: number, step: number) => {
    if (!distance[i] && confidence.readUInt8(i) > 35) { distance[i] = step; queue.push(i); }
  };
  for (const i of queue) {
    const step = distance.readUInt8(i) + 1;
    if (step > reach) continue;
    if (i % width > 0) visit(i - 1, step);
    if (i % width < width - 1) visit(i + 1, step);
    if (i >= width) visit(i - width, step);
    if (i + width < area) visit(i + width, step);
  }

  // A sizeable missing patch can be repaired. Thin fringes along an already good edge stay untouched.
  const gaps = Buffer.alloc(area);
  for (let i = 0; i < area; i++) {
    if (distance[i] && confidence.readUInt8(i) >= 95 && alpha.readUInt8(first * width + i) < 218) gaps[i] = 255;
  }
  const raw = { width, height: bandHeight, channels: 1 as const };
  const cores = await sharp(gaps, { raw }).greyscale().blur(1.5).raw().toBuffer();
  const repair = Buffer.alloc(area);
  const radius = Math.max(3, Math.min(6, Math.round(width / 95)));
  for (let i = 0; i < area; i++) {
    if (cores.readUInt8(i) < 202) continue;
    const cx = i % width;
    const cy = Math.floor(i / width);
    for (let y = Math.max(0, cy - radius); y <= Math.min(bandHeight - 1, cy + radius); y++) {
      for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) {
        const at = y * width + x;
        if (distance[at]) repair[at] = confidence.readUInt8(at);
      }
    }
  }
  const smooth = await sharp(repair, { raw }).greyscale().median(3).raw().toBuffer();
  for (let i = 0; i < area; i++) {
    const pixel = first * width + i;
    alpha[pixel] = Math.max(alpha.readUInt8(pixel), Math.min(rgba.readUInt8(pixel * 4 + 3), smooth.readUInt8(i)));
  }
}
