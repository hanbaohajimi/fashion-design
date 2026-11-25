import { prisma, type PrismaClient } from "@fashion/db";
import { afterEach, expect, it, vi } from "vitest";
import { ExportsService } from "./exports.service";

const users: string[] = [];
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture() {
  const user = await prisma.user.create({ data: { email: `lookbook-${crypto.randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "工作室", projects: { create: { name: "第一季" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  users.push(user.id);
  const project = user.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("缺少项目");
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
  await prisma.designAsset.createMany({ data: ids.map(id => ({
    id, rootAssetId: id, projectId: project.id, operation: "GENERATED", url: `s3://private/${id}`,
  })) });
  const collection = await prisma.collection.create({ data: { name: "定稿", projectId: project.id, heroAssetId: ids[0],
    dna: { create: { palette: [{ name: "藏青", hex: "#223344" }], silhouettes: [], moodWords: [], fabrics: [], referenceFileIds: [] } },
    looks: { create: [
      { designAssetId: ids[1], ordinal: 3, garmentTypeLabel: "长裤" },
      { designAssetId: ids[0], ordinal: 1, isHero: true, garmentTypeLabel: "西装" },
    ] } } });
  const input = { collectionId: collection.id, sourceType: "collection", format: "pdf", quality: "standard" } as const;
  return { collection, project, ids, user, input };
}
afterEach(async () => {
  for (const id of users.splice(0)) await prisma.user.delete({ where: { id } });
});

