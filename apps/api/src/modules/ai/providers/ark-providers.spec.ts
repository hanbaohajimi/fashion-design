import {
  AMUX_WAN_ORBIT_MODEL, ARK_IMAGE_MODEL, ARK_VIDEO_MODEL, ARK_VIDEO_PORTRAIT_REJECTED, WAN_MEDIA_UNREACHABLE,
  AmuxWanVideo, ArkClient, ArkSeedanceVideo, ArkSeedream,
} from "@fashion/ai";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

const key = () => "ark-fixture";
const response = (body: unknown) => Response.json(body);
const image = () => sharp({
  create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } },
}).png().toBuffer();

describe("方舟 Seedream", () => {
  it("首次提交走 Seedream，发送私有参考图和蒙版并返回透明 PNG", async () => {
    const png = await image();
    const load = vi.fn(async () => ({ bytes: png, contentType: "image/png", filename: "input.png" }));
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response({ data: [{ b64_json: png.toString("base64") }] }));
    const provider = new ArkSeedream(load, new ArkClient(transport, key));
    const job = await provider.submit({
      taskType: "inpaint", prompt: "更换衣领颜色", width: 512, height: 512, background: "transparent",
      referenceImageUrl: "https://storage.example.com/front", maskImageUrl: "https://storage.example.com/mask",
    }, new AbortController().signal);
    const [url, options] = transport.mock.calls[0] ?? [];
    expect(url).toBe("https://ark.cn-beijing.volces.com/api/v3/images/generations");
    const payload = JSON.parse(String(options?.body));
    expect(payload).toMatchObject({ model: ARK_IMAGE_MODEL, background: "transparent", output_format: "png", size: "960x960" });
    expect(payload.image).toEqual([expect.stringMatching(/^data:image\/webp;base64,/u), expect.stringMatching(/^data:image\/png;base64,/u)]);
    expect(payload.prompt).toContain("attachment 2 only as the edit mask");
    expect((await provider.getResult(job)).images[0]?.contentType).toBe("image/png");
  });

  it("扩图发送连续的边缘取色参考，并用原图坐标指示补全范围", async () => {
    const frame = { width: 1280, height: 1024, left: 128, top: 64 };
    const canvas = await sharp({
      create: { width: frame.width, height: frame.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite([{
      input: { create: { width: 1024, height: 896, channels: 4, background: "black" } },
      left: frame.left, top: frame.top,
    }]).png().toBuffer();
    const load = vi.fn(async () => ({ bytes: canvas, contentType: "image/png", filename: "input.png" }));
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response({ data: [{ b64_json: canvas.toString("base64") }] }));
    const provider = new ArkSeedream(load, new ArkClient(transport, key));
    await provider.submit({
      taskType: "inpaint", prompt: "沿原来的浅棕色背景四周扩图",
      width: frame.width, height: frame.height, imageEdit: { intent: "outpaint", outpaint: frame },
      referenceImageUrl: "https://storage.example.com/front", maskImageUrl: "https://storage.example.com/mask",
    }, new AbortController().signal);
    const payload = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    expect(payload.size).toBe("1280x1024");
    expect(payload.background).toBe("opaque");
    expect(payload.image.length).toBe(1);
    const imagePayload = String(payload.image[0]);
    expect(imagePayload.startsWith("data:image/png;base64,")).toBe(true);
    const guide = Buffer.from(imagePayload.slice(imagePayload.indexOf(",") + 1), "base64");
    const corner = await sharp(guide).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    expect([...corner]).toEqual([0, 0, 0, 255]);
    expect(payload.prompt).toContain("<bbox>100 63 900 938</bbox>");
    expect(payload.prompt).toContain("沿原来的浅棕色背景四周扩图");
  });

  it("对最多 16 张的已有请求保留编号，并在方舟失败时返回明确错误", async () => {
    const png = await image();
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: "AccessDenied" } }, { status: 403 }));
    const provider = new ArkSeedream(async () => ({ bytes: png, contentType: "image/png", filename: "image.png" }), new ArkClient(transport, key));
    await expect(provider.submit({
      taskType: "t2i", prompt: "用图 16 的颜色", width: 1024, height: 1024,
      referenceImageUrls: Array.from({ length: 16 }, (_, i) => `https://store.example.test/${i}`),
    }, new AbortController().signal)).rejects.toMatchObject({ code: "AUTH_FAILED", retryable: false });
    const payload = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    expect(payload.image).toHaveLength(10);
    expect(payload.prompt).toContain("original images 10 through 16");
  });
});

