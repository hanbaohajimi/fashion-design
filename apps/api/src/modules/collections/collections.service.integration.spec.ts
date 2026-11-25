import { DesignAssetOperation, DnaExtractionStatus, prisma } from "@fashion/db";
import { afterAll, describe, expect, it, vi } from "vitest";

import { GenerationService } from "../generation/generation.service";
import type { CreateCollectionLookInput } from "./collections.schemas";
import type { DnaExtractor } from "./dna-extractor";
import { CollectionsService } from "./collections.service";

describe("CollectionsService persistence integration", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("同一 Hero 只创建一个系列，锁定色板后重新读取仍保持", async () => {
    const fixture = await createFixture();
    const extractor: DnaExtractor = {
      extract: vi.fn().mockResolvedValue({
        fabrics: ["欧根纱"],
        moodWords: ["克制"],
        palette: [{ hex: "#24303A", name: "夜蓝" }],
        silhouettes: ["茧型"],
      }),
    };
    const service = new CollectionsService(
      prisma,
      extractor,
      {} as never,
      {} as never,
    );

    try {
      const [created, parallel] = await Promise.all([
        service.createFromHero(fixture.userId, fixture.heroAssetId),
        service.createFromHero(fixture.userId, fixture.heroAssetId),
      ]);
      expect(parallel.id).toBe(created.id);
      await service.updateDna(fixture.userId, created.id, {
        locks: { palette: true },
      });

      const reopened = await service.get(fixture.userId, created.id);
      const duplicate = await service.createFromHero(
        fixture.userId,
        fixture.heroAssetId,
      );

      expect(reopened.dna).toMatchObject({
        locks: { palette: true },
        palette: [{ hex: "#24303A", name: "夜蓝" }],
      });
      expect(duplicate.id).toBe(created.id);
      expect(extractor.extract).toHaveBeenCalledTimes(1);
      await expect(
        prisma.collection.count({
          where: { heroAssetId: fixture.heroAssetId },
        }),
      ).resolves.toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("同项目并发创建分配可读且不同的名字；显式命名、旧名改写与回执回放保持唯一", async () => {
    const fixture = await createFixture();
    const service = new CollectionsService(prisma, {
      extract: vi.fn().mockResolvedValue({ fabrics: ["提花"], moodWords: [], palette: [], silhouettes: [] }),
    }, {} as never, {} as never);
    const secondHero = crypto.randomUUID(), thirdHero = crypto.randomUUID();
    try {
      await prisma.designAsset.createMany({ data: [secondHero, thirdHero].map(id => ({
        id, rootAssetId: id, projectId: fixture.projectId, operation: DesignAssetOperation.GENERATED, url: "https://cdn.test/dress.png",
      })) });
      const [one, two] = await Promise.all([
        service.createFromHero(fixture.userId, fixture.heroAssetId, undefined, undefined, fixture.projectId),
        service.createFromHero(fixture.userId, secondHero),
      ]);
      expect([one.name, two.name].sort()).toEqual(["Collection project · 系列", "Collection project · 系列 2"]);
      const third = await service.createFromHero(fixture.userId, thirdHero, { code: "vest", label: "背心" }, "暮春");
      expect(third.name).toBe("暮春");
      await expect(service.createFromHero(fixture.userId, thirdHero, undefined, undefined, "different-project")).rejects.toMatchObject({
        status: 404, response: { code: "HERO_ASSET_NOT_FOUND" },
      });
      const replay = await service.createFromHero(fixture.userId, thirdHero, undefined, one.name);
      expect(replay).toMatchObject({ id: third.id, name: "暮春" });
      await expect(service.update(fixture.userId, third.id, { name: two.name, expectedName: third.name })).rejects.toMatchObject({
        response: { code: "COLLECTION_NAME_TAKEN" },
      });

      const legacy = "系列 · D03C230A";
      await prisma.collection.update({ where: { id: third.id }, data: { name: legacy } });
      const [first, second] = await Promise.allSettled(["云纹", "山影"].map(name =>
        service.update(fixture.userId, third.id, { expectedName: legacy, name })));
      const success = first?.status === "fulfilled" ? first : second;
      const conflict = first?.status === "rejected" ? first : second;
      if (success?.status !== "fulfilled") throw new Error("一个窗口的改名应当生效");
      expect(success.value.sourceGarmentType).toEqual({ code: "vest", label: "背心" });
      expect(conflict).toMatchObject({ status: "rejected", reason: { response: { code: "COLLECTION_NAME_CONFLICT", currentName: success.value.name } } });
      expect(await service.update(fixture.userId, third.id, { expectedName: legacy, name: success.value.name })).toEqual(success.value);
      await prisma.project.update({ where: { id: fixture.projectId }, data: { archived: true } });
      await expect(service.update(fixture.userId, third.id, { expectedName: success.value.name, name: "晚霞" })).rejects.toMatchObject({
        status: 403, response: { code: "PROJECT_ARCHIVED" },
      });
      expect((await service.get(fixture.userId, third.id)).name).toBe(success.value.name);
    } finally { await prisma.user.delete({ where: { id: fixture.userId } }); }
  });

  it("系列槽位并发只接纳一次，同键重试保留任务且拒绝更换请求内容", async () => {
    const fixture = await createFixture();
    const extractor: DnaExtractor = {
      extract: vi.fn().mockResolvedValue({ fabrics: ["斜纹布"], moodWords: [], palette: [], silhouettes: [] }),
    };
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const compiler = { compile: vi.fn().mockResolvedValue({ negativePrompt: "", sources: [] }) };
    const generation = new GenerationService(
      prisma, { enqueue, cancel: vi.fn() },
      compiler as never, {} as never,
    );
    const service = new CollectionsService(prisma, extractor, generation, {} as never);
    const slotKey = "layer-two";
    const request: CreateCollectionLookInput = {
      variationAxis: "garmentType", garmentType: { code: "vest", label: "背心" },
      slotKey, prompt: "沿用门襟和贴袋",
    };
    const firstKey = crypto.randomUUID();
    const secondKey = crypto.randomUUID();

    try {
      const collection = await service.createFromHero(fixture.userId, fixture.heroAssetId);
      const results = await Promise.allSettled([firstKey, secondKey].map(key =>
        service.createLook(fixture.userId, collection.id, request, key),
      ));
      const winnerIndex = results.findIndex(result => result.status === "fulfilled");
      const winner = results[winnerIndex];
      expect(winner?.status).toBe("fulfilled");
      if (winner?.status !== "fulfilled") throw new Error("系列槽位未接纳");
      expect(results[1 - winnerIndex]).toMatchObject({
        status: "rejected",
        reason: { response: { code: "COLLECTION_SLOT_ALREADY_EXISTS" } },
      });
      await service.updateDna(fixture.userId, collection.id, { fabrics: ["新选面料"] });
      const requestKey = winnerIndex === 0 ? firstKey : secondKey;
      await expect(service.createLook(fixture.userId, collection.id, request, requestKey)).resolves.toEqual(winner.value);
      await expect(service.createLook(fixture.userId, collection.id, { ...request, prompt: "改用拼贴口袋" }, requestKey))
        .rejects.toMatchObject({ response: { code: "IDEMPOTENCY_KEY_REUSED" } });
      await prisma.project.update({ where: { id: collection.projectId }, data: { archived: true } });
      await expect(service.createLook(fixture.userId, collection.id, request, requestKey)).resolves.toEqual(winner.value);
      await expect(generation.create(fixture.userId, {
        projectId: collection.projectId, taskType: "t2i", prompt: "生成新款", width: 768, height: 1024,
      }, crypto.randomUUID())).rejects.toMatchObject({ response: { code: "PROJECT_ARCHIVED" } });
      expect(await prisma.generationTask.count({ where: { projectId: collection.projectId } })).toBe(1);
      expect(await prisma.generationTask.count({ where: { collectionId: collection.id, slotKey } })).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("并发重试同一失败版本只投递一次，保留款式、得分及强制保留决定", async () => {
    const { projectId, userId, heroAssetId } = await createFixture();
    const service = new CollectionsService(prisma, {} as never, {} as never, {} as never);
    try {
      const designAssetId = crypto.randomUUID();
      const asset = await prisma.designAsset.create({ data: {
        id: designAssetId, projectId, rootAssetId: heroAssetId, operation: "GENERATED", url: "s3://test/look.png",
      } });
      const fastClock = new Date(Date.now() + 60_000);
      const collection = await prisma.collection.create({ data: {
        projectId, heroAssetId, name: "相似度重试",
        looks: { create: [
          { designAssetId: heroAssetId, ordinal: 1, isHero: true, analysisStatus: "FAILED" },
          { designAssetId, ordinal: 2, analysisStatus: "FAILED", similarityScore: 0.56, warningIgnored: true, updatedAt: fastClock },
        ] },
      } });
      const [leftAssetId, rightAssetId] = [heroAssetId, designAssetId].sort() as [string, string];
      const pair = await prisma.collectionLookSimilarity.create({ data: {
        collectionId: collection.id, leftAssetId, rightAssetId, score: 0.56,
      } });
      const { looks } = await service.getLookSummary(userId, collection.id);
      const [hero, initial] = looks;
      if (!hero || !initial) throw new Error("缺少测试款式");
      const retry = (version: Date) => service.retryLookSimilarity(userId, collection.id, designAssetId, version.toISOString());
      const where = { designAssetId };
      const events = () => prisma.workflowOutbox.findMany({ where: { projectId, eventType: "collection.similarity.dispatch" } });
      expect(await service.retryLookSimilarity(userId, collection.id, heroAssetId, hero.analysisUpdatedAt.toISOString())).toEqual(hero);
      expect(await retry(new Date(0))).toEqual(initial);
      await expect(service.retryLookSimilarity(crypto.randomUUID(), collection.id, designAssetId, initial.analysisUpdatedAt.toISOString()))
        .rejects.toMatchObject({ status: 403 });
      expect(await events()).toEqual([]);

      const [accepted, replay] = await Promise.all([retry(initial.analysisUpdatedAt), retry(initial.analysisUpdatedAt)]);
      expect(accepted).toEqual({ ...initial, analysisStatus: "pending", analysisUpdatedAt: expect.any(Date) });
      expect(accepted.analysisUpdatedAt.getTime()).toBe(fastClock.getTime() + 1);
      expect(replay).toEqual(accepted);
      expect(await retry(accepted.analysisUpdatedAt)).toEqual(accepted);
      const { analysisAttemptId } = await prisma.collectionLook.findUniqueOrThrow({ where });
      expect(analysisAttemptId).toEqual(expect.any(String));
      expect(await events()).toMatchObject([{ payload: { collectionId: collection.id, designAssetId, analysisAttemptId } }]);

      let previous = accepted.analysisUpdatedAt;
      for (const analysisStatus of ["RUNNING", "READY"] as const) {
        const writerTime = analysisStatus === "RUNNING" ? previous : new Date(0);
        const row = await prisma.collectionLook.update({ where, data: { analysisStatus, updatedAt: writerTime } });
        expect(row.updatedAt.getTime()).toBe(previous.getTime() + 1);
        expect((await retry(row.updatedAt)).analysisStatus).toBe(analysisStatus.toLowerCase());
        previous = row.updatedAt;
      }
      const failedAgain = await prisma.collectionLook.update({ where, data: { analysisStatus: "FAILED" } });
      expect(await retry(initial.analysisUpdatedAt)).toEqual({ ...initial, analysisUpdatedAt: failedAgain.updatedAt });
      expect(await events()).toHaveLength(1);
      expect((await retry(failedAgain.updatedAt)).analysisStatus).toBe("pending");
      expect(await events()).toHaveLength(2);
      expect((await prisma.collectionLook.findUniqueOrThrow({ where })).analysisAttemptId).not.toBe(analysisAttemptId);
      expect(await prisma.designAsset.findUnique({ where: { id: designAssetId } })).toEqual(asset);
      expect(await prisma.collectionLookSimilarity.findMany({ where: { collectionId: collection.id } })).toEqual([pair]);
    } finally {
      await prisma.user.delete({ where: { id: userId } });
    }
  });

  it("历史跨项目款式不能读取、保留或重试，事务中的归档撤回已预留的重试", async () => {
    const local = await createFixture();
    const foreign = await createFixture();
    const service = new CollectionsService(prisma, {} as never, {} as never, {} as never);
    try {
      const designAssetId = crypto.randomUUID();
      await prisma.designAsset.create({ data: {
        id: designAssetId, projectId: local.projectId, rootAssetId: local.heroAssetId,
        operation: "GENERATED", url: "s3://test/variant.png",
      } });
      const collection = await prisma.collection.create({ data: {
        projectId: local.projectId, heroAssetId: local.heroAssetId, name: "权限回归",
        looks: { create: [
          { designAssetId: local.heroAssetId, ordinal: 1, isHero: true },
          { designAssetId, ordinal: 2, analysisStatus: "FAILED" },
          { designAssetId: foreign.heroAssetId, ordinal: 3, analysisStatus: "FAILED" },
        ] },
      } });
      const [leftAssetId, rightAssetId] = [local.heroAssetId, foreign.heroAssetId].sort() as [string, string];
      await prisma.collectionLookSimilarity.create({ data: { collectionId: collection.id, leftAssetId, rightAssetId, score: 0.5 } });
      const review = await service.getConsistency(local.userId, collection.id);
      expect(review.looks.map(look => look.assetId)).toEqual([local.heroAssetId, designAssetId]);
      expect(review.similarities).toEqual([]);
      const look = await prisma.collectionLook.findUniqueOrThrow({ where: { designAssetId } });
      const version = look.updatedAt.toISOString();
      await expect(service.forceKeep(local.userId, collection.id, foreign.heroAssetId)).rejects.toMatchObject({ status: 404 });
      await expect(service.retryLookSimilarity(local.userId, collection.id, foreign.heroAssetId, version)).rejects.toMatchObject({ status: 404 });
      await expect(service.retryLookSimilarity(local.userId, collection.id, crypto.randomUUID(), version)).rejects.toMatchObject({ status: 404 });

      const archiveDuringRetry = prisma.$extends({ query: { workflowOutbox: { async upsert({ args, query }) {
        await prisma.project.update({ where: { id: local.projectId }, data: { archived: true } });
        return query(args);
      } } } });
      const racingService = new CollectionsService(archiveDuringRetry as unknown as typeof prisma, {} as never, {} as never, {} as never);
      await expect(racingService.retryLookSimilarity(local.userId, collection.id, designAssetId, version))
        .rejects.toMatchObject({ status: 403, response: { code: "PROJECT_ARCHIVED" } });
      await expect(service.retryLookSimilarity(local.userId, collection.id, designAssetId, version)).rejects.toMatchObject({ status: 403 });
      expect(await prisma.collectionLook.findUnique({ where: { designAssetId } })).toEqual(look);
      expect(await prisma.workflowOutbox.count({ where: { projectId: local.projectId } })).toBe(0);
    } finally {
      await prisma.user.delete({ where: { id: local.userId } });
      await prisma.user.delete({ where: { id: foreign.userId } });
    }
  });

  it("手工锁色与并发编辑不会被旧版本或迟到的 DNA 提取回执覆盖", async () => {
    const fixture = await createFixture();
    const extracted = { palette: [{ hex: "#FF0000", name: "红色" }], fabrics: [], moodWords: [], silhouettes: [] };
    let releaseReceipt!: () => void;
    const heldReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
    const extract = vi.fn<DnaExtractor["extract"]>()
      .mockRejectedValueOnce(new Error("提取服务暂不可用"))
      .mockImplementationOnce(async () => {
        await heldReceipt;
        return extracted;
      });
    const service = new CollectionsService(prisma, { extract }, {} as never, {} as never);
    try {
      const initial = await service.createFromHero(fixture.userId, fixture.heroAssetId);
      expect(initial.dna.extractionStatus).toBe("unconfirmed");
      expect(initial.dna.extractionRetryable).toBe(true);
      expect(extract).toHaveBeenCalledTimes(1);
      const retry = await service.retryExtraction(fixture.userId, initial.id, initial.dna.updatedAt.toISOString());
      expect(retry.extractionStatus).toBe("running");
      await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(2), { timeout: 5_000 });
      const palette = [{ hex: "#293f52", name: "深靛蓝" }, { hex: "#A18967", name: "砂金" }];
      let saved: Awaited<ReturnType<typeof service.updateDna>>;
      try {
        saved = await service.updateDna(fixture.userId, initial.id, {
          expectedUpdatedAt: retry.updatedAt.toISOString(), palette, locks: { palette: true },
        });
        expect(saved).toMatchObject({ extractionStatus: "manual", palette, locks: { palette: true } });
        expect(saved.updatedAt.getTime()).toBeGreaterThan(retry.updatedAt.getTime());
      } finally {
        // retryExtraction returns before persistence. The next transaction belongs to this held receipt.
        const writeback = vi.spyOn(prisma, "$transaction");
        try {
          releaseReceipt();
          const transaction = await vi.waitUntil(() => writeback.mock.results[0], { timeout: 5_000 });
          if (transaction.type !== "return") throw new Error("提取回执未进入数据库事务");
          await transaction.value;
        } finally {
          writeback.mockRestore();
        }
      }
      expect(await prisma.collectionDna.findUniqueOrThrow({ where: { collectionId: initial.id } })).toMatchObject({
        palette, paletteLocked: true, extractionStatus: DnaExtractionStatus.READY, extractionPhase: "manual", extractionAttemptId: null,
        extractionDeadlineAt: null, updatedAt: saved.updatedAt,
      });
      const version = saved.updatedAt.toISOString();
      const baseline = { expectedUpdatedAt: version, palette, fabrics: [...saved.fabrics], locks: saved.locks };
      const updates = [
        { ...baseline, palette: [{ hex: "#385347", name: "柏绿" }], locks: { ...saved.locks, palette: false } },
        { ...baseline, fabrics: ["亚麻"] },
      ];
      const outcomes = await Promise.allSettled(updates.map(input => service.updateDna(fixture.userId, initial.id, input)));
      const winner = outcomes.findIndex(result => result.status === "fulfilled");
      const accepted = outcomes[winner], input = updates[winner];
      if (accepted?.status !== "fulfilled" || !input) throw new Error("应当有一项编辑被接纳");
      expect(outcomes[1 - winner]).toMatchObject({ status: "rejected", reason: { response: { code: "COLLECTION_DNA_VERSION_CONFLICT" } } });
      expect(accepted.value.updatedAt.getTime()).toBeGreaterThan(saved.updatedAt.getTime());
      expect(await service.updateDna(fixture.userId, initial.id, input)).toEqual(accepted.value);
      await prisma.project.update({ where: { id: initial.projectId }, data: { archived: true } });
      await expect(service.updateDna(fixture.userId, initial.id, { moodWords: ["轻盈"] })).rejects.toMatchObject({
        status: 403, response: { code: "PROJECT_ARCHIVED" },
      });
      expect((await service.get(fixture.userId, initial.id)).dna).toEqual(accepted.value);
      expect(extract).toHaveBeenCalledTimes(2);
    } finally {
      releaseReceipt();
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });
});

async function createFixture(): Promise<{
  readonly heroAssetId: string;
  readonly projectId: string;
  readonly userId: string;
}> {
  const user = await prisma.user.create({
    data: {
      email: `collection-${crypto.randomUUID()}@example.com`,
    },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Collection workspace", ownerId: user.id },
  });
  const project = await prisma.project.create({
    data: { name: "Collection project", wsId: workspace.id },
  });
  const heroAssetId = crypto.randomUUID();
  await prisma.designAsset.create({
    data: {
      id: heroAssetId,
      operation: DesignAssetOperation.GENERATED,
      projectId: project.id,
      rootAssetId: heroAssetId,
      url: "https://cdn.test/collection-hero.png",
    },
  });
  return { heroAssetId, projectId: project.id, userId: user.id };
}
