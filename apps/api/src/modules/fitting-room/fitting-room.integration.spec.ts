import { fittingOrbitInputUrl } from "@fashion/ai";
import { prisma } from "@fashion/db";
import { FITTING_ROOM_ATLAS_VERSION, FITTING_ROOM_ORIGIN, fittingOrbitFrameKey, type FittingFrontCreate } from "@fashion/shared";
import sharp from "sharp";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createThumbnailProcessor } from "../../../../worker/src/processors/thumbnail.processor";
import { S3ThumbnailStorage } from "../../../../worker/src/storage";
import { DesignAssetsService } from "../design-assets/design-assets.service";
import { FilesService } from "../files/files.service";
import { S3FileStorage } from "../files/storage.service";
import type { GenerationService } from "../generation/generation.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { FittingRoomImages } from "./fitting-room-images";
import { FittingRoomOutfits } from "./fitting-room-outfits";
import type { FittingRoomQueue } from "./fitting-room-queue";
import { FittingRoomService } from "./fitting-room.service";

describe("试衣间项目和私有素材集成", () => {
  const storage = new S3FileStorage();
  const access = new ProjectAccessPolicy(prisma);
  const images = new FittingRoomImages(prisma, access, storage);
  const touched = new Set<string>();
  const users: string[] = [];
  const projects: string[] = [];
  const originalUpload = storage.uploadBuffer.bind(storage);
  const launch = vi.fn<GenerationService["createFittingRoomFront"]>();
  const outfits = new FittingRoomOutfits(prisma, access, images, storage, { createFittingRoomFront: launch } as unknown as GenerationService);
  const queue = { orbit: vi.fn().mockResolvedValue(undefined), analyzeFront: vi.fn().mockResolvedValue(undefined),
    upgradeOrbit: vi.fn().mockResolvedValue(true) };
  const room = new FittingRoomService(prisma, access, images, outfits, queue as unknown as FittingRoomQueue);
  let owner: string, outsider: string, project: string, second: string, other: string, bytes: Buffer, sourceAssetId: string;

  async function account() {
    const row = await prisma.user.create({ data: {
      email: `fitting-test-${randomUUID()}@example.invalid`,
    } });
    users.push(row.id);
    const workspace = await prisma.workspace.create({ data: { ownerId: row.id, name: "试衣验收" } });
    return { id: row.id, workspace: workspace.id };
  }
  async function createProject(wsId: string) {
    const row = await prisma.project.create({ data: { wsId, name: "试衣验收项目" } });
    projects.push(row.id);
    return row.id;
  }
  async function image(projectId: string, generationTaskId?: string) {
    const id = randomUUID();
    const key = `fitting-room/test-only/${id}.webp`;
    await storage.uploadBuffer(key, bytes, "image/webp", createHash("sha256").update(bytes).digest("base64"));
    return prisma.designAsset.create({ data: {
      id, projectId, rootAssetId: id, operation: "GENERATED", url: "s3://" + key, width: 1024, height: 1536,
      ...(generationTaskId ? { generationTaskId } : {}),
    } });
  }

  beforeAll(async () => {
    vi.stubEnv("AMUX_API_KEY", "fitting-room-integration-stub");
    vi.stubEnv("ARK_API_KEY", "fitting-room-ark-integration-stub");
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_ORIGIN", "https://fitting-room.test.example");
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_SECRET", "test-only-test-only-test-only-test-only");
    vi.spyOn(storage, "uploadBuffer").mockImplementation(async (key, data, type, checksum) => {
      touched.add(key);
      await originalUpload(key, data, type, checksum);
    });
    const first = await account();
    const secondOwner = await account();
    owner = first.id;
    outsider = secondOwner.id;
    project = await createProject(first.workspace);
    second = await createProject(first.workspace);
    other = await createProject(secondOwner.workspace);
    bytes = await images.readDefault();
    sourceAssetId = (await image(project)).id;
    launch.mockImplementation(async (userId, input, key) => {
      const task = await prisma.generationTask.upsert({
        where: { id: key }, update: {}, create: {
          id: key, projectId: input.projectId, userId, taskType: "i2i", input: {},
        },
      });
      return { taskId: task.id };
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (projects.length) {
      await prisma.fittingOrbit.deleteMany({ where: { projectId: { in: projects } } });
      await prisma.wardrobeTryOn.deleteMany({ where: { projectId: { in: projects } } });
      await prisma.wardrobeItem.deleteMany({ where: { projectId: { in: projects } } });
      await prisma.project.deleteMany({ where: { id: { in: projects } } });
    }
    if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } });
    await Promise.allSettled([...touched].map(key => storage.delete(key)));
    vi.restoreAllMocks();
  });

  it("新上传的私有文件先绑定项目，预览和重复导入都不添加衣橱单品", async () => {
    const workspace = await prisma.workspace.findFirstOrThrow({ where: { ownerId: owner }, select: { id: true } });
    const target = await createProject(workspace.id);
    const thumbnails = new S3ThumbnailStorage();
    const processThumbnail = createThumbnailProcessor({ database: prisma, storage: {
      get: key => thumbnails.get(key), delete: key => thumbnails.delete(key),
      put: async (key, data, type) => { touched.add(key); await thumbnails.put(key, data, type); },
    } });
    const files = new FilesService(prisma, storage, { enqueue: async id => { await processThumbnail(id); } }, access);
    const assets = new DesignAssetsService(prisma, storage, access);
    const signed = await files.signUpload(owner, { projectId: target, name: "外套参考.webp", mimeType: "image/webp",
      size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    if (!signed.upload) throw new Error("首次上传应取得签名地址");
    const source = { kind: "file" as const, id: signed.file.id };
    const file = await prisma.fileAsset.findUniqueOrThrow({ where: { id: source.id } });
    touched.add(file.objectKey);
    const response = await fetch(signed.upload.url, { method: "PUT", headers: signed.upload.headers, body: Uint8Array.from(bytes) });
    expect(response.ok).toBe(true);
    await files.complete(owner, source.id);
    expect((await files.get(owner, source.id)).status).toBe("READY");
    await expect(images.projectImage(owner, target, source)).rejects.toThrow("来源图片");
    const imported = await assets.importFile(owner, target, source.id);
    expect((await assets.importFile(owner, target, source.id)).id).toBe(imported.id);
    expect(await images.projectImage(owner, target, source)).toMatchObject({ ...source, name: "外套参考.webp" });
    expect((await images.projectImages(owner, target, "file", "garment")).items).toContainEqual(expect.objectContaining(source));
    await expect(images.projectImage(owner, second, source)).rejects.toThrow("来源图片");
    expect((await room.summary(owner, target)).items).toHaveLength(0);
    await room.addItem(owner, target, { requestKey: randomUUID(), source, category: "outerwear", name: "外套" });
    expect((await room.summary(owner, target)).items).toHaveLength(1);
  });

  it("只显示主动加入的单品，裁切和保存均保留来源并重放同一请求", async () => {
    await prisma.wardrobeItem.create({ data: { projectId: project, name: "旧衣架单品" } });
    expect((await room.summary(owner, project)).items).toEqual([]);
    const command = {
      requestKey: randomUUID(), source: { kind: "asset" as const, id: sourceAssetId },
      name: "试衣卫衣", category: "top" as const, region: { x: .3, y: .2, width: .4, height: .3 },
    };
    const [a, b] = await Promise.all([room.addItem(owner, project, command), room.addItem(owner, project, command)]);
    expect(a.id).toBe(b.id);
    expect(a.currentRevision).toMatchObject({ sourceAssetId, name: "试衣卫衣" });
    expect(a.currentRevision.assetId).not.toBe(sourceAssetId);
    expect((await room.summary(owner, project)).items.map(item => item.name)).toEqual(["试衣卫衣"]);
    expect((await room.summary(owner, second)).items).toHaveLength(0);
    await expect(room.addItem(owner, second, { ...command, requestKey: randomUUID() })).rejects.toThrow("来源图片");
    const saved = await room.saveSet(owner, project, {
      requestKey: randomUUID(), name: "通勤搭配",
      items: [{ revisionId: a.currentRevision.id, layer: 0, wearNote: "" }],
    });
    expect(saved.currentSnapshot.items[0]?.sourceAssetId).toBe(sourceAssetId);
    expect((await room.summary(owner, project)).outfits[0]?.name).toBe("通勤搭配");
  });

  it("临时模特保持项目归属，保存后跨项目可用且归档保留已绑定版本", async () => {
    const source = { kind: "asset" as const, id: sourceAssetId };
    const temporary = await images.bind(owner, project, source);
    expect((await images.models(owner)).items).toEqual([]);
    await expect(images.boundModel(owner, second, temporary.id)).rejects.toThrow("不可用");
    const saved = await images.saveModel(owner, { projectId: project, source, name: "工作室模特", requestKey: randomUUID() });
    const crossProject = await images.bind(owner, second, { kind: "account", id: saved.id });
    expect(crossProject.accountModelId).toBe(saved.id);
    expect(await prisma.designAsset.findUnique({ where: { id: crossProject.id }, select: { projectId: true } })).toEqual({ projectId: second });
    expect((await images.models(outsider)).items).toEqual([]);
    await expect(images.bind(outsider, other, { kind: "account", id: saved.id })).rejects.toThrow("找不到账号");
    await images.archiveModel(owner, saved.id);
    expect((await images.models(owner)).items).toEqual([]);
    expect((await images.boundModel(owner, second, crossProject.id)).name).toBe("工作室模特");
  });

  it("五位内置模特对所有项目可见，绑定后可恢复且保持项目隔离", async () => {
    const summary = await room.summary(owner, project);
    expect(summary.defaultModel.name).toBe("默认模特");
    expect(summary.presetModels.map(model => model.name)).toEqual(["林冉", "阿玛拉", "索菲娅", "陈宇", "诺亚"]);
    expect((await room.summary(outsider, other)).presetModels).toEqual(summary.presetModels);
    for (const model of summary.presetModels) {
      expect(model.thumbnailUrl).toBe(`/api/fitting-room/models/${model.id}/preview?thumbnail=1`);
      const thumbnail = await images.modelImage(owner, model.id, true);
      expect(thumbnail.mimeType).toBe("image/webp");
      expect(await sharp(thumbnail.bytes).metadata()).toMatchObject({ height: 256, hasAlpha: true });
    }

    const selection = { kind: "preset" as const, id: "amara-ellis" };
    const bound = await images.bind(owner, project, selection);
    expect(bound).toMatchObject({ presetModelId: selection.id, name: "阿玛拉" });
    expect((await images.bind(owner, project, selection)).id).toBe(bound.id);
    expect(await images.boundModel(owner, project, bound.id)).toEqual(bound);
    const figure = await images.figure(owner, project, bound.id);
    expect(await sharp(figure.bytes).metadata()).toMatchObject({ height: 1536, hasAlpha: true });
    expect((await images.bind(outsider, other, selection)).id).not.toBe(bound.id);
    await expect(images.bind(outsider, project, selection)).rejects.toThrow("无权访问");
    await expect(images.bind(owner, project, { kind: "preset", id: "missing" })).rejects.toThrow("已不可用");
    await expect(images.archiveModel(owner, selection.id)).rejects.toThrow("找不到账号");
    expect((await images.models(owner)).items).toEqual([]);
  });

  it("模特前景按项目授权、同图并发只写一份，并保留供试穿使用的原图", async () => {
    const model = await images.bind(owner, project, { kind: "asset", id: sourceAssetId });
    expect(model.url).toBe(`/api/projects/${project}/fitting-room/figures/${model.id}`);
    const [a, b] = await Promise.all([images.figure(owner, project, model.id), images.figure(owner, project, model.id)]);
    expect(a.bytes.equals(b.bytes)).toBe(true);
    const writes = vi.mocked(storage.uploadBuffer).mock.calls.filter(([key]) => key.includes("/figures/") && key.endsWith(model.id + ".webp"));
    expect(writes).toHaveLength(1);
    const photo = await sharp(a.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(photo.data[3]).toBe(0);
    expect(photo.data[(Math.floor(photo.info.height / 2) * photo.info.width + Math.floor(photo.info.width / 2)) * 4 + 3]).toBeGreaterThan(230);
    expect((await images.readDefault()).equals(bytes)).toBe(true);
    await expect(images.figure(outsider, project, model.id)).rejects.toThrow("无权访问");
    await expect(images.figure(owner, second, model.id)).rejects.toThrow("找不到");
    await expect(images.figure(owner, project, sourceAssetId)).rejects.toThrow("找不到");
  });

  it("同一正面不重复排队，换人和重试独立，转台只读取对应带签名的正面", async () => {
    const item = await room.addItem(owner, project, {
      requestKey: randomUUID(), source: { kind: "asset", id: sourceAssetId }, name: "转台参考上装", category: "top",
    });
    const body: FittingFrontCreate = {
      requestKey: randomUUID(), modelAssetId: images.defaultModel(project).id, name: "展示搭配",
      layeringConfirmed: false, items: [{ revisionId: item.currentRevision.id, layer: 2, wearNote: "敞开穿" }],
    };
    const [a, parallel] = await Promise.all([room.createFront(owner, project, body),
      room.createFront(owner, project, { ...body, requestKey: randomUUID() })]);
    expect(parallel.id).toBe(a.id);
    if (!a.taskId) throw new Error("正面任务未建立");
    expect(await prisma.wardrobeTryOn.count({ where: { snapshotId: a.snapshotId } })).toBe(1);
    expect((await prisma.wardrobeOutfitSnapshot.findUnique({ where: { id: a.snapshotId }, include: { outfit: true } }))?.outfit.origin).toBe(FITTING_ROOM_ORIGIN);
    const newModel = await images.bind(owner, project, { kind: "preset", id: "chen-yu" });
    const different = await room.createFront(owner, project, { ...body, requestKey: randomUUID(), modelAssetId: newModel.id });
    expect(different.snapshotId).toBe(a.snapshotId);
    expect(different.id).not.toBe(a.id);
    await prisma.generationTask.update({ where: { id: a.taskId }, data: { status: "FAILED" } });
    expect((await room.front(owner, project, { modelAssetId: body.modelAssetId, selectionHash: a.selectionHash }))?.status).toBe("failed");
    const retry = await room.createFront(owner, project, { ...body, requestKey: randomUUID(), retryOf: a.id });
    expect(retry.id).not.toBe(a.id);
    if (!retry.taskId) throw new Error("重试任务未建立");
    const result = await image(project, retry.taskId);
    await prisma.generationTask.update({ where: { id: retry.taskId }, data: { status: "SUCCEEDED" } });
    const lookedUp = await room.front(owner, project, { modelAssetId: body.modelAssetId, selectionHash: a.selectionHash });
    expect(lookedUp?.results[0]).toEqual({ assetId: result.id, url: `/api/projects/${project}/fitting-room/figures/${result.id}` });
    expect((await sharp((await images.figure(owner, project, result.id)).bytes).metadata()).hasAlpha).toBe(true);
    expect((await room.front(owner, project, { modelAssetId: newModel.id, selectionHash: a.selectionHash }))?.status).toBe("queued");
    const orbitBody = { requestKey: randomUUID(), tryOnId: retry.id, frontAssetId: result.id };
    const [orbit, same] = await Promise.all([room.createOrbit(owner, project, orbitBody),
      room.createOrbit(owner, project, { ...orbitBody, requestKey: randomUUID() })]);
    expect(orbit.id).toBe(same.id);
    const { lastTryOn } = await room.summary(owner, project);
    expect(lastTryOn).toEqual({ modelId: body.modelAssetId, items: body.items, layeringConfirmed: false });
    if (!lastTryOn) throw new Error("项目未返回上次试穿的搭配");
    const resumed = await room.front(owner, project, { modelAssetId: lastTryOn.modelId, selectionHash: retry.selectionHash });
    expect(resumed).toMatchObject({ id: retry.id, results: [{ assetId: result.id }], orbit: { id: orbit.id } });
    expect((await room.summary(owner, second)).lastTryOn).toBeUndefined();
    await expect(room.summary(outsider, project)).rejects.toThrow("无权访问");
    await expect(room.createOrbit(owner, project, { ...orbitBody, requestKey: randomUUID(), tryOnId: different.id })).rejects.toThrow("尚不可用");
    await expect(room.player(outsider, project, orbit.id)).rejects.toThrow("无权访问");
    const row = await prisma.fittingOrbit.update({
      where: { id: orbit.id }, data: { status: "submitting", submittedAt: new Date() },
    });
    const key = new URL(fittingOrbitInputUrl(row)).searchParams.get("key");
    expect((await room.providerInput(row.id, key)).bytes.equals(bytes)).toBe(true);
    await expect(room.providerInput(row.id, "0".repeat(64))).rejects.toThrow("已失效");
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { submittedAt: new Date(Date.now() - 3_601_000) } });
    await expect(room.providerInput(row.id, key)).rejects.toThrow("已失效");

    const regenerate = await room.createFront(owner, project, { ...body, requestKey: randomUUID(), retryOf: retry.id });
    expect(regenerate.previousResult?.assetId).toBe(result.id);
    if (!regenerate.taskId) throw new Error("重新试穿任务未建立");
    await prisma.generationTask.update({ where: { id: regenerate.taskId }, data: { status: "FAILED" } });
    const afterFailure = await room.createFront(owner, project, { ...body, requestKey: randomUUID(), retryOf: regenerate.id });
    expect(afterFailure.previousResult?.assetId).toBe(result.id);
    expect(afterFailure.orbit).toBeNull();

    const grid = { frameWidth: 160, frameHeight: 240, columns: 2, rows: 2, frameCount: 4, sheetCount: 1 };
    const tile = await sharp(bytes).resize(160, 240).webp().toBuffer();
    const sheet = await sharp({ create: { width: 320, height: 480, channels: 3, background: "white" } })
      .composite([0, 1, 2, 3].map(i => ({ input: tile, left: (i % 2) * 160, top: Math.floor(i / 2) * 240 }))).webp().toBuffer();
    const keyPrefix = "fitting-room/orbits/" + orbit.id;
    await storage.uploadBuffer(keyPrefix + "/0.webp", sheet, "image/webp", createHash("sha256").update(sheet).digest("base64"));
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { status: "ready", manifest: grid } });
    const completed = { tryOnId: retry.id, orbitId: orbit.id, selection: lastTryOn };
    const lookup = { modelAssetId: lastTryOn.modelId, selectionHash: retry.selectionHash };
    expect((await room.summary(owner, project)).lastCompletedTryOn).toEqual(completed);
    expect((await room.summary(owner, second)).lastCompletedTryOn).toBeUndefined();
    expect(await room.front(owner, project, lookup)).toMatchObject({ id: afterFailure.id, completedTryOn: completed });
    expect(await room.front(owner, project, { ...lookup, tryOnId: retry.id })).toMatchObject({
      id: retry.id, status: "ready", results: [{ assetId: result.id }], orbit: { id: orbit.id, status: "ready" },
    });
    expect(await room.front(owner, project, { ...lookup, modelAssetId: newModel.id, tryOnId: retry.id })).toBeNull();
    const upgraded = await room.playerImage(owner, project, orbit.id, "0");
    expect(await sharp(upgraded.bytes).metadata()).toMatchObject({ width: 320, height: 480, hasAlpha: true });
    await expect(room.playerImage(outsider, project, orbit.id, "0")).rejects.toThrow("无权访问");
    const legacyPlayer = await room.player(owner, project, orbit.id);
    expect(legacyPlayer.sheets[0]).toContain("?scene=");
    expect(legacyPlayer.upgrading).toBeUndefined();
    expect((await images.readObject(keyPrefix + "/0.webp")).bytes.equals(sheet)).toBe(true);
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { videoKey: keyPrefix + "/source.mp4" } });
    expect((await room.player(owner, project, orbit.id)).upgrading).toBe(true);
    expect(queue.upgradeOrbit).toHaveBeenCalledWith(orbit.id);
    const atlasId = randomUUID();
    await expect(room.playerImage(owner, project, orbit.id, "0", atlasId)).rejects.toThrow("找不到");
    await storage.uploadBuffer(fittingOrbitFrameKey(orbit.id, "0", atlasId, 2), upgraded.bytes, "image/webp", createHash("sha256").update(upgraded.bytes).digest("base64"));
    const previousManifest = { ...grid, foreground: "modnet-v1", atlasVersion: 2, atlasId, previousAtlas: "white" };
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { manifest: previousManifest } });
    expect(await room.player(owner, project, orbit.id)).toMatchObject({ atlasVersion: 2, upgrading: true });
    expect((await room.playerImage(owner, project, orbit.id, "0", atlasId)).bytes.equals(upgraded.bytes)).toBe(true);

    const hdAtlasId = randomUUID();
    const hdGrid = { ...grid, frameWidth: 320, frameHeight: 480, columns: 1, sheetCount: 2 };
    const hd = await sharp(upgraded.bytes).resize(320, 960, { fit: "fill" }).webp().toBuffer();
    await storage.uploadBuffer(fittingOrbitFrameKey(orbit.id, "0", hdAtlasId, 3), hd, "image/webp", createHash("sha256").update(hd).digest("base64"));
    const previousHd = { ...hdGrid, foreground: "modnet-v1", atlasVersion: 3, atlasId: hdAtlasId, previousManifest };
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { manifest: previousHd } });
    expect(await room.player(owner, project, orbit.id)).toMatchObject({ atlasVersion: 3, upgrading: true });

    const correctedAtlasId = randomUUID();
    const corrected = await sharp(hd).flop().webp().toBuffer();
    await storage.uploadBuffer(fittingOrbitFrameKey(orbit.id, "0", correctedAtlasId), corrected, "image/webp",
      createHash("sha256").update(corrected).digest("base64"));
    await prisma.fittingOrbit.update({ where: { id: orbit.id }, data: { manifest: {
      ...hdGrid, foreground: "modnet-v1", atlasVersion: FITTING_ROOM_ATLAS_VERSION, atlasId: correctedAtlasId,
      previousManifest: previousHd,
    } } });
    const refreshed = await room.player(owner, project, orbit.id);
    expect(refreshed.sheets[0]).toContain(correctedAtlasId);
    expect(refreshed).toMatchObject(hdGrid);
    expect(refreshed.upgrading).toBeUndefined();
    expect((await room.playerImage(owner, project, orbit.id, "0")).bytes.equals(corrected)).toBe(true);
    expect((await room.playerImage(owner, project, orbit.id, "0", hdAtlasId)).bytes.equals(hd)).toBe(true);
    expect((await room.playerImage(owner, project, orbit.id, "0", atlasId)).bytes.equals(upgraded.bytes)).toBe(true);
    await expect(room.playerImage(owner, project, orbit.id, "1", atlasId)).rejects.toThrow("找不到这一组");
    expect((await room.playerImage(owner, project, orbit.id, "0", "white")).bytes.equals(upgraded.bytes)).toBe(true);
    await expect(room.playerImage(outsider, project, orbit.id, "0", atlasId)).rejects.toThrow("无权访问");
  });
});
