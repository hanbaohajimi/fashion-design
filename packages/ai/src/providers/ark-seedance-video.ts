import { FITTING_ROOM_SUBMIT_TIMEOUT_MS } from "@fashion/shared";
import sharp from "sharp";
import { z } from "zod";

import { AmuxWanVideo, downloadVideoFile } from "./amux-wan-video";
import { ARK_VIDEO_MODEL, ArkClient, ArkHttpError } from "./ark-client";

export const ARK_VIDEO_PORTRAIT_REJECTED = "InputImageSensitiveContentDetected.PrivacyInformation";
const TASK_PATH = "/contents/generations/tasks";
const ARK_TASK_PREFIX = "ark:";
const taskIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{8,180}$/u);
const receiptSchema = z.object({ id: taskIdSchema });
const resultSchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed", "expired", "cancelled", "canceled"]),
  content: z.object({ video_url: z.url().optional() }).nullish(),
  error: z.object({ code: z.string().regex(/^[a-z0-9_.-]{1,96}$/iu) }).nullish().catch(undefined),
});

/** Fitting room videos share a lifecycle while retaining each provider's task ID format. */
export class ArkSeedanceVideo {
  constructor(
    private readonly client = new ArkClient(),
    private readonly wan = new AmuxWanVideo(),
    private readonly transport: typeof fetch = fetch,
  ) {}

  async submit(image: Buffer, prompt: string): Promise<string> {
    const decoded = sharp(image, { limitInputPixels: 40_000_000 });
    const metadata = await decoded.metadata();
    const permitted = metadata.format === "png" || metadata.format === "jpeg" || metadata.format === "webp";
    // Keep the original artifact when it fits, including provider-issued image metadata.
    const useOriginal = permitted && image.length <= 20_000_000 && !metadata.orientation &&
      Math.min(metadata.width, metadata.height) >= 300 && Math.max(metadata.width, metadata.height) <= 6000;
    const bytes = useOriginal ? image : await decoded.rotate()
      .resize(1536, 1536, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" }).jpeg({ quality: 92 }).toBuffer();
    const url = `data:image/${useOriginal ? metadata.format : "jpeg"};base64,${bytes.toString("base64")}`;
    const result = receiptSchema.parse(await this.client.request(TASK_PATH, AbortSignal.timeout(FITTING_ROOM_SUBMIT_TIMEOUT_MS), {
      model: ARK_VIDEO_MODEL,
      content: [
        { type: "text", text: prompt },
        { type: "image_url", role: "first_frame", image_url: { url } },
        { type: "image_url", role: "last_frame", image_url: { url } },
      ],
      resolution: "720p", ratio: "adaptive", duration: 10, generate_audio: false, watermark: false,
    }));
    return ARK_TASK_PREFIX + result.id;
  }

  submitWan(imageUrl: string, prompt: string, requestKey: string) {
    return this.wan.submit(imageUrl, prompt, requestKey);
  }

  async retrieve(id: string): Promise<{ status: "pending" | "failed" | "succeeded"; videoUrl?: string; errorCode?: string }> {
    if (!id.startsWith(ARK_TASK_PREFIX)) return this.wan.retrieve(id);
    const remote = taskIdSchema.parse(id.slice(ARK_TASK_PREFIX.length));
    const result = resultSchema.parse(await this.client.request(
      `${TASK_PATH}/${encodeURIComponent(remote)}`, AbortSignal.timeout(FITTING_ROOM_SUBMIT_TIMEOUT_MS),
    ));
    if (result.status === "succeeded") {
      const videoUrl = result.content?.video_url;
      return videoUrl ? { status: "succeeded", videoUrl } : { status: "failed" };
    }
    if (result.status === "queued" || result.status === "running") return { status: "pending" };
    const errorCode = result.status === "failed" ? result.error?.code : undefined;
    return { status: "failed", ...(errorCode ? { errorCode } : {}) };
  }

  async download(id: string, value: string): Promise<Buffer> {
    if (!id.startsWith(ARK_TASK_PREFIX)) return this.wan.download(value);
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !url.hostname.endsWith(".volces.com")) {
      throw new ArkHttpError(400, "InvalidVideoOutputOrigin");
    }
    return downloadVideoFile(url, this.transport);
  }
}