it("在受理和提交之间改稿，同编号并发请求仍只生成一个原版本；下一次导出取得新稿", async () => {
  const { collection, project, ids, user, input } = await fixture();
  const firstInserted = barrier(), allowCommit = barrier(), secondSubmitting = barrier();
  const firstClient = prisma.$extends({ query: { exportJob: {
    async create({ args, query }) {
      const row = await query(args);
      firstInserted.resolve();
      await allowCommit.promise;
      return row;
    },
  } } });
  const secondClient = prisma.$extends({ query: { exportJob: {
    create({ args, query }) { secondSubmitting.resolve(); return query(args); },
  } } });
  const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
  const first = new ExportsService(firstClient as unknown as PrismaClient, queue, {} as never);
  const second = new ExportsService(secondClient as unknown as PrismaClient, queue, {} as never);
  const key = crypto.randomUUID();
  const original = first.create(user.id, input, key);
  let inflight: ReturnType<typeof second.create> | undefined;
  try {
    await Promise.race([firstInserted.promise, original]);
    await prisma.$transaction([
      prisma.project.update({ where: { id: project.id }, data: { name: "第二季" } }),
      prisma.collection.update({ where: { id: collection.id }, data: { name: "修订", dna: { update: { palette: [{ name: "红", hex: "#aa0000" }] } } } }),
      prisma.collectionLook.update({ where: { designAssetId: ids[1] }, data: { garmentTypeLabel: "九分裤" } }),
      prisma.designAsset.update({ where: { id: ids[1] }, data: { url: "s3://private/replacement" } }),
      prisma.collectionLook.create({ data: { collectionId: collection.id, designAssetId: ids[2], ordinal: 4 } }),
    ]);
    inflight = second.create(user.id, input, key);
    await Promise.race([secondSubmitting.promise, inflight]);
  } finally {
    allowCommit.resolve();
    await Promise.allSettled([original, ...(inflight ? [inflight] : [])]);
  }
  const accepted = await original;
  expect(await inflight).toEqual(accepted);
  expect(accepted.lookbookVersion).toEqual({ collectionName: "定稿", lookCount: 2 });
  expect(queue.enqueue).toHaveBeenCalledTimes(1);
  expect(await prisma.workflowOutbox.count({ where: { projectId: project.id, eventType: "export.dispatch" } })).toBe(1);
  const record = await prisma.exportJob.findUniqueOrThrow({ where: { id: accepted.id } });
  expect(record.lookbookSnapshot).toEqual({
    version: 1, projectId: project.id, projectName: "第一季", collectionId: collection.id, collectionName: "定稿",
    palette: [{ name: "藏青", hex: "#223344" }], looks: [
      { assetId: ids[0], url: `s3://private/${ids[0]}`, ordinal: 1, garmentTypeLabel: "西装" },
      { assetId: ids[1], url: `s3://private/${ids[1]}`, ordinal: 3, garmentTypeLabel: "长裤" },
    ],
  });
  const revised = await second.create(user.id, input, crypto.randomUUID());
  expect(revised.lookbookVersion).toEqual({ collectionName: "修订", lookCount: 3 });
  expect((await prisma.exportJob.findUniqueOrThrow({ where: { id: revised.id } })).lookbookSnapshot).toMatchObject({
    projectName: "第二季", palette: [{ name: "红", hex: "#aa0000" }], looks: [
      { assetId: ids[0] }, { assetId: ids[1], url: "s3://private/replacement", garmentTypeLabel: "九分裤" }, { assetId: ids[2] },
    ],
  });
  expect(await first.create(user.id, input, key)).toEqual(accepted);
  const read = await first.get(user.id, accepted.id);
  const history = await first.list(user.id, { projectId: project.id, sourceType: "collection", sourceId: collection.id, limit: 20, page: 1 });
  expect(read.lookbookVersion).toEqual(accepted.lookbookVersion);
  expect(history.items.map(item => item.lookbookVersion)).toEqual([revised.lookbookVersion, accepted.lookbookVersion]);
  const wire = JSON.stringify([accepted, read, history]);
  expect(wire).not.toContain("lookbookSnapshot");
  expect(wire).not.toContain("s3://");
  expect(wire).not.toContain(ids[0]);
  await prisma.collection.delete({ where: { id: collection.id } });
  expect(await second.create(user.id, input, key)).toEqual(accepted);
  expect((await second.get(user.id, accepted.id)).lookbookVersion).toEqual(accepted.lookbookVersion);
  await expect(second.create(user.id, input, crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
  expect(queue.enqueue).toHaveBeenCalledTimes(2);
});

it("升级前的历史导出和新单图均保留原受理契约", async () => {
  const { project, collection, ids, user } = await fixture();
  const service = new ExportsService(prisma, { enqueue: vi.fn().mockResolvedValue(undefined) }, {} as never);
  const legacy = await prisma.exportJob.create({ data: { projectId: project.id, userId: user.id, collectionId: collection.id,
    format: "PDF", quality: "STANDARD", watermark: false } });
  expect(legacy.lookbookSnapshot).toBeNull();
  expect(await service.get(user.id, legacy.id)).not.toHaveProperty("lookbookVersion");
  const image = await service.create(user.id, { sourceType: "asset", assetId: ids[0], format: "pdf", quality: "high" });
  expect(image).not.toHaveProperty("lookbookVersion");
  expect((await prisma.exportJob.findUniqueOrThrow({ where: { id: image.id } })).lookbookSnapshot).toBeNull();
});

it("数据库只为当前项目的样册计算公开摘要，受理、回放、轮询和列表只读取小回执", async () => {
  const { user, project, collection, input } = await fixture();
  const reads: Array<{ operation: string; privateFieldOmitted: boolean; returnedPrivateField: boolean }> = [];
  const observed = prisma.$extends({ query: { exportJob: {
    async $allOperations({ operation, args, query }) {
      const result = await query(args);
      if (operation === "create" || operation === "findUnique" || operation === "findMany") {
        const rows = Array.isArray(result) ? result : [result];
        reads.push({ operation, privateFieldOmitted: args.omit?.lookbookSnapshot === true,
          returnedPrivateField: rows.some(row => row && typeof row === "object" && "lookbookSnapshot" in row) });
      }
      return result;
    },
  } } });
  const service = new ExportsService(observed as unknown as PrismaClient, { enqueue: vi.fn().mockResolvedValue(undefined) }, {} as never);
  const key = crypto.randomUUID();
  const accepted = await service.create(user.id, input, key);
  expect((await service.create(user.id, input, key)).lookbookVersion).toEqual(accepted.lookbookVersion);
  expect((await service.get(user.id, accepted.id)).lookbookVersion).toEqual(accepted.lookbookVersion);
  const list = await service.list(user.id, { projectId: project.id, sourceType: "collection", sourceId: collection.id, page: 1, limit: 20 });
  expect(list.items[0]?.lookbookVersion).toEqual({ collectionName: "定稿", lookCount: 2 });
  expect(reads.map(read => read.operation)).toEqual(["findUnique", "create", "findUnique", "findUnique", "findMany"]);
  expect(reads.every(read => read.privateFieldOmitted && !read.returnedPrivateField)).toBe(true);

  const forged = { collectionName: "其他项目", lookCount: 30, url: "s3://private/file" };
  const row = await prisma.exportJob.update({ where: { id: accepted.id }, data: { lookbookVersion: forged } });
  expect(row.lookbookVersion).toEqual(accepted.lookbookVersion);
  const snapshot = row.lookbookSnapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("缺少样册快照");
  const mismatched = await prisma.exportJob.update({ where: { id: accepted.id },
    data: { lookbookSnapshot: { ...snapshot, projectId: "other-project" }, lookbookVersion: forged } });
  expect(mismatched.lookbookVersion).toBeNull();
  expect(await service.get(user.id, accepted.id)).not.toHaveProperty("lookbookVersion");
});

it("校验每一款图的项目关系，含外项目款图或没有款式的系列不会产生导出记录", async () => {
  const a = await fixture(), b = await fixture();
  const queue = { enqueue: vi.fn() };
  const service = new ExportsService(prisma, queue, {} as never);
  await expect(service.create(b.user.id, a.input)).rejects.toMatchObject({ status: 403 });
  await prisma.collectionLook.create({ data: { collectionId: a.collection.id, designAssetId: b.ids[2], ordinal: 8 } });
  await expect(service.create(a.user.id, a.input)).rejects.toMatchObject({ response: { code: "EXPORT_SOURCE_PROJECT_MISMATCH" } });
  await prisma.collectionLook.deleteMany({ where: { collectionId: a.collection.id } });
  await expect(service.create(a.user.id, a.input)).rejects.toMatchObject({ response: { code: "EXPORT_COLLECTION_EMPTY" } });
  expect(await prisma.exportJob.count({ where: { projectId: a.project.id } })).toBe(0);
  expect(await prisma.workflowOutbox.count({ where: { projectId: a.project.id } })).toBe(0);
  expect(queue.enqueue).not.toHaveBeenCalled();
});
