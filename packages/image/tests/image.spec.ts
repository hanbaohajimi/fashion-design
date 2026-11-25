import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { expect, it } from "vitest";
import { detectHeifMime, isHeifImage, openUprightImage, renderHeifDisplayPng } from "../dist";

const fixture = (name: string) => readFile(new URL(`../../../tests/fixtures/upload/${name}.heic`, import.meta.url));
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

it("取消参考图请求会结束解码线程，原文件仍可使用", async () => {
  const input = await fixture("full-resolution-panel");
  const original = sha(input);
  const abort = new AbortController();
  const pending = renderHeifDisplayPng(input, 60_000, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(sha(input)).toBe(original);
  await expect(renderHeifDisplayPng(input, 60_000, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it("从原图解码 1536 像素长边，保留旋转后的色块位置、半透明和单像素纹理", async () => {
  const input = await fixture("full-resolution-panel");
  const decoded = await openUprightImage(input);
  expect(decoded).toMatchObject({ width: 864, height: 1536, orientation: 1, format: "heif" });
  const { data, info } = await decoded.image.raw().toBuffer({ resolveWithObject: true });
  expect(info).toMatchObject({ width: 864, height: 1536, channels: 4 });
  const at = (x: number, y: number) => {
    const index = (y * info.width + x) * 4;
    return Array.from(data.subarray(index, index + 4));
  };
  const expected = [[32, 61, 193, 255], [197, 46, 48, 255], [227, 194, 41, 255], [36, 161, 67, 128]];
  const actual = [at(216, 384), at(648, 384), at(216, 1152), at(648, 1152)];
  actual.forEach((rgba, i) => rgba.forEach((channel, j) => expect(Math.abs(channel - Number(expected[i]?.[j]))).toBeLessThanOrEqual(5)));
  for (let y = 83; y < 101; y += 3) {
    expect(Number(at(800, y)[1]) - Number(at(800, y + 1)[1])).toBeGreaterThan(130);
  }
});

it("限制正立输出的矩形或最长边，保留原始尺寸并避免放大", async () => {
  const input = await fixture("color-panel-mif1");
  for (const [bounds, expected] of [
    [{ maxEdge: 256 }, [128, 256]],
    [{ fitInside: { width: 90, height: 130 } }, [65, 130]],
    [{ maxEdge: 1024 }, [160, 320]],
  ] as const) {
    const decoded = await openUprightImage(input, bounds);
    expect([decoded.width, decoded.height]).toEqual([160, 320]);
    const { info } = await decoded.image.png().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual(expected);
  }
  await expect(openUprightImage(input, { limitInputPixels: 100 })).rejects.toThrow("像素数量超过处理上限");
  await expect(openUprightImage(input, { maxEdge: 0 })).rejects.toThrow("尺寸上限无效");
});

it("普通 JPEG 保留原管线的正立像素与方向信息", async () => {
  const source = await sharp({ create: { width: 15, height: 21, channels: 3, background: "#384577" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  expect(isHeifImage(source)).toBe(false);
  const decoded = await openUprightImage(source);
  expect(decoded).toMatchObject({ width: 21, height: 15, orientation: 6, format: "jpeg" });
  expect(await decoded.image.raw().toBuffer()).toEqual(await sharp(source).autoOrient().raw().toBuffer());
});

it("识别兼容 HEVC 品牌，区分 AV1 和不完整的 ftyp", async () => {
  const source = await fixture("color-panel-mif1");
  expect(detectHeifMime(source)).toBe("image/heic");
  expect(detectHeifMime(source, "image/heif")).toBe("image/heif");
  const avif = Buffer.from(source);
  avif.write("avif", 16, "ascii");
  expect(isHeifImage(avif)).toBe(false);
  expect(isHeifImage(source.subarray(0, 16))).toBe(false);
});

it("预览线程生成原图分辨率的无损 PNG，切片输入和邻近字节不被转移", async () => {
  const source = await fixture("full-resolution-panel");
  const pooled = Buffer.concat([Buffer.from("left"), source, Buffer.from("right")]);
  const hash = sha(pooled);
  const png = await renderHeifDisplayPng(pooled.subarray(4, 4 + source.length));
  expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: 864, height: 1536, hasAlpha: true });
  expect(sha(await sharp(png).raw().toBuffer())).toBe(sha(await (await openUprightImage(source)).image.raw().toBuffer()));
  expect(sha(pooled)).toBe(hash);
});

it("预览线程在超时或损坏图像后释放，下一张图片仍能转换", async () => {
  const input = await fixture("color-panel-mif1");
  await expect(renderHeifDisplayPng(input, 1)).rejects.toThrow("转换超时");
  await expect(renderHeifDisplayPng(input.subarray(0, input.readUInt32BE(0)))).rejects.toThrow("HEIF 图片无法解码");
  await expect(renderHeifDisplayPng(input)).resolves.toBeInstanceOf(Buffer);
});
