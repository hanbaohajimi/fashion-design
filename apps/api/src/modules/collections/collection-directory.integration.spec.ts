import { randomUUID } from "node:crypto";
import { prisma } from "@fashion/db";
import { expect, it } from "vitest";
import { CollectionsService } from "./collections.service";

it("系列摘要能检索百条之后的名称和品类，分页保留权限与原筛选范围", async () => {
  const owner = await prisma.user.create({ data: { email: `series-dir-${randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "目录验证", projects: { create: { name: "系列目录" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const project = owner.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("缺少验证项目");
  const directory = new CollectionsService(prisma, {} as never, {} as never, {} as never);
  try {
    const assets = Array.from({ length: 107 }, () => randomUUID());
    await prisma.designAsset.createMany({ data: assets.map(id => ({ id, projectId: project.id, rootAssetId: id,
      url: `s3://qa/${id}.png`, operation: "GENERATED" })) });
    const stamp = new Date("2026-10-20T03:00:00Z");
    await prisma.collection.createMany({ data: assets.map((heroAssetId, i) => ({ heroAssetId, projectId: project.id,
      name: i === 106 ? "秋冬 100%_羊毛" : `通勤样衣 ${i + 1}`, updatedAt: stamp, sourceGarmentTypeLabel: i === 106 ? "针织背心" : "大衣" })) });
    const page = await directory.directory(owner.id, project.id, { limit: 7 });
    expect(page.items).toHaveLength(7);
    const last = page.items.at(-1);
    if (!last || !page.nextCursor) throw new Error("缺少分页回执");
    expect(last).not.toHaveProperty("dna");
    expect(last.previewUrl).toBe(`/api/design-assets/${last.heroAssetId}/content`);
    await expect(directory.heroIdentity(owner.id, project.id, last.heroAssetId)).resolves.toEqual({
      id: last.id, projectId: project.id, heroAssetId: last.heroAssetId, name: last.name,
    });
    await expect(directory.heroIdentity(owner.id, randomUUID(), last.heroAssetId)).rejects.toMatchObject({ status: 404 });
    await prisma.collection.delete({ where: { id: last.id } });
    const more = await directory.directory(owner.id, project.id, { limit: 100, cursor: page.nextCursor });
    expect(more.items).toHaveLength(100);
    expect(new Set([...more.items, ...page.items].map(item => item.id)).size).toBe(107);
    await expect(directory.directory(owner.id, project.id, { q: "针织", cursor: page.nextCursor })).rejects.toMatchObject({ status: 400 });
    // The removed anchor can be any one of the tied rows. Recover it for independent search assertions.
    await prisma.collection.create({ data: { id: last.id, projectId: project.id, heroAssetId: last.heroAssetId,
      name: last.name, sourceGarmentTypeLabel: last.garmentTypeLabel, updatedAt: stamp } });
    for (const q of ["%_", "针织"]) {
      const result = await directory.directory(owner.id, project.id, { q });
      expect(result.items.map(item => item.name)).toEqual(["秋冬 100%_羊毛"]);
      expect(result.nextCursor).toBeNull();
    }
    await expect(directory.directory(randomUUID(), project.id, {})).rejects.toThrow();
  } finally { await prisma.user.delete({ where: { id: owner.id } }); }
});
