import { setImmediate as nextTurn } from "node:timers/promises";
import { SimilarityAnalysisStatus } from "@fashion/db";
import { describe, expect, it, vi } from "vitest";

import {
  cosineSimilarity,
  createCollectionSimilarityProcessor,
  markCollectionSimilarityFailed,
} from "./collection-similarity.processor";

describe("collection similarity processor", () => {
  it("用内存中的 CLIP 特征计算两两余弦值并持久化矩阵与最低分", async () => {
    const looks = [
      {
        designAsset: { projectId: "project-1", url: "https://cdn.test/look-1.png" },
        designAssetId: "asset-a",
      },
      {
        designAsset: { projectId: "project-1", url: "https://cdn.test/look-2.png" },
        designAssetId: "asset-b",
      },
      {
        designAsset: { projectId: "project-1", url: "https://cdn.test/look-3.png" },
        designAssetId: "asset-c",
      },
    ];
    const database = createDatabase(looks);
    const { collectionLook, collectionLookSimilarity } = database;
    const embedder = {
      embed: vi.fn(async (url: string) => {
        if (url.includes("look-1")) return [1, 0];
        if (url.includes("look-2")) return [0.8, 0.6];
        return [0, 1];
      }),
    };
    const process = createCollectionSimilarityProcessor({
      database: database as never,
      embedder,
    });

    const result = await process({
      collectionId: "collection-1",
      designAssetId: "asset-c",
    });

    expect(result).toEqual({
      collectionId: "collection-1",
      lookCount: 3,
      pairCount: 3,
    });
    expect(collectionLook.updateMany).toHaveBeenCalledWith({
      where: {
        collectionId: "collection-1",
        designAssetId: "asset-c",
        analysisAttemptId: null,
        analysisStatus: { in: [SimilarityAnalysisStatus.PENDING, SimilarityAnalysisStatus.RUNNING] },
      },
      data: { analysisStatus: SimilarityAnalysisStatus.RUNNING },
    });
    expect(collectionLookSimilarity.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          leftAssetId: "asset-a",
          rightAssetId: "asset-b",
          score: 0.8,
        }),
        expect.objectContaining({
          leftAssetId: "asset-a",
          rightAssetId: "asset-c",
          score: 0,
        }),
        expect.objectContaining({
          leftAssetId: "asset-b",
          rightAssetId: "asset-c",
          score: 0.6,
        }),
      ]),
    });
    expect(collectionLook.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          analysisStatus: SimilarityAnalysisStatus.READY,
          similarityScore: 0,
        },
        where: {
          collectionId_designAssetId: {
            collectionId: "collection-1",
            designAssetId: "asset-a",
          },
        },
      }),
    );
  });

  it("拒绝维度不一致或零向量，避免写入伪相似度", () => {
    expect(() => cosineSimilarity([1], [1, 2])).toThrow("CLIP 特征维度不一致");
    expect(() => cosineSimilarity([0, 0], [1, 0])).toThrow(
      "CLIP 特征不能为零向量",
    );
  });

  it.each([
    ["替换款式", { designAssetId: "asset-replacement" }],
    ["更换图源", { designAsset: { projectId: "project-1", url: "s3://new/source.png" } }],
  ] as const)("分析期间%s，即使款数相同也不覆盖原有矩阵", async (_scenario, change) => {
    const looks = createLooks(2);
    const database = createDatabase(looks);
    database.collectionLook.findMany
      .mockResolvedValueOnce(looks.map(asLookRow))
      .mockResolvedValueOnce(looks.map((look, index) => asLookRow(index === 1 ? { ...look, ...change } : look)));
    const process = createCollectionSimilarityProcessor({
      database: database as never,
      embedder: { embed: vi.fn().mockResolvedValue([1, 0]) },
    });

    await expect(process({ collectionId: "collection-1", designAssetId: "asset-0" }))
      .rejects.toThrow("系列 Look 集合已变化");
    expect(database.collectionLookSimilarity.deleteMany).not.toHaveBeenCalled();
    expect(database.collectionLook.update).not.toHaveBeenCalled();
  });

  it("已移出系列的请求款不会触发其余款式的分析", async () => {
    const database = createDatabase(createLooks(2));
    const embed = vi.fn().mockResolvedValue([1, 0]);
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed } });

    await expect(process({ collectionId: "collection-1", designAssetId: "removed" }))
      .rejects.toThrow("系列 Look 不存在");
    expect(database.collectionLook.updateMany).not.toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
  });

  it("重试期间保留分析状态，队列提前终止时只标记本款失败", async () => {
    const database = createDatabase(createLooks(2));
    const data = { collectionId: "collection-1", designAssetId: "asset-0" };
    await markCollectionSimilarityFailed(database as never, { data });
    expect(database.collectionLook.updateMany).not.toHaveBeenCalled();

    await markCollectionSimilarityFailed(database as never, { data, finishedOn: Date.now() });
    expect(database.collectionLook.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        collectionId: data.collectionId,
        designAssetId: data.designAssetId,
        analysisAttemptId: null,
        analysisStatus: { in: [SimilarityAnalysisStatus.PENDING, SimilarityAnalysisStatus.RUNNING] },
      },
      data: { analysisStatus: SimilarityAnalysisStatus.FAILED },
    });
  });

  it.each([
    ["旧投递在分析开始前到达", false, undefined],
    ["旧投递在新操作受理后完成推理", true, undefined],
    ["旧手动分析在新操作受理后完成推理", true, "previous"],
  ] as const)("%s，不能推进新请求或覆盖已有矩阵", async (_scenario, late, previous) => {
    const looks = createLooks(2);
    const database = createDatabase(looks);
    const snapshot = looks.map((look) => asLookRow({ ...look, analysisAttemptId: previous ?? null }));
    const replacement = snapshot.map((look, index) => index === 0 ? { ...look, analysisAttemptId: "new" } : look);
    if (late) database.collectionLook.findMany.mockResolvedValueOnce(snapshot);
    database.collectionLook.findMany.mockResolvedValue(replacement);
    const embed = vi.fn().mockResolvedValue([1, 0]);
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed } });
    const result = await process({ collectionId: "c", designAssetId: "asset-0", ...(previous && { analysisAttemptId: previous }) });
    expect(result.skipped).toBe(true);
    expect(embed).toHaveBeenCalledTimes(late ? 2 : 0);
    expect(database.collectionLookSimilarity.deleteMany).not.toHaveBeenCalled();
    expect(database.collectionLook.update).not.toHaveBeenCalled();
  });

  it("同系列另一款在计算中发起新分析时，本轮矩阵不能提前覆盖新请求", async () => {
    const looks = createLooks(2).map(asLookRow);
    const database = createDatabase(looks);
    database.collectionLook.findMany.mockResolvedValueOnce(looks).mockResolvedValueOnce(
      looks.map((look, i) => i === 1 ? { ...look, analysisAttemptId: "new" } : look),
    );
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed: vi.fn().mockResolvedValue([1, 0]) } });
    await expect(process({ collectionId: "c", designAssetId: "asset-0" })).rejects.toThrow("系列 Look 集合已变化");
    expect(database.collectionLookSimilarity.deleteMany).not.toHaveBeenCalled();
    expect(database.collectionLook.update).not.toHaveBeenCalled();
  });

  it("分析同系列其他款时，保留已受理的手动请求状态，同时同步完整矩阵的分数", async () => {
    const looks = createLooks(2).map((look, i) => asLookRow({ ...look, analysisAttemptId: i === 1 ? "other" : null }));
    const database = createDatabase(looks);
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed: vi.fn().mockResolvedValue([1, 0]) } });
    await expect(process({ collectionId: "c", designAssetId: "asset-0" })).resolves.toMatchObject({ pairCount: 1 });
    expect(database.collectionLook.update).toHaveBeenCalledWith({
      where: { collectionId_designAssetId: { collectionId: "c", designAssetId: "asset-1" } },
      data: { similarityScore: 1 },
    });
  });

  it("当其他款的分数和状态都没变，保留用户看到的行版本", async () => {
    const looks = createLooks(2).map((look, i) => asLookRow({ ...look, analysisAttemptId: i === 1 ? "manual" : null,
      analysisStatus: i === 1 ? SimilarityAnalysisStatus.FAILED : SimilarityAnalysisStatus.PENDING, similarityScore: 1 }));
    const database = createDatabase(looks);
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed: vi.fn().mockResolvedValue([1, 0]) } });
    await expect(process({ collectionId: "c", designAssetId: "asset-0" })).resolves.toMatchObject({ pairCount: 1 });
    expect(database.collectionLook.update).toHaveBeenCalledExactlyOnceWith({
      where: { collectionId_designAssetId: { collectionId: "c", designAssetId: "asset-0" } },
      data: { analysisStatus: SimilarityAnalysisStatus.READY, similarityScore: 1 },
    });
  });

  it.each([SimilarityAnalysisStatus.FAILED, SimilarityAnalysisStatus.READY])("已到达 %s 的相同手动任务重投时跳过模型和矩阵", async (analysisStatus) => {
    const database = createDatabase(createLooks(2).map((look) => ({ ...look, analysisAttemptId: "attempt", analysisStatus })));
    const embed = vi.fn();
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed } });
    await expect(process({ collectionId: "c", designAssetId: "asset-0", analysisAttemptId: "attempt" })).resolves.toMatchObject({ skipped: true });
    expect(embed).not.toHaveBeenCalled();
    expect(database.collectionLook.updateMany).not.toHaveBeenCalled();
  });

  it("系列内有来自其他项目的款图时，直接拒绝整轮模型读取", async () => {
    const looks = createLooks(2);
    const database = createDatabase(looks.map((look, i) => ({ ...look, designAsset: { ...look.designAsset, projectId: i === 1 ? "foreign" : "project-1" } })));
    const embed = vi.fn();
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed } });
    await expect(process({ collectionId: "c", designAssetId: "asset-0" })).rejects.toThrow("不属于当前项目");
    expect(embed).not.toHaveBeenCalled();
  });

  it("追加款式只提取新原图，同时完整写回新矩阵和原款最低分", async () => {
    const generatedLook = (index: number) => ({
      designAssetId: `asset-${index}`,
      designAsset: { projectId: "project-1", url: `s3://generated/user/task-${index + 1}/attempt-1/source` },
    });
    const looks = [0, 1, 2].map(generatedLook);
    const added = generatedLook(3);
    const database = createDatabase(looks);
    const embed = vi.fn(async (url: string) => url === added.designAsset.url ? [0, 1] : [1, 0]);
    const process = createCollectionSimilarityProcessor({ database: database as never, embedder: { embed } });

    await expect(process({ collectionId: "collection-1", designAssetId: "asset-2" }))
      .resolves.toMatchObject({ pairCount: 3 });
    expect(embed).toHaveBeenCalledTimes(3);
    embed.mockClear();
    database.collectionLook.update.mockClear();
    looks.push(added);

    await expect(process({ collectionId: "collection-1", designAssetId: added.designAssetId }))
      .resolves.toMatchObject({ pairCount: 6 });
    expect(embed.mock.calls).toEqual([[added.designAsset.url]]);
    expect(database.collectionLookSimilarity.createMany).toHaveBeenLastCalledWith({
      data: [
        { collectionId: "collection-1", leftAssetId: "asset-0", rightAssetId: "asset-1", score: 1 },
        { collectionId: "collection-1", leftAssetId: "asset-0", rightAssetId: "asset-2", score: 1 },
        { collectionId: "collection-1", leftAssetId: "asset-0", rightAssetId: "asset-3", score: 0 },
        { collectionId: "collection-1", leftAssetId: "asset-1", rightAssetId: "asset-2", score: 1 },
        { collectionId: "collection-1", leftAssetId: "asset-1", rightAssetId: "asset-3", score: 0 },
        { collectionId: "collection-1", leftAssetId: "asset-2", rightAssetId: "asset-3", score: 0 },
      ],
    });
    expect(database.collectionLook.update).toHaveBeenCalledTimes(4);
    for (const [query] of database.collectionLook.update.mock.calls) {
      expect(query.data).toEqual({ analysisStatus: SimilarityAnalysisStatus.READY, similarityScore: 0 });
    }
  });

  it("处理 11 张图时同时启动 4 个嵌入任务，后续批次也遵守上限", async () => {
    const looks = createLooks(11);
    const database = createDatabase(looks);
    let active = 0;
    let maximum = 0;
    const embed = vi.fn(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await nextTurn();
      active -= 1;
      return [1, 0];
    });
    const process = createCollectionSimilarityProcessor({
      database: database as never,
      embedder: { embed },
    });
    const result = await process({ collectionId: "collection-batch", designAssetId: "asset-0" });

    expect(maximum).toBe(4);
    expect(embed).toHaveBeenCalledTimes(11);
    expect(result.pairCount).toBe(55);
  });

  it("单张图失败后等待同批嵌入结束，再返回错误，并跳过后续批次和结果写入", async () => {
    const database = createDatabase(createLooks(8));
    const failure = new Error("图片读取失败");
    let finishPending!: () => void;
    const pending = new Promise<void>((resolve) => { finishPending = resolve; });
    let completedSiblings = 0;
    const embed = vi.fn(async () => {
      await pending;
      completedSiblings += 1;
      return [1, 0];
    }).mockRejectedValueOnce(failure);
    const process = createCollectionSimilarityProcessor({
      database: database as never,
      embedder: { embed },
    });
    const outcome = process({ collectionId: "collection-batch", designAssetId: "asset-0" })
      .catch((error: unknown) => ({ error, completedSiblings }));

    await nextTurn();
    finishPending();

    expect(await outcome).toEqual({ error: failure, completedSiblings: 3 });
    expect(embed).toHaveBeenCalledTimes(4);
    expect(database.$transaction).not.toHaveBeenCalled();
  });
});

function createLooks(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    designAsset: { projectId: "project-1", url: `https://cdn.test/look-${index}.png` },
    designAssetId: `asset-${index}`,
  }));
}

type LookFixture = ReturnType<typeof createLooks>[number] & {
  analysisAttemptId?: string | null;
  analysisStatus?: SimilarityAnalysisStatus;
  similarityScore?: number | null;
};

function asLookRow(look: LookFixture) {
  return { ...look, analysisAttemptId: look.analysisAttemptId ?? null, analysisStatus: look.analysisStatus ?? SimilarityAnalysisStatus.PENDING,
    collection: { projectId: "project-1" } };
}

function createDatabase(looks: LookFixture[]) {
  const collectionLook = {
    findMany: vi.fn(async () => looks.map(asLookRow)),
    update: vi.fn(),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };
  const collectionLookSimilarity = { createMany: vi.fn(), deleteMany: vi.fn() };
  const transaction = { $queryRaw: vi.fn(), collectionLook, collectionLookSimilarity };
  return {
    $transaction: vi.fn((callback: (tx: typeof transaction) => Promise<void>) => callback(transaction)),
    collectionLook,
    collectionLookSimilarity,
  };
}
