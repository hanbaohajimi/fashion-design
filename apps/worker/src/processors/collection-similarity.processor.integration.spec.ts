import {
  DesignAssetOperation,
  SimilarityAnalysisStatus,
  prisma,
} from "@fashion/db";
import { afterAll, describe, expect, it } from "vitest";

import {
  createCollectionSimilarityProcessor,
  markCollectionSimilarityFailed,
} from "./collection-similarity.processor";

describe("collection similarity persistence integration", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("3 个 Look 生成 3 条矩阵分数并把最低分写回 collection_looks", async () => {
    const fixture = await createFixture();
    const process = createCollectionSimilarityProcessor({
      database: prisma,
      embedder: {
        async embed(url) {
          if (url.endsWith("look-1.png")) return [1, 0];
          if (url.endsWith("look-2.png")) return [0.8, 0.6];
          return [0, 1];
        },
      },
    });

    try {
      await process({
        collectionId: fixture.collectionId,
        designAssetId: fixture.assetIds[2],
      });
      const [looks, pairs] = await Promise.all([
        prisma.collectionLook.findMany({
          where: { collectionId: fixture.collectionId },
          orderBy: { ordinal: "asc" },
        }),
        prisma.collectionLookSimilarity.findMany({
          where: { collectionId: fixture.collectionId },
          orderBy: [{ leftAssetId: "asc" }, { rightAssetId: "asc" }],
        }),
      ]);

      expect(pairs).toHaveLength(3);
      expect(pairs.map((pair) => pair.score).sort()).toEqual([0, 0.6, 0.8]);
      expect(looks).toHaveLength(3);
      expect(looks.map((look) => look.analysisStatus)).toEqual([
        SimilarityAnalysisStatus.READY,
        SimilarityAnalysisStatus.READY,
        SimilarityAnalysisStatus.READY,
      ]);
      expect(looks.map((look) => look.similarityScore)).toEqual([0, 0.6, 0]);
      const fourthId = await appendLook(fixture, 4);
      await expect(process({ collectionId: fixture.collectionId, designAssetId: fourthId }))
        .resolves.toMatchObject({ lookCount: 4, pairCount: 6 });
      const extended = await prisma.collectionLook.findMany({
        where: { collectionId: fixture.collectionId }, orderBy: { ordinal: "asc" },
      });
      expect(extended.slice(0, 3).map(({ updatedAt }) => updatedAt)).toEqual(looks.map(({ updatedAt }) => updatedAt));
      expect(extended.map(({ similarityScore }) => similarityScore)).toEqual([0, 0.6, 0, 0]);
      expect(extended[3]).toMatchObject({ designAssetId: fourthId, analysisStatus: SimilarityAnalysisStatus.READY });
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("新增款分析失败时保留已完成的矩阵、其他款的在途任务及设计师的保留决定", async () => {
    const fixture = await createFixture();
    const { collectionId } = fixture;
    const readPairs = () => prisma.collectionLookSimilarity.findMany({
      where: { collectionId },
      orderBy: [{ leftAssetId: "asc" }, { rightAssetId: "asc" }],
    });
    const readLooks = () => prisma.collectionLook.findMany({
      where: { collectionId },
      orderBy: { ordinal: "asc" },
      select: { analysisStatus: true, similarityScore: true, warningIgnored: true },
    });
    try {
      const initial = createCollectionSimilarityProcessor({
        database: prisma, embedder: { async embed() { return [1, 0]; } },
      });
      await initial({ collectionId, designAssetId: fixture.assetIds[2] });
      const initialPairs = await readPairs();
      const brokenJob = { collectionId, designAssetId: await appendLook(fixture, 4) };
      const otherJob = { collectionId, designAssetId: await appendLook(fixture, 5) };
      const broken = createCollectionSimilarityProcessor({
        database: prisma,
        embedder: { async embed(url) {
          if (url.endsWith("/look-4.png")) throw new Error("款式图片读取失败");
          return [1, 0];
        } },
      });
      const other = createCollectionSimilarityProcessor({
        database: prisma,
        embedder: { async embed(url) {
          if (url.endsWith("/look-5.png")) {
            await expect(broken(brokenJob)).rejects.toThrow("款式图片读取失败");
            await markCollectionSimilarityFailed(prisma, { data: brokenJob, finishedOn: Date.now() });
            expect(await readPairs()).toEqual(initialPairs);
            const during = await readLooks();
            expect(during.map((look) => look.analysisStatus)).toEqual([
              "READY", "READY", "READY", "FAILED", "RUNNING",
            ]);
            expect(during.map((look) => look.similarityScore)).toEqual([1, 1, 1, null, null]);
            await prisma.collectionLook.update({
              where: { designAssetId: fixture.assetIds[0] }, data: { warningIgnored: true },
            });
          }
          return [0, 1];
        } },
      });

      await expect(other(otherJob)).resolves.toMatchObject({ lookCount: 5, pairCount: 10 });
      await markCollectionSimilarityFailed(prisma, { data: brokenJob, finishedOn: Date.now() });
      const completed = await readLooks();
      expect(completed.every((look) => look.analysisStatus === "READY" && look.similarityScore === 1)).toBe(true);
      expect(completed[0]?.warningIgnored).toBe(true);
      expect(await readPairs()).toHaveLength(10);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("相同款数下图源在计算途中变更时，旧任务保留原有成绩和矩阵", async () => {
    const fixture = await createFixture();
    const job = { collectionId: fixture.collectionId, designAssetId: fixture.assetIds[2] };
    const where = { collectionId: job.collectionId };
    try {
      const initial = createCollectionSimilarityProcessor({
        database: prisma, embedder: { async embed() { return [1, 0]; } },
      });
      await initial(job);
      const original = await prisma.collectionLookSimilarity.findMany({
        where, orderBy: [{ leftAssetId: "asc" }, { rightAssetId: "asc" }],
      });
      await prisma.collectionLook.update({ where: { designAssetId: job.designAssetId }, data: { analysisStatus: "PENDING" } });
      const stale = createCollectionSimilarityProcessor({
        database: prisma,
        embedder: { async embed(url) {
          if (url.endsWith("/look-3.png")) {
            await prisma.designAsset.update({
              where: { id: fixture.assetIds[2] }, data: { url: "https://cdn.test/replaced.png" },
            });
            return [0, 1];
          }
          return [1, 0];
        } },
      });

      await expect(stale(job)).rejects.toThrow("系列 Look 集合已变化");
      await markCollectionSimilarityFailed(prisma, { data: job, finishedOn: Date.now() });
      expect(await prisma.collectionLookSimilarity.findMany({
        where, orderBy: [{ leftAssetId: "asc" }, { rightAssetId: "asc" }],
      })).toEqual(original);
      const looks = await prisma.collectionLook.findMany({ where });
      expect(looks.every((look) => look.similarityScore === 1 &&
        look.analysisStatus === (look.designAssetId === job.designAssetId ? "FAILED" : "READY"))).toBe(true);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });
});

async function createFixture(): Promise<{
  readonly assetIds: readonly [string, string, string];
  readonly collectionId: string;
  readonly projectId: string;
  readonly userId: string;
}> {
  const user = await prisma.user.create({
    data: {
      email: `collection-similarity-${crypto.randomUUID()}@example.com`,
      ownedWorkspaces: {
        create: {
          name: "Similarity workspace",
          projects: { create: { name: "Similarity project" } },
        },
      },
    },
    include: {
      ownedWorkspaces: { include: { projects: true } },
    },
  });
  const projectId = user.ownedWorkspaces[0]?.projects[0]?.id;
  if (!projectId) throw new Error("测试项目创建失败");
  const assetIds = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ] as const;
  await prisma.$transaction(
    assetIds.map((id, index) =>
      prisma.designAsset.create({
        data: {
          id,
          operation: DesignAssetOperation.GENERATED,
          projectId,
          rootAssetId: id,
          url: `https://cdn.test/look-${index + 1}.png`,
        },
      }),
    ),
  );
  const collection = await prisma.collection.create({
    data: {
      dna: {
        create: {
          fabrics: [],
          moodWords: [],
          palette: [],
          referenceFileIds: [],
          silhouettes: [],
        },
      },
      heroAssetId: assetIds[0],
      looks: {
        create: assetIds.map((designAssetId, index) => ({
          designAssetId,
          isHero: index === 0,
          ordinal: index + 1,
        })),
      },
      name: "Similarity collection",
      projectId,
    },
  });
  return {
    assetIds,
    collectionId: collection.id,
    projectId,
    userId: user.id,
  };
}

async function appendLook(fixture: { collectionId: string; projectId: string }, ordinal: number) {
  const id = crypto.randomUUID();
  await prisma.designAsset.create({
    data: {
      id,
      collectionLook: { create: { collectionId: fixture.collectionId, ordinal } },
      operation: DesignAssetOperation.GENERATED,
      projectId: fixture.projectId,
      rootAssetId: id,
      url: `https://cdn.test/look-${ordinal}.png`,
    },
  });
  return id;
}
