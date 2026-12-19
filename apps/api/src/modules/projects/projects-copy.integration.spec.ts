import { randomUUID } from "node:crypto";
import { prisma, type SimilarityAnalysisStatus } from "@fashion/db";
import { canvasMediaUrl, canvasMediaPayloadSchema } from "@fashion/shared";
import { expect, it, vi } from "vitest";
import { assetQuerySchema } from "../asset-library/asset-library.schemas";
import { AssetLibraryService } from "../asset-library/asset-library.service";
import { CollectionsService } from "../collections/collections.service";
import { RunwayService } from "../runway/runway.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { StudioService } from "../studio/studio.service";
import { listProjectsSchema } from "./projects.schemas";
import { ProjectsService } from "./projects.service";

vi.mock("node:crypto", async (load) => {
  const crypto = await load<typeof import("node:crypto")>();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});

it("项目封面、作品统计和副本排除内部蒙版及探针，保留归档作品", async () => {
  const user = await prisma.user.create({
    data: {
      email: `copy-visible-${crypto.randomUUID()}@example.invalid`,
      ownedWorkspaces: { create: { name: "工作室", projects: { create: [{ name: "成衣" }, { name: "只有内部素材" }] } } },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  try {
    const projects = new ProjectsService(prisma);
    const [source, internal] = fixtureAt(user.ownedWorkspaces, 0).projects;
    if (!source || !internal) throw new Error("缺少源项目");
    const original = crypto.randomUUID();
    const archivedAt = new Date("2026-10-01T12:00:00Z");
    await prisma.designAsset.create({ data: {
      id: original, projectId: source.id, rootAssetId: original, operation: "GENERATED", url: "s3://design/look.png",
      createdAt: archivedAt, archivedAt,
    } });
    for (const { id: projectId } of [source, internal]) {
      const mask = crypto.randomUUID();
      await prisma.designAsset.create({ data: {
        id: mask, projectId, rootAssetId: mask, operation: "GENERATED", url: "s3://design/mask.png",
        designStep: { create: { projectId, actor: "wardrobe", tool: "wardrobe-material-mask", intent: "内部蒙版", inputSnapshot: {} } },
      } });
      const task = await prisma.generationTask.create({ data: {
        projectId, userId: user.id, taskType: "i2i", input: {},
        compiledPrompt: { notes: ["wardrobe-material-alpha-probe:v1"] }, status: "SUCCEEDED",
      } });
      const probe = crypto.randomUUID();
      await prisma.designAsset.create({ data: {
        id: probe, projectId, rootAssetId: probe, generationTaskId: task.id, operation: "GENERATED", url: "s3://design/probe.png",
      } });
      if (projectId === internal.id) {
        await prisma.project.update({ where: { id: projectId }, data: { coverAssetId: mask } });
      }
    }
    const copy = await projects.duplicate(user.id, source.id, crypto.randomUUID());
    const copiedAssets = await prisma.designAsset.findMany({ where: { projectId: copy.id } });
    expect(copiedAssets).toMatchObject([{ url: "s3://design/look.png", archivedAt }]);
    expect(copy.coverAssetId).toBe(copiedAssets[0]?.id);
    const list = await projects.list(user.id, listProjectsSchema.parse({}));
    expect(list.stats).toEqual({ activeProjects: 3, totalAssets: 2, coverRate: 67 });
    expect(list.items.find(item => item.id === source.id)).toMatchObject({ assetCount: 1, coverAssetId: original });
    expect(list.items.find(item => item.id === internal.id)).toMatchObject({ assetCount: 0, coverUrl: null });
    expect(await projects.get(user.id, internal.id)).toMatchObject({ assetCount: 0, coverAssetId: null });
    expect(await prisma.designAsset.count({ where: { projectId: source.id } })).toBe(3);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("旧系列引用的内部底图可再次复制，始终不作为封面或独立作品发布", async () => {
  const user = await prisma.user.create({
    data: {
      email: `copy-internal-${crypto.randomUUID()}@example.invalid`,
      ownedWorkspaces: { create: { name: "旧工作室", projects: { create: { name: "旧底图" } } } },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  try {
    const source = fixtureAt(fixtureAt(user.ownedWorkspaces, 0).projects, 0);
    const mask = crypto.randomUUID();
    const url = "s3://design/internal.png";
    await prisma.designAsset.create({ data: {
      id: mask, projectId: source.id, rootAssetId: mask, operation: "GENERATED", url,
      designStep: { create: { projectId: source.id, actor: "wardrobe", tool: "wardrobe-material-detail", intent: "内部细节", inputSnapshot: {} } },
    } });
    await prisma.collection.create({ data: {
      name: "历史关联", projectId: source.id, heroAssetId: mask,
      looks: { create: { designAssetId: mask, isHero: true, ordinal: 1 } },
    } });
    const projects = new ProjectsService(prisma);
    const first = await projects.duplicate(user.id, source.id, crypto.randomUUID());
    const second = await projects.duplicate(user.id, first.id, crypto.randomUUID());
    for (const copy of [first, second]) {
      expect(copy).toMatchObject({ assetCount: 0, coverAssetId: null });
      const copied = await prisma.collection.findFirstOrThrow({
        where: { projectId: copy.id }, include: { heroAsset: true, looks: true },
      });
      expect(copied.heroAssetId).not.toBe(mask);
      expect(copied.heroAsset).toMatchObject({ projectId: copy.id, generationTaskId: null, url });
      expect(copied.looks).toMatchObject([{ designAssetId: copied.heroAssetId }]);
      expect(await prisma.generationTask.count({ where: { projectId: copy.id } })).toBe(0);
    }
    const library = new AssetLibraryService(prisma, new ProjectAccessPolicy(prisma), {} as never);
    expect((await library.list(user.id, assetQuerySchema.parse({}))).items).toEqual([]);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("系列引用其他项目的核心款时回滚整个副本，更正后可用原编号重试", async () => {
  const user = await prisma.user.create({
    data: {
      email: `copy-cross-project-${crypto.randomUUID()}@example.invalid`,
      ownedWorkspaces: { create: { name: "工作室", projects: { create: [{ name: "源项目" }, { name: "对照项目" }] } } },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  try {
    const workspace = fixtureAt(user.ownedWorkspaces, 0);
    const [source, other] = workspace.projects;
    if (!source || !other) throw new Error("缺少对照项目");
    const local = crypto.randomUUID(), foreign = crypto.randomUUID();
    await prisma.designAsset.createMany({ data: [
      { id: local, rootAssetId: local, projectId: source.id, operation: "GENERATED", url: "s3://design/local.png" },
      { id: foreign, rootAssetId: foreign, projectId: other.id, operation: "GENERATED", url: "s3://design/foreign.png" },
    ] });
    const collection = await prisma.collection.create({ data: {
      projectId: source.id, name: "待核对", heroAssetId: foreign,
    } });
    const key = crypto.randomUUID();
    const projects = new ProjectsService(prisma);
    await expect(projects.duplicate(user.id, source.id, key)).rejects.toMatchObject({
      status: 409, response: { code: "PROJECT_COPY_REFERENCE_UNAVAILABLE" },
    });
    expect(await prisma.project.count({ where: { wsId: workspace.id } })).toBe(2);
    await prisma.collection.update({ where: { id: collection.id }, data: { heroAssetId: local } });
    const copy = await projects.duplicate(user.id, source.id, key);
    expect(await prisma.designAsset.findMany({ where: { projectId: copy.id } })).toMatchObject([{ url: "s3://design/local.png" }]);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("复制多个系列保留手工编辑与锁定项，不继承原项目的提取任务", async () => {
  const user = await prisma.user.create({
    data: {
      email: `copy-dna-${crypto.randomUUID()}@example.invalid`,
      ownedWorkspaces: { create: { name: "工作室", projects: { create: { name: "设计方向" } } } },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  const source = fixtureAt(fixtureAt(user.ownedWorkspaces, 0).projects, 0);
  const collections = new CollectionsService(prisma, {} as never, {} as never, {} as never);
  try {
    const attemptId = crypto.randomUUID();
    const deadline = new Date(Date.now() + 60_000);
    for (const name of ["手工系列", "提取中系列"]) {
      const id = crypto.randomUUID();
      await prisma.designAsset.create({ data: {
        id, projectId: source.id, rootAssetId: id, operation: "GENERATED", url: `s3://design/${id}.png`,
      } });
      const manual = name === "手工系列";
      const collection = await prisma.collection.create({ data: {
        name, projectId: source.id, heroAssetId: id,
        dna: { create: {
          extractionStatus: "FAILED", palette: [], fabrics: [], silhouettes: [], moodWords: [], referenceFileIds: [],
          ...(!manual && { extractionPhase: "running", extractionAttemptId: attemptId, extractionDeadlineAt: deadline }),
        } },
        looks: { create: { designAssetId: id, ordinal: 1, isHero: true } },
      } });
      if (manual) await collections.updateDna(user.id, collection.id, {
        fabrics: ["手织羊毛"], locks: { fabrics: true },
      });
    }
    const projects = new ProjectsService(prisma);
    const copy = await projects.duplicate(user.id, source.id, crypto.randomUUID());
    const items = await collections.list(user.id, copy.id);
    expect(items).toHaveLength(2);
    expect(items.find(item => item.name === "手工系列")?.dna).toMatchObject({
      extractionStatus: "manual", extractionRetryable: false, fabrics: ["手织羊毛"], locks: { fabrics: true },
    });
    expect(items.find(item => item.name === "提取中系列")?.dna).toMatchObject({
      extractionStatus: "failed", extractionRetryable: true, extractionDeadlineAt: null, fabrics: [],
    });
    expect(await prisma.collectionDna.count({ where: { collection: { projectId: copy.id }, extractionAttemptId: { not: null } } })).toBe(0);
    expect(await prisma.collectionDna.findUnique({ where: { extractionAttemptId: attemptId } })).toMatchObject({
      extractionPhase: "running", extractionDeadlineAt: deadline,
    });
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("复制系列保留已得分数，未完成的扩展款可单独重试，矩阵使用副本的资产顺序", async () => {
  const user = await prisma.user.create({ data: { email: `copy-looks-${crypto.randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "工作室", projects: { create: { name: "春季系列" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const source = user.ownedWorkspaces[0]?.projects[0];
  if (!source) throw new Error("缺少源项目");
  try {
    const states: SimilarityAnalysisStatus[] = ["PENDING", "PENDING", "RUNNING", "READY", "FAILED"];
    const ids = states.map(() => crypto.randomUUID()).sort();
    const hero = fixtureAt(ids, 0);
    await prisma.designAsset.createMany({ data: ids.map(id => ({
      id, projectId: source.id, rootAssetId: hero, operation: "GENERATED", url: `s3://design/${id}.png`,
    })) });
    const collection = await prisma.collection.create({ data: {
      name: "新春", projectId: source.id, heroAssetId: hero, looks: { create: ids.map((designAssetId, index) => ({
        designAssetId, ordinal: index + 1, isHero: index === 0, analysisStatus: fixtureAt(states, index),
        analysisAttemptId: index === 2 ? crypto.randomUUID() : null, similarityScore: 0.55 + index / 10, warningIgnored: index === 2,
      })) },
    } });
    const pairs = ids.flatMap((leftAssetId, i) => ids.slice(i + 1).map((rightAssetId, j) => ({
      collectionId: collection.id, leftAssetId, rightAssetId, score: 0.5 + i / 10 + j / 100,
    })));
    await prisma.collectionLookSimilarity.createMany({ data: pairs });
    const originalLooks = await prisma.collectionLook.findMany({ where: { collectionId: collection.id }, orderBy: { ordinal: "asc" } });
    const studio = new StudioService(prisma, new ProjectAccessPolicy(prisma));
    const draft = await studio.saveDocument(user.id, source.id, { type: "COLLECTION_SLOT", requestKey: crypto.randomUUID(),
      payload: { name: "待确认核心款", category: "外套", collectionId: collection.id, notes: "初稿" } });
    const heroSlot = await studio.saveDocument(user.id, source.id, { type: "COLLECTION_SLOT", requestKey: crypto.randomUUID(),
      documentId: draft.id, expectedVersion: draft.version,
      payload: { name: "已确定的核心款", category: "外套", collectionId: collection.id, role: "HERO", status: "DONE",
        assetId: hero, notes: "保留落肩" } });
    const vestSlot = await studio.saveDocument(user.id, source.id, { type: "COLLECTION_SLOT", requestKey: crypto.randomUUID(),
      payload: { name: "设计中的背心", category: "背心", collectionId: collection.id, status: "DESIGNING", notes: "手工进度" } });
    const knitSlot = await studio.saveDocument(user.id, source.id, { type: "COLLECTION_SLOT", requestKey: crypto.randomUUID(),
      payload: { name: "确认针织的位置", category: "针织", collectionId: collection.id, status: "REVIEW" } });
    await prisma.studioDocument.updateMany({
      where: { documentId: { in: [vestSlot.id, knitSlot.id] } }, data: { createdAt: new Date("2026-01-01T09:00:00Z") },
    });
    const sourcePlanning = await studio.summary(user.id, source.id);

    // Force every remapped pair to reverse. The database enforces left_asset_id < right_asset_id.
    const orderedReads = prisma.$extends({ query: { project: { findUnique({ args, query }) {
      const assets = args.include?.designAssets;
      if (assets && typeof assets === "object" && !assets.take) assets.orderBy = { id: "asc" };
      return query(args);
    } } } });
    const mappedIds = ids.map(() => crypto.randomUUID()).sort().reverse();
    for (const id of mappedIds) vi.mocked(randomUUID).mockReturnValueOnce(id);
    const projects = new ProjectsService(orderedReads as unknown as typeof prisma);
    const copy = await projects.duplicate(user.id, source.id, crypto.randomUUID());
    const copied = await prisma.collection.findFirstOrThrow({ where: { projectId: copy.id }, include: {
      looks: { orderBy: { ordinal: "asc" }, include: { designAsset: true } }, similarities: true,
    } });
    const copiedPlanning = await studio.summary(user.id, copy.id);
    expect(copiedPlanning.slots.map(item => item.currentRevision.payload.name))
      .toEqual(sourcePlanning.slots.map(item => item.currentRevision.payload.name));
    const copiedSlot = fixtureAt(copiedPlanning.slots, 0);
    expect(copiedSlot.id).not.toBe(heroSlot.id);
    expect(copiedSlot.revisions).toHaveLength(1);
    expect(copiedSlot.version).toBe(heroSlot.version);
    expect(copiedSlot.currentRevision.payload).toMatchObject({
      collectionId: copied.id, assetId: copied.heroAssetId, notes: "保留落肩", role: "HERO", status: "DONE",
    });
    expect(copiedPlanning.assets.find(asset => asset.id === copied.heroAssetId)?.url)
      .toContain(`/api/design-assets/${copied.heroAssetId}/content`);
    const designing = copiedPlanning.slots.find(item => item.currentRevision.payload.name === "设计中的背心");
    expect(designing?.currentRevision.payload).toMatchObject({ collectionId: copied.id, status: "DESIGNING" });
    const changed = await studio.saveDocument(user.id, copy.id, { type: "COLLECTION_SLOT", requestKey: crypto.randomUUID(),
      documentId: copiedSlot.id, expectedVersion: copiedSlot.version,
      payload: { ...copiedSlot.currentRevision.payload, notes: "副本改用立领" } });
    expect(changed.currentRevision.payload).toMatchObject({ notes: "副本改用立领" });
    expect((await studio.summary(user.id, source.id)).slots).toEqual(sourcePlanning.slots);
    expect(copied.looks.map(look => look.designAssetId)).toEqual(mappedIds);
    expect(copied.looks.map(look => look.analysisStatus)).toEqual(["PENDING", "FAILED", "FAILED", "READY", "FAILED"]);
    for (const [index, look] of copied.looks.entries()) {
      const sourceLook = fixtureAt(originalLooks, index);
      expect(look).toMatchObject({
        analysisAttemptId: null, isHero: index === 0, similarityScore: sourceLook.similarityScore,
        warningIgnored: sourceLook.warningIgnored, designAsset: { projectId: copy.id, url: `s3://design/${ids[index]}.png` },
      });
    }
    const remapped = new Map(ids.map((id, index) => [id, fixtureAt(mappedIds, index)]));
    expect(copied.similarities).toHaveLength(pairs.length);
    for (const pair of pairs) {
      expect(copied.similarities).toContainEqual(expect.objectContaining({
        leftAssetId: remapped.get(pair.rightAssetId), rightAssetId: remapped.get(pair.leftAssetId), score: pair.score,
      }));
    }
    expect(await prisma.workflowOutbox.count({ where: { projectId: copy.id } })).toBe(0);
    expect(await prisma.generationTask.count({ where: { projectId: copy.id } })).toBe(0);
    const interrupted = fixtureAt(copied.looks, 2);
    const collections = new CollectionsService(prisma, {} as never, {} as never, {} as never);
    expect(await collections.retryLookSimilarity(user.id, copied.id, interrupted.designAssetId, interrupted.updatedAt.toISOString()))
      .toMatchObject({ analysisStatus: "pending", warningIgnored: true });
    expect(await prisma.workflowOutbox.count({ where: { projectId: copy.id } })).toBe(1);
    expect(await prisma.collectionLook.findMany({ where: { collectionId: collection.id }, orderBy: { ordinal: "asc" } })).toEqual(originalLooks);
  } finally {
    vi.mocked(randomUUID).mockReset();
    await prisma.studioDocument.deleteMany({ where: { ownerId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("复制画布用过的成片与配乐，源项目删除后副本和再次复制均可独立读取", async () => {
  const user = await prisma.user.create({
    data: { email: `copy-media-${crypto.randomUUID()}@example.invalid`,
      ownedWorkspaces: { create: { name: "媒体校样", projects: { create: [{ name: "源项目" }, { name: "同账户的其他项目" }] } } } },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  try {
    const workspace = fixtureAt(user.ownedWorkspaces, 0);
    const source = workspace.projects.find(project => project.name === "源项目");
    const other = workspace.projects.find(project => project.name === "同账户的其他项目");
    if (!source || !other) throw new Error("缺少用于核对权限的项目");
    const show = await prisma.runwayShow.create({ data: {
      projectId: source.id, ownerId: user.id, title: "秋冬秀", draft: {}, requestKey: crypto.randomUUID(),
    } });
    const run = await prisma.runwayRun.create({ data: {
      projectId: source.id, userId: user.id, showId: show.id, requestKey: crypto.randomUUID(),
      inputSnapshot: {}, modelSnapshot: { mode: "live" }, status: "SUCCEEDED",
    } });
    const media = await prisma.runwayMedia.createManyAndReturn({ data: [
      { kind: "FINAL_VIDEO", mimeType: "video/mp4", originalName: "秋冬成片.mp4", width: 640, height: 480, source: {} },
      { kind: "MUSIC", mimeType: "audio/mpeg", originalName: "秀场配乐.mp3", width: null, height: null, source: {} },
      { kind: "FINAL_VIDEO", mimeType: "video/mp4", originalName: "输入媒体.mp4", width: 640, height: 480, source: { input: true } },
    ].map(item => ({ ...item, projectId: source.id, runId: run.id, durationMs: 1000, sizeBytes: 202,
      sha256: "a".repeat(64), objectKey: `runway/copy-test/${crypto.randomUUID()}` })) });
    const uploaded = await prisma.fileAsset.create({ data: {
      ownerId: user.id, status: "READY", originalName: "上传的鼓点视频.webm", mimeType: "video/webm", sizeBytes: 240,
      sha256: "b".repeat(64), objectKey: `originals/${user.id}/${crypto.randomUUID()}/source`,
    } });
    const generated = media.filter(item => !item.originalName.startsWith("输入"));
    const nodes = media.map(item => ({ id: crypto.randomUUID(), type: "media", kind: "asset", title: item.originalName,
      status: "completed", x: 120, y: 240, payload: {
        mediaId: item.id, mediaKind: item.mimeType.startsWith("video/") ? "video" : "audio", mimeType: item.mimeType,
        runId: run.id, showId: show.id, mediaUrl: canvasMediaUrl(source.id, item.id),
        width: item.width, height: item.height, durationMs: item.durationMs,
      } }));
    const localNode = { id: crypto.randomUUID(), type: "media", kind: "asset", title: uploaded.originalName, status: "completed", x: 400, y: 240,
      payload: { mediaId: uploaded.id, fileAssetId: uploaded.id, mediaKind: "video", mimeType: uploaded.mimeType,
        mediaUrl: canvasMediaUrl(source.id, uploaded.id, uploaded.id), width: null, height: null, durationMs: null } };
    const malformedUrl = "/api/design-assets/%E0%A4/thumbnail";
    const annotation = { id: crypto.randomUUID(), type: "reference_text", kind: "asset", title: "历史对象属性", x: 30, y: 20,
      payload: { text: "保留对照笔记", historicalPreview: malformedUrl } };
    await prisma.workflowGraph.create({ data: { projectId: source.id, nodes: { create: [...nodes, localNode, annotation] } } });
    const placed = generated.map(item => {
      const node = nodes.find(candidate => candidate.payload.mediaId === item.id);
      if (!node) throw new Error("缺少已摆放节点");
      return { node, shapeId: `shape:generated-media-${crypto.randomUUID()}` };
    });
    await prisma.canvasDocument.create({ data: {
      projectId: source.id, initializedFrom: "empty",
      snapshot: {
        document: { store: Object.fromEntries(placed.map(({ node, shapeId }) => [shapeId,
          { id: shapeId, typeName: "shape", type: "fashion-media", props: { mediaUrl: node.payload.mediaUrl } }])) },
        placementHints: Object.fromEntries(placed.map(({ shapeId }) => [shapeId, { x: 120, y: 240 }])),
      },
    } });
    await prisma.canvasObjectBinding.createMany({ data: placed.map(({ node, shapeId }) => ({ projectId: source.id, nodeId: node.id, shapeId })) });

    const projects = new ProjectsService(prisma);
    const runway = new RunwayService(prisma, new ProjectAccessPolicy(prisma), {} as never);
    const first = await projects.duplicate(user.id, source.id, crypto.randomUUID());
    await projects.remove(user.id, source.id);
    const second = await projects.duplicate(user.id, first.id, crypto.randomUUID());
    for (const copy of [first, second]) {
      expect(copy.canvasObjectCount).toBe(placed.length);
      const snapshots = await prisma.projectMediaSnapshot.findMany({ where: { projectId: copy.id } });
      expect(snapshots.map(item => item.id).sort()).toEqual(generated.map(item => item.id).sort());
      expect(await prisma.runwayRun.count({ where: { projectId: copy.id } })).toBe(0);
      expect(await prisma.runwayMedia.count({ where: { projectId: copy.id } })).toBe(0);
      expect(await prisma.generationTask.count({ where: { projectId: copy.id } })).toBe(0);
      const graph = await prisma.workflowGraph.findUniqueOrThrow({ where: { projectId: copy.id }, include: { nodes: true } });
      for (const item of generated) {
        const node = graph.nodes.find(candidate => candidate.title === item.originalName);
        expect(node?.payload).toMatchObject({ mediaId: item.id, copied: true, mediaUrl: canvasMediaUrl(copy.id, item.id) });
        expect(node?.payload).not.toHaveProperty("showId");
        expect(node?.payload).not.toHaveProperty("runId");
        expect(canvasMediaPayloadSchema.safeParse(node?.payload).success).toBe(true);
        expect(node?.id).not.toBe(nodes.find(original => original.title === item.originalName)?.id);
        await expect(runway.media(user.id, copy.id, item.id)).resolves.toMatchObject({
          objectKey: item.objectKey, mimeType: item.mimeType, sizeBytes: item.sizeBytes, originalName: item.originalName,
        });
        await expect(runway.media(user.id, other.id, item.id)).rejects.toMatchObject({ status: 404 });
        await expect(runway.media(user.id, source.id, item.id)).rejects.toMatchObject({ status: 404 });
      }
      expect(graph.nodes.find(candidate => candidate.title === localNode.title)?.payload).toEqual(localNode.payload);
      expect(graph.nodes.find(candidate => candidate.title === annotation.title)?.payload).toEqual(annotation.payload);
      expect(await prisma.canvasObjectBinding.count({ where: { projectId: copy.id } })).toBe(placed.length);
    }
  } finally {
    await prisma.workspace.deleteMany({ where: { ownerId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}, 30_000);

function fixtureAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`缺少索引为 ${index} 的测试款式`);
  return item;
}
