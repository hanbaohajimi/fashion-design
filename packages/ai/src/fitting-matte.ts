import { join } from "node:path";
import type { InferenceSession } from "onnxruntime-node";
import sharp from "sharp";
import { restoreFittingFootwear } from "./fitting-footwear";
import { restoreFittingHead } from "./fitting-head";
import { fittingSubjectRows } from "./fitting-subject-bounds";

const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
const maxPixels = 35_000_000;
let session: Promise<InferenceSession> | undefined;
let inferenceQueue = Promise.resolve();

interface Frame {
  rgba: Buffer;
  alpha: Buffer;
  width: number;
  height: number;
  suppliedAlpha: boolean;
}

interface SheetGrid {
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
}

async function predict(
  rgba: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  const ort = await import("onnxruntime-node");
  session ??= ort.InferenceSession.create(
    join(__dirname, "../assets/modnet/portrait.onnx"),
    {
      executionProviders: ["cpu"],
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    },
  ).catch((error) => {
    session = undefined;
    throw error;
  });
  const model = await session;
  const scale = Math.min(
    512 / Math.min(width, height),
    768 / Math.max(width, height),
  );
  const dimension = (pixels: number) =>
    Math.max(32, Math.round((pixels * scale) / 32) * 32);
  const w = dimension(width);
  const h = dimension(height);
  const rgb = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .flatten({ background: "#ffffff" })
    .resize(w, h, { fit: "fill" })
    .raw()
    .toBuffer();
  const area = w * h;
  const data = new Float32Array(area * 3);
  for (let channel = 0; channel < 3; channel++) {
    for (let i = 0; i < area; i++)
      data[channel * area + i] = rgb.readUInt8(i * 3 + channel) / 127.5 - 1;
  }
  const input = new ort.Tensor("float32", data, [1, 3, h, w]);
  const output = await model.run({ input }).finally(() => input.dispose());
  try {
    const matte = output.output;
    if (!(matte?.data instanceof Float32Array) || matte.data.length !== area)
      throw new Error("人物前景输出尺寸无效");
    const alpha = Buffer.from(
      matte.data.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)),
    );
    return await sharp(alpha, { raw: { width: w, height: h, channels: 1 } })
      .resize(width, height, { fit: "fill", kernel: "cubic" })
      .greyscale()
      .raw()
      .toBuffer();
  } finally {
    for (const tensor of Object.values(output)) tensor.dispose();
  }
}

function predictMatte(rgba: Buffer, width: number, height: number) {
  const task = inferenceQueue.then(() => predict(rgba, width, height));
  inferenceQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function readFrame(source: Buffer, orbit = false): Promise<Frame> {
  const {
    data: rgba,
    info: { width, height },
  } = await sharp(source, { limitInputPixels: maxPixels })
    .autoOrient()
    .resize({
      width: 1536,
      height: 1536,
      fit: "inside",
      withoutEnlargement: true,
    })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const area = width * height;
  let clear = 0;
  const original = Buffer.allocUnsafe(area);
  for (let i = 0; i < area; i++) {
    const value = rgba.readUInt8(i * 4 + 3);
    original[i] = value;
    if (value < 16) clear++;
  }
  // A designer-supplied cut-out already has its intended fine edges.
  if (clear > area * 0.05) return { rgba, width, height, alpha: original, suppliedAlpha: true };
  const alpha = await predictMatte(rgba, width, height);
  for (let i = 0; i < area; i++) {
    const value = alpha.readUInt8(i);
    alpha[i] = Math.min(
      original.readUInt8(i),
      value < 5 ? 0 : value > 250 ? 255 : value,
    );
  }
  if (orbit) {
    const subject = fittingSubjectRows(alpha, width, height);
    if (subject) {
      await restoreFittingHead(rgba, alpha, width, height, subject, predictMatte);
      await restoreFittingFootwear(rgba, alpha, width, height, subject);
    }
  }
  return { rgba, width, height, alpha, suppliedAlpha: false };
}

async function encode(
  current: Frame,
  before?: Frame,
  after?: Frame,
): Promise<Buffer> {
  const { rgba, alpha, width, height } = current;
  const adjacent =
    before?.width === width &&
    after?.width === width &&
    before.height === height &&
    after.height === height;
  for (let i = 0; i < alpha.length; i++) {
    const pixel = 4 * i;
    let value = alpha.readUInt8(i);
    if (adjacent && !current.suppliedAlpha && value > 4 && value < 250) {
      // Correct isolated matte flicker only where the adjacent colours also agree.
      const left = before.alpha.readUInt8(i);
      const right = after.alpha.readUInt8(i);
      const average = (left + right) / 2;
      if (Math.abs(left - right) < 22 && Math.abs(value - average) > 35) {
        let change = 0;
        for (let c = 0; c < 3; c++) {
          const colour = rgba.readUInt8(pixel + c);
          change = Math.max(
            change,
            Math.abs(colour - before.rgba.readUInt8(pixel + c)),
            Math.abs(colour - after.rgba.readUInt8(pixel + c)),
          );
        }
        if (change < 17) value = Math.round(average);
      }
    }
    rgba[pixel + 3] = value;
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .webp({ quality: 93, alphaQuality: 100 })
    .toBuffer();
}

export async function fittingFigure(source: Buffer): Promise<Buffer> {
  return encode(await readFrame(source));
}

/** A one-frame delay retains both neighbours without holding a whole video in memory. */
export async function* fittingFigures(
  sources: AsyncIterable<Buffer>,
): AsyncGenerator<Buffer> {
  let before: Frame | undefined;
  let current: Frame | undefined;
  for await (const source of sources) {
    const next = await readFrame(source, true);
    if (current) yield await encode(current, before, next);
    before = current;
    current = next;
  }
  if (current) yield await encode(current);
}

export function packFittingFigures(
  tiles: Buffer[],
  grid: SheetGrid,
): Promise<Buffer> {
  return sharp({
    create: {
      width: grid.columns * grid.frameWidth,
      height: grid.rows * grid.frameHeight,
      channels: 4,
      background: transparent,
    },
  })
    .composite(
      tiles.map((input, i) => ({
        input,
        left: (i % grid.columns) * grid.frameWidth,
        top: Math.floor(i / grid.columns) * grid.frameHeight,
      })),
    )
    .webp({ quality: 89, alphaQuality: 100 })
    .toBuffer();
}

/** Upgrade a privately stored, already angle-calibrated white-background atlas. */
export async function matteFittingSheet(
  source: Buffer,
  grid: SheetGrid,
  count: number,
): Promise<Buffer> {
  async function* tiles() {
    for (let i = 0; i < count; i++) {
      yield await sharp(source, { limitInputPixels: maxPixels })
        .extract({
          left: (i % grid.columns) * grid.frameWidth,
          top: Math.floor(i / grid.columns) * grid.frameHeight,
          width: grid.frameWidth,
          height: grid.frameHeight,
        })
        .png()
        .toBuffer();
    }
  }
  const figures: Buffer[] = [];
  for await (const tile of fittingFigures(tiles())) figures.push(tile);
  return packFittingFigures(figures, grid);
}
