import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { acceptsPngDisplay, displayHeif } from "./heif-display";
import { MAX_IMAGE_BYTES } from "./files.schemas";
import { readPrivateRaster } from "./private-raster";

function stored(contentType: string, contentLength: number) {
  return {
    head: vi.fn().mockResolvedValue({ contentType, contentLength }),
    readPrefix: vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3])),
  };
}

describe("private raster reads", () => {
  it("仅为明确接受 PNG 的浏览器图像请求协商预览，通用读取仍能下载原件", () => {
    expect(acceptsPngDisplay("image/avif,image/webp,image/apng,image/*,*/*;q=0.8")).toBe(true);
    expect(acceptsPngDisplay("image/png")).toBe(true);
    expect(acceptsPngDisplay("image/png;q=0,image/*")).toBe(false);
    expect(acceptsPngDisplay("*/*")).toBe(false);
    expect(acceptsPngDisplay("image/heic")).toBe(false);
  });

  it("全分辨率预览只转码一次，每次仍复核原件，普通读取返回 HEIC 字节", async () => {
    const source = await readFile(resolve(__dirname, "../../../../../tests/fixtures/upload/full-resolution-panel.heic"));
    const head = { contentType: "image/heic", contentLength: source.length, checksumSha256: createHash("sha256").update(source).digest("base64") };
    const storage = { head: vi.fn().mockResolvedValue(head), readPrefix: vi.fn().mockResolvedValue(source) };
    const previews = await Promise.all([1, 2].map(() => readPrivateRaster(storage, "authorized-original", true)));
    const repeated = await readPrivateRaster(storage, "authorized-original", true);
    expect(storage.head).toHaveBeenCalledTimes(3);
    expect(storage.readPrefix).toHaveBeenCalledTimes(1);
    expect(repeated.contentType).toBe("image/png");
    expect(previews.every(preview => preview.body.equals(repeated.body))).toBe(true);
    expect(await sharp(repeated.body).metadata()).toMatchObject({ format: "png", width: 864, height: 1536, hasAlpha: true });
    expect((await readPrivateRaster(storage, "authorized-original")).body).toEqual(source);
    storage.head.mockResolvedValueOnce({ ...head, checksumSha256: "different" });
    await expect(readPrivateRaster(storage, "authorized-original", true)).rejects.toMatchObject({ status: 503 });
    storage.head.mockRejectedValueOnce(Object.assign(new Error("unavailable"), { name: "NoSuchKey" }));
    await expect(readPrivateRaster(storage, "authorized-original", true)).rejects.toMatchObject({ status: 404 });
  });

  it("繁忙时限制排队，等待中的预览不提前读取大文件，失败后释放名额", async () => {
    let unblock: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { unblock = resolve; });
    const read = vi.fn(async () => { await gate; return Buffer.from("not an image"); });
    const pending = Array.from({ length: 8 }, (_, i) => displayHeif(`pending-${i}`, undefined, read));
    try {
      await Promise.resolve();
      expect(read).toHaveBeenCalledTimes(1);
      expect(() => displayHeif("extra", undefined, read)).toThrow("原图预览正在处理");
    } finally { unblock(); }
    const results = await Promise.allSettled(pending);
    expect(results).toHaveLength(8);
    for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: { status: 422 } });
    await expect(displayHeif("after", undefined, read)).rejects.toMatchObject({ status: 422 });
  });
  it("returns the exact bounded bytes and raster MIME type", async () => {
    const storage = stored("image/webp", 3);
    const image = await readPrivateRaster(storage, "picture.webp");
    expect(image).toEqual({ body: Buffer.from([1, 2, 3]), contentType: "image/webp" });
    expect(storage.readPrefix).toHaveBeenCalledWith("picture.webp", 3);
  });

  it.each([
    ["image/svg+xml", 3, 415],
    ["image/png", MAX_IMAGE_BYTES + 1, 413],
  ] as const)("rejects unsafe type or size before reading %s", async (type, size, status) => {
    const storage = stored(type, size);
    await expect(readPrivateRaster(storage, "image")).rejects.toMatchObject({ status });
    expect(storage.readPrefix).not.toHaveBeenCalled();
  });

  it("rejects truncated data before returning the response", async () => {
    await expect(readPrivateRaster(stored("image/png", 4), "picture.png"))
      .rejects.toMatchObject({ status: 503 });
  });
});
