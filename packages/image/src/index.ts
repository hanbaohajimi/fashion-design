import sharp, { type Sharp } from "sharp";
import { isHeifImage } from "./heif-format";

export { detectHeifMime, isHeifImage } from "./heif-format";
export { HeifDisplayDecodeError, renderHeifDisplayPng } from "./display-png";

const PIXEL_LIMIT = 100_000_000;
type Bounds = { width: number; height: number };
type DecodeOptions = { limitInputPixels?: number } & (
  { maxEdge?: number; fitInside?: never } | { maxEdge?: never; fitInside: Bounds }
);

export interface UprightImage {
  /** Full upright dimensions before the optional fit-inside resize. */
  width: number;
  height: number;
  format: string;
  /** HEIF pixels have already been transformed. Other formats retain the source orientation here. */
  orientation: number | undefined;
  image: Sharp;
}

function fit(image: Sharp, bounds: Bounds | undefined) {
  return bounds ? image.resize({ ...bounds, fit: "inside", withoutEnlargement: true }) : image;
}

function checkDimensions(width: number, height: number, limit: number) {
  if (!(width > 0 && height > 0)) throw new Error("无法读取图片尺寸");
  if (width * height > limit) throw new Error("Input image exceeds pixel limit");
}

function orientPixels(image: Sharp, orientation: number | undefined) {
  switch (orientation) {
    case 2: return image.flop();
    case 3: return image.rotate(180);
    case 4: return image.flip();
    case 5: return image.flip().rotate(90);
    case 6: return image.rotate(90);
    case 7: return image.flop().rotate(90);
    case 8: return image.rotate(270);
    default: return image;
  }
}

/** Return a new pipeline over decoded, upright pixels so a consumer can crop or rotate independently. */
async function materializeHeif(image: Sharp, limit: number, bounds?: Bounds) {
  const { data, info } = await fit(image, bounds).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 }, limitInputPixels: limit });
}

async function decodeHeif(input: Buffer, limit: number, orientation: number | undefined, bounds?: Bounds): Promise<UprightImage> {
  const { default: libheif } = await import("libheif-js/wasm-bundle");
  await libheif.ready;
  const decoder = new libheif.HeifDecoder();
  let images: ReturnType<typeof decoder.decode> = [];
  try {
    images = decoder.decode(input);
    const primary = images.find(image => libheif.heif_image_handle_is_primary_image(image.handle)) ?? images[0];
    if (!primary) throw new Error("HEIC 文件没有主图像");
    const sourceWidth = primary.get_width(), sourceHeight = primary.get_height();
    checkDimensions(sourceWidth, sourceHeight, limit);
    const pixels = new Uint8ClampedArray(sourceWidth * sourceHeight * 4);
    await new Promise<void>((resolve, reject) => {
      primary.display({ width: sourceWidth, height: sourceHeight, data: pixels }, result => {
        if (result) resolve();
        else reject(new Error("HEIF processing error"));
      });
    });

    // libheif applies irot/imir. Sharp metadata supplies any additional EXIF transform.
    const image = sharp(Buffer.from(pixels.buffer), { raw: { width: sourceWidth, height: sourceHeight, channels: 4 }, limitInputPixels: limit });
    const swap = orientation !== undefined && orientation >= 5 && orientation <= 8;
    return {
      format: "heif", orientation: 1, width: swap ? sourceHeight : sourceWidth, height: swap ? sourceWidth : sourceHeight,
      image: bounds || (orientation && orientation !== 1) ? await materializeHeif(orientPixels(image, orientation), limit, bounds) : image,
    };
  } finally {
    for (const image of images) image.free();
    decoder.decoder?.delete();
  }
}

// The fallback shares one WASM heap. Release its image handles before allocating the next full raster.
let pendingHeif = Promise.resolve();

export async function openUprightImage(input: Buffer, options: DecodeOptions = {}): Promise<UprightImage> {
  const limit = Math.min(options.limitInputPixels ?? PIXEL_LIMIT, PIXEL_LIMIT);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("图片像素上限无效");
  const bounds = options.maxEdge !== undefined ? { width: options.maxEdge, height: options.maxEdge } : options.fitInside;
  if (bounds && ![bounds.width, bounds.height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("图片尺寸上限无效");
  }
  const heif = isHeifImage(input);
  let orientation: number | undefined;
  try {
    const image = sharp(input, { limitInputPixels: limit, failOn: "error" }).autoOrient();
    const metadata = await image.metadata();
    const { width, height } = metadata.autoOrient;
    checkDimensions(width, height, limit);
    orientation = metadata.orientation;
    if (!heif) return { width, height, format: metadata.format, orientation, image: fit(image, bounds) };
    // Reading HEIF metadata can succeed even if the native HEVC codec cannot decode pixels.
    return { width, height, format: metadata.format, orientation: 1, image: await materializeHeif(image, limit, bounds) };
  } catch (nativeError) {
    if (!heif) throw nativeError;
    if (nativeError instanceof Error && /exceeds pixel limit/iu.test(nativeError.message)) {
      throw new Error("图片像素数量超过处理上限，请缩小图片后重试。", { cause: nativeError });
    }
    const next = pendingHeif.then(() => decodeHeif(input, limit, orientation, bounds));
    pendingHeif = next.then(() => undefined, () => undefined);
    try { return await next; }
    catch (error) {
      const reason = error instanceof Error && /exceeds pixel limit/iu.test(error.message)
        ? "图片像素数量超过处理上限，请缩小图片后重试。"
        : "HEIF 图片无法解码，请检查原件后重试。";
      throw new AggregateError([nativeError, error], reason, { cause: error });
    }
  }
}
