import {
  Prisma,
  SimilarityAnalysisStatus,
  type PrismaClient,
} from "@fashion/db";
import type { CollectionSimilarityJobData } from "@fashion/shared";
import type { Job } from "bullmq";

import type { ImageEmbedder } from "../clip-embedder";
import { CollectionEmbeddingCache } from "./collection-embedding-cache";

type SimilarityDatabase = Pick<
  PrismaClient,
  "$transaction" | "collectionLook" | "collectionLookSimilarity"
>;
export const COLLECTION_SIMILARITY_EMBED_CONCURRENCY = 4;
const lookSources = {
  analysisAttemptId: true,
  analysisStatus: true,
  collection: { select: { projectId: true } },
  designAsset: { select: { projectId: true, url: true } },
  designAssetId: true,
  similarityScore: true,
} satisfies Prisma.CollectionLookSelect;

function isActiveAttempt(status: SimilarityAnalysisStatus) {
  return status === SimilarityAnalysisStatus.PENDING || status === SimilarityAnalysisStatus.RUNNING;
}

export interface CollectionSimilarityProcessorDependencies {
  readonly database: SimilarityDatabase;
  readonly embedder: ImageEmbedder;
}

export function createCollectionSimilarityProcessor({
  database,
  embedder,
}: CollectionSimilarityProcessorDependencies) {
  const embeddingCache = new CollectionEmbeddingCache(embedder);
  return async (
    job: CollectionSimilarityJobData,
  ): Promise<{
    collectionId: string;
    lookCount: number;
    pairCount: number;
    skipped?: true;
  }> => {
    const looks = await database.collectionLook.findMany({
      where: { collectionId: job.collectionId },
      orderBy: { ordinal: "asc" },
      select: lookSources,
    });
    const target = looks.find((look) => look.designAssetId === job.designAssetId);
    if (!target) {
      throw new Error("系列 Look 不存在，无法计算参考相似度");
    }
    const attempt = job.analysisAttemptId ?? null;
    const skipped = { collectionId: job.collectionId, lookCount: looks.length, pairCount: 0, skipped: true } as const;
    if (target.analysisAttemptId !== attempt || !isActiveAttempt(target.analysisStatus)) return skipped;
    if (looks.some((look) => look.designAsset.projectId !== look.collection.projectId)) {
      throw new Error("系列款图不属于当前项目，无法计算相似度");
    }
    // RUNNING also permits a BullMQ retry following a transient inference failure.
    const claimed = await database.collectionLook.updateMany({
      where: {
        collectionId: job.collectionId,
        designAssetId: job.designAssetId,
        analysisAttemptId: attempt,
        analysisStatus: { in: [SimilarityAnalysisStatus.PENDING, SimilarityAnalysisStatus.RUNNING] },
      },
      data: { analysisStatus: SimilarityAnalysisStatus.RUNNING },
    });
    if (!claimed.count) return skipped;
    const embeddings = new Map<string, readonly number[]>();
    for (
      let start = 0;
      start < looks.length;
      start += COLLECTION_SIMILARITY_EMBED_CONCURRENCY
    ) {
      const batch = looks.slice(start, start + COLLECTION_SIMILARITY_EMBED_CONCURRENCY);
      // 单张图失败后，同批推理仍占用模型资源，须等这一批结束才释放队列任务槽位。
      const results = await Promise.allSettled(
        batch.map(async (look) => {
          const embedding = await embeddingCache.embed(
            look.designAsset.projectId,
            look.designAssetId,
            look.designAsset.url,
          );
          embeddings.set(look.designAssetId, embedding);
        }),
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    }

    const pairs: Array<{
      collectionId: string;
      leftAssetId: string;
      rightAssetId: string;
      score: number;
    }> = [];
    const minimumByAsset = new Map<string, number>();
    for (let leftIndex = 0; leftIndex < looks.length; leftIndex += 1) {
      const left = looks[leftIndex];
      if (!left) continue;
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < looks.length;
        rightIndex += 1
      ) {
        const right = looks[rightIndex];
        if (!right) continue;
        const score = cosineSimilarity(
          requireEmbedding(embeddings, left.designAssetId),
          requireEmbedding(embeddings, right.designAssetId),
        );
        const [leftAssetId, rightAssetId] = [
          left.designAssetId,
          right.designAssetId,
        ].sort();
        if (!leftAssetId || !rightAssetId) {
          throw new Error("系列 Look 标识无效");
        }
        pairs.push({
          collectionId: job.collectionId,
          leftAssetId,
          rightAssetId,
          score,
        });
        setMinimum(minimumByAsset, left.designAssetId, score);
        setMinimum(minimumByAsset, right.designAssetId, score);
      }
    }

    const published = await database.$transaction(async (transaction) => {
      await transaction.$queryRaw(
        Prisma.sql`SELECT "id" FROM "collections" WHERE "id" = ${job.collectionId} FOR UPDATE`,
      );
      const currentLooks = await transaction.collectionLook.findMany({
        where: { collectionId: job.collectionId },
        select: lookSources,
      });
      const currentSources = new Map(
        currentLooks.map((look) => [look.designAssetId, look]),
      );
      const currentTarget = currentSources.get(job.designAssetId);
      if (!currentTarget || currentTarget.analysisAttemptId !== attempt || !isActiveAttempt(currentTarget.analysisStatus)) return false;
      if (
        currentSources.size !== looks.length ||
        looks.some((look) => {
          const current = currentSources.get(look.designAssetId);
          return !current || current.analysisAttemptId !== look.analysisAttemptId ||
            current.collection.projectId !== look.collection.projectId ||
            current.designAsset.projectId !== look.designAsset.projectId ||
            current.designAsset.url !== look.designAsset.url;
        })
      ) {
        throw new Error("系列 Look 集合已变化，重新计算参考相似度");
      }
      await transaction.collectionLookSimilarity.deleteMany({
        where: { collectionId: job.collectionId },
      });
      if (pairs.length > 0) {
        await transaction.collectionLookSimilarity.createMany({
          data: pairs,
        });
      }
      for (const look of currentLooks) {
        const similarityScore = minimumByAsset.get(look.designAssetId) ?? null;
        // Other manual attempts own their status. Their score follows the latest matrix.
        const preserveStatus = look.analysisAttemptId !== null && look.designAssetId !== job.designAssetId;
        if (look.similarityScore === similarityScore &&
          (preserveStatus || look.analysisStatus === SimilarityAnalysisStatus.READY)) continue;
        await transaction.collectionLook.update({
          where: { collectionId_designAssetId: { collectionId: job.collectionId, designAssetId: look.designAssetId } },
          data: { ...(preserveStatus ? {} : { analysisStatus: SimilarityAnalysisStatus.READY }), similarityScore },
        });
      }
      return true;
    });

    if (!published) return skipped;
    return {
      collectionId: job.collectionId,
      lookCount: looks.length,
      pairCount: pairs.length,
    };
  };
}

