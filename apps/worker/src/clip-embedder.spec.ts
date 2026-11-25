import { describe, expect, it, vi } from "vitest";
import { ClipImageEmbedder } from "./clip-embedder";
import { readHeicPanel } from "../tests/fixtures/heic-panel";
import sharp from "sharp";

const pipeline = vi.hoisted(() => vi.fn());
const fromBlob = vi.hoisted(() => vi.fn());
vi.mock("@huggingface/transformers", () => ({ pipeline, RawImage: { fromBlob } }));

describe("CLIP 特征提取器", () => {
  it("并发任务共享一次加载，临时故障后重新加载并复用模型", async () => {
    const extractor = new ClipImageEmbedder();
    const dispose = vi.fn();
    const infer = vi.fn()
      .mockResolvedValueOnce({ data: [3, 4], dispose })
      .mockResolvedValueOnce({ data: [0, 0], dispose });
    pipeline
      .mockRejectedValueOnce(new Error("模型下载中断"))
      .mockResolvedValueOnce(infer);
    const url = "https://images.test/look.png";

    const failures = await Promise.allSettled([extractor.embed(url), extractor.embed(url)]);
    expect(failures.map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(pipeline).toHaveBeenCalledOnce();

    await expect(extractor.embed(url)).resolves.toEqual([0.6, 0.8]);
    await expect(extractor.embed(url)).rejects.toThrow("无效的图像特征");
    expect(pipeline).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("将私有 HEIC 按显示方向转给 CLIP，保留款图颜色", async () => {
    let pixels: Buffer | undefined;
    fromBlob.mockImplementation(async (blob: Blob) => {
      pixels = Buffer.from(await blob.arrayBuffer());
      return "decoded-private-image";
    });
    const infer = vi.fn().mockResolvedValue({ data: [0, 2], dispose: vi.fn() });
    pipeline.mockResolvedValueOnce(infer);
    const get = vi.fn(readHeicPanel);
    const extractor = new ClipImageEmbedder({ get });
    expect(await extractor.embed("s3://originals/test/heic/source")).toEqual([0, 1]);
    expect(get).toHaveBeenCalledWith("originals/test/heic/source");
    expect(infer).toHaveBeenCalledWith("decoded-private-image");
    if (!pixels) throw new Error("CLIP 未取得图像");
    expect(await sharp(pixels).metadata()).toMatchObject({ width: 160, height: 320, format: "png", channels: 3 });
    const red = await sharp(pixels).extract({ left: 120, top: 80, width: 1, height: 1 }).raw().toBuffer();
    expect(red[0]).toBeGreaterThan(180);
    expect(red[2]).toBeLessThan(80);
  });
});