describe("方舟 Seedance 转台", () => {
  it("保留方舟的肖像审核原因，并使用同一签名图片提交 Wan 首尾帧", async () => {
    const arkTransport = vi.fn<typeof fetch>().mockResolvedValue(response({
      status: "failed", error: { code: ARK_VIDEO_PORTRAIT_REJECTED },
    }));
    const wanTransport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response({ id: "task_wan-fixture" }))
      .mockResolvedValueOnce(response({ status: "failed",
        error: { code: "InvalidParameter", message: "Failed to download media (media[1], url: https://example.com/input)" },
      }));
    const provider = new ArkSeedanceVideo(new ArkClient(arkTransport, key),
      new AmuxWanVideo("fixture-key", "https://gateway.amux.ai/v1", wanTransport));
    expect(await provider.retrieve("ark:cgt-fixture-id")).toEqual({
      status: "failed", errorCode: ARK_VIDEO_PORTRAIT_REJECTED,
    });

    const url = "https://provider-media.example.com/api/fitting-room/provider-input/orbit?key=fixture";
    expect(await provider.submitWan(url, "固定模特，镜头环绕一周", "wan-retry-key")).toBe("task_wan-fixture");
    const options = wanTransport.mock.calls[0]?.[1];
    expect(options?.headers).toMatchObject({ "Idempotency-Key": "wan-retry-key" });
    expect(JSON.parse(String(options?.body))).toMatchObject({
      model: AMUX_WAN_ORBIT_MODEL,
      media: [{ type: "first_frame", url }, { type: "last_frame", url }],
    });
    expect(await provider.retrieve("task_wan-fixture")).toEqual({ status: "failed", errorCode: WAN_MEDIA_UNREACHABLE });
  });

  it("私有试穿图按首尾帧提交，并区分已保存的旧 Amux 任务", async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response({ id: "cgt-fixture-id" }))
      .mockResolvedValueOnce(response({ status: "succeeded", content: { video_url: "https://result.tos-cn-beijing.volces.com/clip.mp4" } }));
    const amuxTransport = vi.fn<typeof fetch>().mockResolvedValue(response({ status: "failed" }));
    const legacy = new AmuxWanVideo("old-fixture", "https://gateway.amux.ai/v1", amuxTransport);
    const provider = new ArkSeedanceVideo(new ArkClient(transport, key), legacy);
    const id = await provider.submit(await image(), "固定模特，镜头环绕一周");
    expect(id).toBe("ark:cgt-fixture-id");
    const payload = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    expect(payload).toMatchObject({ model: ARK_VIDEO_MODEL, resolution: "720p", duration: 10, generate_audio: false, ratio: "adaptive" });
    expect(payload.content[1].role).toBe("first_frame");
    expect(payload.content[2].role).toBe("last_frame");
    expect(payload.content[1].image_url.url).toBe(payload.content[2].image_url.url);
    expect(await provider.retrieve(id)).toMatchObject({ status: "succeeded" });
    expect(transport.mock.calls[1]?.[0]).toMatch(/\/tasks\/cgt-fixture-id$/u);
    expect(await provider.retrieve("task_legacy-fixture")).toEqual({ status: "failed" });
    expect(amuxTransport.mock.calls[0]?.[0]).toMatch(/\/tasks\/task_legacy-fixture$/u);
    await expect(provider.download(id, "https://example.com/clip.mp4")).rejects.toMatchObject({ status: 400 });
  });
});