export async function markCollectionSimilarityFailed(
  database: Pick<PrismaClient, "collectionLook">,
  job: Pick<Job<CollectionSimilarityJobData>, "data" | "finishedOn">,
): Promise<void> {
  // BullMQ 对可重试和终止的尝试都会发出 failed，只有终止时才有 finishedOn。
  if (typeof job.finishedOn !== "number") return;
  await database.collectionLook.updateMany({
    where: {
      collectionId: job.data.collectionId,
      designAssetId: job.data.designAssetId,
      analysisAttemptId: job.data.analysisAttemptId ?? null,
      analysisStatus: { in: [SimilarityAnalysisStatus.PENDING, SimilarityAnalysisStatus.RUNNING] },
    },
    data: { analysisStatus: SimilarityAnalysisStatus.FAILED },
  });
}

export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[],
): number {
  if (left.length === 0 || left.length !== right.length) {
    throw new Error("CLIP 特征维度不一致");
  }
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === undefined || rightValue === undefined) {
      throw new Error("CLIP 特征包含无效值");
    }
    dot += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }
  const denominator = Math.sqrt(leftMagnitude * rightMagnitude);
  if (denominator === 0) {
    throw new Error("CLIP 特征不能为零向量");
  }
  return Math.max(-1, Math.min(1, dot / denominator));
}

function requireEmbedding(
  embeddings: ReadonlyMap<string, readonly number[]>,
  assetId: string,
): readonly number[] {
  const embedding = embeddings.get(assetId);
  if (!embedding) {
    throw new Error("CLIP 特征缺失");
  }
  return embedding;
}

function setMinimum(
  scores: Map<string, number>,
  assetId: string,
  score: number,
): void {
  const current = scores.get(assetId);
  scores.set(assetId, current === undefined ? score : Math.min(current, score));
}
