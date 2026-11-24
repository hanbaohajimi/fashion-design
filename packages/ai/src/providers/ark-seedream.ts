import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";

import { AiProviderError, type AiErrorCode } from "../ai.errors";
import { imageGenerationPrompt, resolveGenerationImageInputs } from "../generation-image-inputs";
import type { AiGenerationRequest, AiProvider, AiProviderJob, AiProviderJobStatus, AiProviderResult } from "../provider.interface";
import { ReferenceImageLoadError, type ReferenceImageLoader } from "../reference-image.loader";
import { ARK_IMAGE_MODEL, ArkClient, ArkHttpError } from "./ark-client";

const ARK_REFERENCE_LIMIT = 10;
const MIN_PIXELS = 1280 * 720;
const IMAGE_DECODE = { limitInputPixels: 40_000_000 };
const responseSchema = z.object({
  data: z.array(z.object({ b64_json: z.base64().min(1).max(35_000_000) })).min(1),
});
type OutpaintFrame = NonNullable<NonNullable<AiGenerationRequest["imageEdit"]>["outpaint"]>;

export class ArkSeedream implements AiProvider {
  readonly name = "ark";

  constructor(
    private readonly loadReferenceImage: ReferenceImageLoader,
    private readonly client = new ArkClient(),
  ) {}

  supports(taskType: AiGenerationRequest["taskType"]): boolean {
    return taskType === "t2i" || taskType === "i2i" || taskType === "inpaint";
  }

  async submit(request: AiGenerationRequest, signal: AbortSignal): Promise<AiProviderJob> {
    let inputs: Awaited<ReturnType<ArkSeedream["inputs"]>>;
    try {
      inputs = await this.inputs(request, signal);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw this.error(error instanceof ReferenceImageLoadError ? error.kind : "INVALID_REQUEST", "方舟参考图片无法读取或处理");
    }
    const format = request.outputFormat === "webp" ? "webp"
      : request.outputFormat === "jpeg" && request.background !== "transparent" ? "jpeg" : "png";
    const scale = Math.max(1, Math.sqrt(MIN_PIXELS / (request.width * request.height)));
    let payload: unknown;
    try {
      payload = await this.client.request("/images/generations", signal, {
        model: ARK_IMAGE_MODEL,
        prompt: inputs.prompt,
        ...(inputs.images.length ? { image: inputs.images } : {}),
        size: `${Math.ceil(request.width * scale)}x${Math.ceil(request.height * scale)}`,
        response_format: "b64_json",
        output_format: format === "jpeg" ? "jpeg" : "png",
        background: request.background ?? (request.imageEdit?.intent === "outpaint" ? "opaque" : "auto"),
        watermark: false,
      });
    } catch (error) {
      if (error instanceof ArkHttpError) {
        const status = error.status;
        if (error.code === "ModelNotOpen") {
          throw this.error("AUTH_FAILED", "方舟账号尚未开通 Seedream 5.5", status);
        }
        const code = /sensitive|moderation|contentfilter/iu.test(error.code ?? "") ? "CONTENT_FLAGGED"
          : status === 401 || status === 403 ? "AUTH_FAILED"
            : status === 429 ? "RATE_LIMITED"
              : status >= 500 ? "PROVIDER_UNAVAILABLE" : "INVALID_REQUEST";
        // A dropped connection may follow acceptance of this synchronous generation.
        throw this.error(code, `方舟生图请求失败（HTTP ${status}）`, status, status === 429);
      }
      throw error;
    }
    const result = responseSchema.safeParse(payload);
    const encoded = result.success ? result.data.data[0]?.b64_json : undefined;
    if (!encoded) throw this.error("INVALID_RESPONSE", "方舟未返回有效图片");
    try {
      const source = Buffer.from(encoded, "base64");
      const metadata = await sharp(source, IMAGE_DECODE).metadata();
      const preserveOriginal = metadata.format === format && !request.outputCompression && !metadata.orientation;
      let output = encoded;
      let { width, height } = metadata;
      if (!preserveOriginal) {
        const quality = request.outputCompression === undefined ? 90 : Math.max(1, 100 - request.outputCompression);
        const image = sharp(source, IMAGE_DECODE).rotate();
        const converted = format === "png" ? image.png() : image.toFormat(format, { quality });
        const { data, info } = await converted.toBuffer({ resolveWithObject: true });
        output = data.toString("base64");
        width = info.width;
        height = info.height;
      }
      const contentType = `image/${format}`;
      return {
        provider: this.name, providerJobId: randomUUID(), model: ARK_IMAGE_MODEL,
        taskType: request.taskType, submittedAt: new Date().toISOString(),
        completedResult: { images: [{
          url: `data:${contentType};base64,${output}`, contentType, width, height,
        }] },
      };
    } catch {
      throw this.error("INVALID_RESPONSE", "方舟返回的图片无法读取");
    }
  }

  async getStatus(job: AiProviderJob): Promise<AiProviderJobStatus> {
    await this.getResult(job);
    return { status: "completed" };
  }

  async getResult(job: AiProviderJob): Promise<AiProviderResult> {
    if (!job.completedResult) throw this.error("NOT_FOUND", "同步生图结果未保存");
    return { job, images: job.completedResult.images };
  }

