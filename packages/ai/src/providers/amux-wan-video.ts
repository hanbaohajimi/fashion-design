import { FITTING_ROOM_SUBMIT_TIMEOUT_MS } from "@fashion/shared";
import { z } from "zod";

export const AMUX_WAN_ORBIT_MODEL = "alibaba/happywan";
export const WAN_MEDIA_UNREACHABLE = "WAN_MEDIA_UNREACHABLE";

const receipt = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{8,180}$/u).optional(),
  task_id: z.string().regex(/^[a-zA-Z0-9_-]{8,180}$/u).optional(),
});
const task = z.object({
  status: z.string(),
  output: z.object({ videos: z.array(z.object({ url: z.url() })).optional() }).nullish(),
  error: z.object({ code: z.string(), message: z.string() }).nullish().catch(undefined),
});
const FETCHED_VIDEO_LIMIT = 100 * 1024 * 1024;

export class AmuxVideoError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "AmuxVideoError";
  }
}

export class AmuxWanVideo {
  constructor(
    private readonly apiKey = process.env.AMUX_API_KEY?.trim(),
    private readonly baseUrl = (process.env.AMUX_BASE_URL?.trim() || "https://gateway.amux.ai/v1").replace(/\/+$/u, ""),
    private readonly transport: typeof fetch = fetch,
    private readonly outputOrigins: ReadonlySet<string> = new Set(
      (process.env.FITTING_ROOM_PROVIDER_OUTPUT_ORIGINS ?? "").split(",").map(origin => origin.trim()).filter(Boolean),
    ),
  ) {}

  private async request(path: string, body?: object, requestKey?: string) {
    if (!this.apiKey) throw new AmuxVideoError("未配置 Amux 视频服务");
    const response = await this.transport(this.baseUrl + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(requestKey ? { "Idempotency-Key": requestKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(FITTING_ROOM_SUBMIT_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AmuxVideoError(`Amux 视频请求失败（HTTP ${response.status}）`, response.status);
    }
    return response.json() as Promise<unknown>;
  }

  async submit(imageUrl: string, prompt: string, requestKey: string) {
    const result = receipt.parse(await this.request("/tasks", {
      model: AMUX_WAN_ORBIT_MODEL,
      prompt,
      media: [{ type: "first_frame", url: imageUrl }, { type: "last_frame", url: imageUrl }],
      resolution: "720P",
      // Amux /v1/tasks ignores the DashScope field "ratio".
      aspect_ratio: "adaptive",
      duration: 10,
      audio: false,
    }, requestKey));
    const id = result.id ?? result.task_id;
    if (!id) throw new AmuxVideoError("Amux 未返回视频任务编号");
    return id;
  }

  async retrieve(id: string): Promise<{ status: "pending" | "failed" | "succeeded"; videoUrl?: string; errorCode?: string }> {
    const result = task.parse(await this.request(`/tasks/${encodeURIComponent(id)}`));
    if (result.status === "succeeded") {
      const videoUrl = result.output?.videos?.[0]?.url;
      return videoUrl ? { status: "succeeded", videoUrl } : { status: "failed" };
    }
    if (result.status === "failed" && result.error?.code === "InvalidParameter" &&
      /^Failed to download media\b/iu.test(result.error.message)) {
      return { status: "failed", errorCode: WAN_MEDIA_UNREACHABLE };
    }
    if (["failed", "expired", "canceled", "cancelled"].includes(result.status)) return { status: "failed" };
    return { status: "pending" };
  }

  async download(value: string): Promise<Buffer> {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || (
      !(url.hostname === "amux.ai" || url.hostname.endsWith(".amux.ai")) && !this.outputOrigins.has(url.origin)
    )) throw new AmuxVideoError("视频产物域名尚未加入读取配置");
    return downloadVideoFile(url, this.transport);
  }
}

export async function downloadVideoFile(url: URL, transport: typeof fetch): Promise<Buffer> {
    const response = await transport(url, {
      headers: { Accept: "video/mp4, application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > FETCHED_VIDEO_LIMIT) {
      await response.body?.cancel();
      throw new AmuxVideoError("无法读取供应商视频文件", response.status);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        size += chunk.byteLength;
        if (size > FETCHED_VIDEO_LIMIT) throw new AmuxVideoError("视频超出处理大小");
        chunks.push(chunk);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const bytes = Buffer.concat(chunks, size);
    if (bytes.length < 16 || bytes.toString("ascii", 4, 8) !== "ftyp") {
      throw new AmuxVideoError("供应商返回的文件不是 MP4");
    }
    return bytes;
}
