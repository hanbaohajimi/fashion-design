import { randomUUID } from "node:crypto";
import { prisma } from "@fashion/db";
import { expect, it } from "vitest";
import { CollectionsService } from "./collections.service";

it("系列卡片和完整矩阵的分数相同，保留决定只更新所选款并遵守项目权限", async () => {
  const owner = await prisma.user.create({ data: { email: `look-summary-${randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "系列评审", projects: { create: { name: "秋冬成衣" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const project = owner.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("缺少项目");
  let matrixReads = 0;
  const measured = prisma.$extends({ query: { collectionLookSimilarity: { findMany({ args, query }) {
    matrixReads++;
    return query(args);
  } } } });
  const service = new CollectionsService(measured as unknown as typeof prisma, {} as never, {} as never, {} as never);
  const ids = Array.from({ length: 100 }, () => randomUUID()).sort();
  const [hero, target, another] = ids;
  if (!hero || !target || !another) throw new Error("缺少验证款式");
  try {
    await prisma.designAsset.createMany({ data: ids.map(id => ({ id, projectId: project.id, rootAssetId: id,
      operation: "GENERATED", url: `s3://test/${id}/original.png`, thumbnailUrl: `s3://test/${id}/small.webp` })) });
    const collection = await prisma.collection.create({ data: { projectId: project.id, name: "百款评审", heroAssetId: hero,
      looks: { createMany: { data: ids.map((designAssetId, i) => ({ designAssetId, ordinal: i + 1, isHero: i === 0,
        analysisStatus: "READY", similarityScore: 0.8, garmentTypeCode: "coat", garmentTypeLabel: "大衣" })) } } } });
    const pairs = ids.flatMap((leftAssetId, i) => ids.slice(i + 1).map(rightAssetId =>
      ({ collectionId: collection.id, leftAssetId, rightAssetId, score: 0.8 })));
    await prisma.collectionLookSimilarity.createMany({ data: pairs });
    const full = await service.getConsistency(owner.id, collection.id);
    expect(matrixReads).toBe(1);
    const summary = await service.getLookSummary(owner.id, collection.id);
    expect(matrixReads).toBe(1);
    expect(full.similarities).toEqual(pairs.map(({ leftAssetId, rightAssetId, score }) => ({ leftAssetId, rightAssetId, score })));
    expect(full.similarities).toHaveLength(4950);
    expect(summary).toEqual({ referenceLabel: full.referenceLabel, looks: full.looks });
    expect(summary.looks.map(item => item.assetId)).toEqual(ids);
    expect(summary.looks[0]?.url).toBe(`/api/design-assets/${hero}/content`);
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    expect(bytes(summary)).toBeLessThan(bytes(full) / 5);
    await expect(service.getLookSummary(randomUUID(), collection.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.getLookSummary(owner.id, randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(service.forceKeep(randomUUID(), collection.id, target)).rejects.toMatchObject({ status: 403 });
    await expect(service.forceKeep(owner.id, collection.id, randomUUID())).rejects.toMatchObject({ status: 404 });
    const kept = await service.forceKeep(owner.id, collection.id, target);
    expect(kept).toMatchObject({ ...summary.looks[1], analysisUpdatedAt: expect.any(Date), warningIgnored: true });
    expect(await service.forceKeep(owner.id, collection.id, target)).toEqual(kept);
    await prisma.project.update({ where: { id: project.id }, data: { archived: true } });
    await expect(service.forceKeep(owner.id, collection.id, another)).rejects.toMatchObject({ status: 403 });
    const archived = await service.getLookSummary(owner.id, collection.id);
    expect(archived.looks.filter(look => look.warningIgnored)).toEqual([kept]);
    expect(matrixReads).toBe(1);
  } finally { await prisma.user.delete({ where: { id: owner.id } }); }
});
