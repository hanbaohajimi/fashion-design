import { describe, expect, it, vi } from "vitest";
import { ClipImageEmbedder } from "./clip-embedder";

const pipeline = vi.hoisted(() => vi.fn());
vi.mock("@huggingface/transformers", () => ({ pipeline, RawImage: {} }));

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
});