  private async inputs(request: AiGenerationRequest, signal: AbortSignal) {
    const references = resolveGenerationImageInputs(request);
    const outpaint = request.imageEdit?.intent === "outpaint" ? request.imageEdit.outpaint : undefined;
    const maskUrl = request.taskType === "inpaint" ? request.maskImageUrl : undefined;
    const sourceRegion = outpaint && maskUrl
      ? await outpaintSourceRegion((await this.loadReferenceImage(maskUrl, signal)).bytes, outpaint)
      : undefined;
    if (outpaint && !sourceRegion) throw new Error("扩图缺少原图范围");
    const available = ARK_REFERENCE_LIMIT - Number(Boolean(maskUrl && !outpaint));
    const packOverflow = references.urls.length > available;
    const directCount = packOverflow ? available - 1 : references.urls.length;
    const images: string[] = [];
    const tiles: Buffer[] = [];
    const prompts = [imageGenerationPrompt(request, true, references)];
    for (const [index, url] of references.urls.entries()) {
      const input = await this.loadReferenceImage(url, signal);
      if (outpaint && sourceRegion && index === 0) {
        const guide = await sharp(input.bytes, IMAGE_DECODE).extract(sourceRegion)
          .extend({
            left: sourceRegion.left,
            top: sourceRegion.top,
            right: outpaint.width - sourceRegion.left - sourceRegion.width,
            bottom: outpaint.height - sourceRegion.top - sourceRegion.height,
            extendWith: "copy",
          }).png().toBuffer();
        images.push(inline("png", await sharp(guide, IMAGE_DECODE)
          .resize(1536, 1536, { fit: "inside", withoutEnlargement: true }).png().toBuffer()));
        continue;
      }
      const image = sharp(input.bytes, IMAGE_DECODE).rotate();
      if (index < directCount) {
        images.push(inline("webp", await image.resize(1536, 1536, { fit: "inside", withoutEnlargement: true }).webp({ quality: 93 }).toBuffer()));
      } else {
        tiles.push(await image.resize(512, 512, { fit: "contain", background: "white" }).flatten({ background: "white" }).png().toBuffer());
      }
    }
    if (tiles.length) {
      const columns = Math.min(3, tiles.length);
      const bytes = await sharp({
        create: { width: columns * 512, height: Math.ceil(tiles.length / columns) * 512, channels: 3, background: "white" },
      }).composite(tiles.map((input, index) => ({
        input, left: (index % columns) * 512, top: Math.floor(index / columns) * 512,
      }))).webp({ quality: 95 }).toBuffer();
      images.push(inline("webp", bytes));
      prompts.push(`The attachment at position ${images.length} is a ${columns}-column contact sheet. Its tiles, read left to right and top to bottom, are original images ${directCount + 1} through ${references.urls.length} in that order. Resolve numbered image instructions using those original image numbers. Do not reproduce the grid.`);
    }
    if (outpaint && sourceRegion) {
      prompts.push(outpaintInstruction(sourceRegion, outpaint));
    } else if (maskUrl) {
      const mask = await this.loadReferenceImage(maskUrl, signal);
      const guide = await sharp(mask.bytes, IMAGE_DECODE).ensureAlpha().extractChannel(3).negate()
        .resize(1536, 1536, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
      images.push(inline("png", guide));
      prompts.push(`Use attachment ${images.length} only as the edit mask for image 1. White marks the editable area; black marks areas to retain. Return the full edited image with the original framing. Do not render the mask itself.`);
    }
    return { images, prompt: prompts.join("\n\n") };
  }

  private error(code: AiErrorCode, message: string, status?: number, retryable = false): AiProviderError {
    return new AiProviderError({ code, provider: this.name, message, retryable, ...(status === undefined ? {} : { status }) });
  }
}

async function outpaintSourceRegion(mask: Uint8Array, frame: OutpaintFrame) {
  const { width, height, left, top } = frame;
  const { data, info } = await sharp(mask, IMAGE_DECODE).ensureAlpha().extractChannel(3)
    .raw().toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height || left >= width || top >= height
    || data[top * width + left] !== 255) {
    throw new Error("扩图蒙版与原图范围不一致");
  }
  // The prepared mask protects a rectangle of fully opaque pixels.
  let right = left;
  while (right < width && data[top * width + right] === 255) right += 1;
  let bottom = top;
  while (bottom < height && data[bottom * width + left] === 255) bottom += 1;
  return { left, top, width: right - left, height: bottom - top };
}

function outpaintInstruction(source: { left: number; top: number; width: number; height: number }, frame: OutpaintFrame) {
  const { left, top, width: sourceWidth, height: sourceHeight } = source;
  const { width, height } = frame;
  const right = left + sourceWidth;
  const bottom = top + sourceHeight;
  const bounds = [left / width, top / height, right / width, bottom / height]
    .map(value => Math.round(value * 1000)).join(" ");
  return `这是同一场景向四周扩大取景。<bbox>${bounds}</bbox> 是图1的原图范围，横纵坐标按画布尺寸归一到 0–1000。`
    + "保持原图的视角、位置、大小和内容。从原图每一侧向外延续相邻的背景、色彩和光照，"
    + "重新生成原图四周的预填区域，让整张图保持连续。除非用户明确要求，原图四周不要出现边框、纸边或矩形投影。";
}

function inline(format: "webp" | "png", bytes: Buffer): string {
  return `data:image/${format};base64,${bytes.toString("base64")}`;
}
