import { describe, expect, it, vi } from "vitest";
import { CollectionEmbeddingCache } from "./collection-embedding-cache";
import { generationOutputKeys } from "./generation-output-cleanup";

const original = "s3://originals/user/188c9665-91e9-42ff-a47b-13ed8906a10e/source";
const generated = (attempt: number) =>
  `s3://${generationOutputKeys("user", "task", attempt, 0).contentKey}`;

describe("系列图片特征缓存", () => {
  it("隔离项目、资产、对象版本和模型实例", async () => {
    const embed = vi.fn(async () => [1, 0]);
    const cache = new CollectionEmbeddingCache({ embed });
    await cache.embed("first", "a", original);
    await cache.embed("first", "a", original);
    await cache.embed("second", "a", original);
    await cache.embed("second", "b", original);
    await cache.embed("first", "a", generated(1));
    await cache.embed("first", "a", generated(2));
    await cache.embed("first", "a", generated(2));
    expect(embed).toHaveBeenCalledTimes(5);

    const otherEmbed = vi.fn(async () => [0, 1]);
    const other = new CollectionEmbeddingCache({ embed: otherEmbed });
    expect(await other.embed("first", "a", original)).toEqual([0, 1]);
    expect(otherEmbed).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://example.test/look.png",
    "s3://generated/user/task-1/source",
    "s3://generated/user/task-1/attempt-1/thumbnail-1024.webp",
    "s3://fitting-room/projects/p/a.webp",
    "s3://transforms/p/transform-a.png",
    "s3://originals/user/legacy/source",
  ])("逐次读取未绑定内容版本的地址 %s", async (url) => {
    const embed = vi.fn().mockResolvedValueOnce([1, 0]).mockResolvedValueOnce([0, 1]);
    const cache = new CollectionEmbeddingCache({ embed });
    expect(await cache.embed("project", "asset", url)).toEqual([1, 0]);
    expect(await cache.embed("project", "asset", url)).toEqual([0, 1]);
    expect(embed).toHaveBeenCalledTimes(2);
  });

  it("失败和无效向量可重试，成功后再复用", async () => {
    const embed = vi.fn().mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce([Number.NaN]).mockResolvedValueOnce([0]).mockResolvedValue([1]);
    const cache = new CollectionEmbeddingCache({ embed });
    const load = () => cache.embed("project", "asset", original);
    await expect(load()).rejects.toThrow("读取失败");
    await expect(load()).rejects.toThrow("无效");
    await expect(load()).rejects.toThrow("无效");
    await expect(load()).resolves.toEqual([1]);
    await expect(load()).resolves.toEqual([1]);
    expect(embed).toHaveBeenCalledTimes(4);
  });

  it("超出容量后淘汰最久未访问的特征", async () => {
    const embed = vi.fn(async () => [1, 0]);
    const cache = new CollectionEmbeddingCache({ embed });
    const load = (index: number) => cache.embed("project", String(index), original);
    for (let index = 0; index < 512; index++) await load(index);
    await load(0);
    await load(512);
    await load(0);
    expect(embed).toHaveBeenCalledTimes(513);
    await load(1);
    expect(embed).toHaveBeenCalledTimes(514);
  });

  it("兼容超过缓存维度上限的模型，并控制常驻内存", async () => {
    const large = Array<number>(2_049).fill(1);
    const embed = vi.fn(async () => large);
    const cache = new CollectionEmbeddingCache({ embed });
    expect(await cache.embed("project", "asset", original)).toBe(large);
    expect(await cache.embed("project", "asset", original)).toBe(large);
    expect(embed).toHaveBeenCalledTimes(2);
  });
});
