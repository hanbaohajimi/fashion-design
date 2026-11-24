import { DesignAssetOperation, prisma } from "@fashion/db";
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
      const created = await service.createFromHero(
        fixture.userId,
        fixture.heroAssetId,
      );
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
      expect(await prisma.generationTask.count({ where: { collectionId: collection.id, slotKey } })).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });
});

async function createFixture(): Promise<{
  readonly heroAssetId: string;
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
  return { heroAssetId, userId: user.id };
}
