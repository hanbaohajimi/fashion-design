import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

import { createReferenceImageLoader } from "./amux.adapter";

describe("ReferenceImageLoader", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("HEIC 模型参考保留完整正立画幅与透明像素，发送可读格式和对应文件名", async () => {
    const heic = await readFile(resolve(__dirname, "../../../../../../tests/fixtures/upload/full-resolution-panel.heic"));
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(new Uint8Array(heic), { headers: { "Content-Type": "image/heic" } }))));
    const loader = createReferenceImageLoader({ allowedOrigins: ["https://storage.test"] });
    const result = await loader("https://storage.test/source", new AbortController().signal);
    expect(result).toMatchObject({ contentType: "image/png", filename: "reference.png" });
    const { data, info } = await sharp(result.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([864, 1536]);
    expect(data[(1152 * info.width + 648) * 4 + 3]).toBe(128);

    const bounded = createReferenceImageLoader({ allowedOrigins: ["https://storage.test"], maxBytes: heic.length });
    const smaller = await bounded("https://storage.test/source", new AbortController().signal);
    expect(smaller.contentType).toBe("image/webp");
    expect(smaller.bytes.byteLength).toBeLessThanOrEqual(heic.length);
    expect(await sharp(smaller.bytes).metadata()).toMatchObject({ width: 864, height: 1536, hasAlpha: true });
  });

  it("声明为 HEIC 的错误字节在发送到模型前给出可读错误", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("invalid image bytes", { headers: { "Content-Type": "image/heif" } })));
    const loader = createReferenceImageLoader({ allowedOrigins: ["https://storage.test"] });
    await expect(loader("https://storage.test/file", new AbortController().signal))
      .rejects.toMatchObject({ kind: "INVALID_RESPONSE", message: "HEIC 参考图无法解码，请重新选择图片" });
  });

  it("只下载管理员明确允许的对象存储来源", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "Content-Type": "image/png" },
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const loader = createReferenceImageLoader({
      allowedOrigins: ["http://localhost:9000/fashion-assets"],
    });

    await expect(
      loader(
        "http://localhost:9000/fashion-assets/private.png?signature=1",
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({
      contentType: "image/png",
      filename: "private.png",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("拒绝未授权来源且不会发起 SSRF 请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const loader = createReferenceImageLoader({
      allowedOrigins: ["https://assets.example.com"],
    });

    await expect(
      loader(
        "http://169.254.169.254/latest/meta-data",
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ kind: "INVALID_REQUEST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("拒绝超过上限的参考图响应", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          headers: { "Content-Type": "image/png" },
          status: 200,
        }),
      ),
    );
    const loader = createReferenceImageLoader({
      allowedOrigins: ["https://assets.example.com"],
      maxBytes: 3,
    });

    await expect(
      loader(
        "https://assets.example.com/too-large.png",
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  });
});
