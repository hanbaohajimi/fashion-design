import type { ImageEmbedder } from "../clip-embedder";

// 上传原图的 UUID 绑定固定 SHA-256，生成原图按独占的生成尝试写入不同对象。
const uploadedOriginal = /^s3:\/\/originals\/[\w-]+\/[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\/source$/;
const generatedOriginal = /^s3:\/\/generated\/[\w-]+\/[\w-]+-[1-9]\d*\/attempt-[1-9]\d*\/source$/;
const MAX_ENTRIES = 512;
const MAX_EMBEDDING_DIMENSIONS = 2_048;

/** 每个实例只服务于一个模型，处理器重建后从空缓存开始。 */
export class CollectionEmbeddingCache {
  private readonly entries = new Map<string, readonly number[]>();

  constructor(private readonly embedder: ImageEmbedder) {}

  async embed(projectId: string, assetId: string, url: string): Promise<readonly number[]> {
    if (!uploadedOriginal.test(url) && !generatedOriginal.test(url)) {
      return this.embedder.embed(url);
    }

    const key = JSON.stringify([projectId, assetId, url]);
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached;
    }

    const vector = await this.embedder.embed(url);
    if (!vector.every(Number.isFinite) || !vector.some((value) => value !== 0)) {
      throw new Error("CLIP 返回了无效的图像特征");
    }
    if (vector.length <= MAX_EMBEDDING_DIMENSIONS) {
      this.entries.set(key, vector);
      if (this.entries.size > MAX_ENTRIES) {
        const oldest = this.entries.keys().next();
        if (!oldest.done) this.entries.delete(oldest.value);
      }
    }
    return vector;
  }
}
