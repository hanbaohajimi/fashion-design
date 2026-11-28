import { prisma } from "@fashion/db";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Request, Response, NextFunction } from "express";
import type { CanvasDocumentView, CanvasSave, LibraryAsset } from "@fashion/shared";
import { CanvasService } from "../canvas/canvas.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { S3FileStorage } from "../files/storage.service";
import { AssetLibraryService } from "./asset-library.service";
import { AssetLibraryController } from "./asset-library.controller";
import { ProjectGeneratedFilesService } from "../project-generated-files/project-generated-files.service";
import { ProjectGeneratedFilesController } from "../project-generated-files/project-generated-files.controller";
import { assetQuerySchema, type AssetQuery } from "./asset-library.schemas";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("测试数据缺失");
  return value;
}
const storage = new S3FileStorage();
const service = new AssetLibraryService(
  prisma,
  new ProjectAccessPolicy(prisma),
  storage,
);
const generated = new ProjectGeneratedFilesService(prisma, new ProjectAccessPolicy(prisma), storage);
const at = new Date("2026-11-14T00:00:00Z");
const query = (overrides: Partial<AssetQuery> = {}) =>
  assetQuerySchema.parse(overrides);
const ids: string[] = [];
let app: INestApplication,
  owner = "",
  viewer = "",
  stranger = "",
  workspace = "",
  project = "",
  second = "",
  fileId = "",
  exportId = "",
  objectKey = "";
let bytes: Buffer;
it("用系列新名或带空格的历史名称查找样册，两处目录都保留完成时的文件名", async () => {
  const assetId = randomUUID();
  await prisma.designAsset.create({ data: { id: assetId, projectId: project, rootAssetId: assetId, operation: "GENERATED", url: `s3://${objectKey}` } });
  const series = await prisma.collection.create({ data: { projectId: project, heroAssetId: assetId, name: "晚秋 · 松影" } });
  const fileName = "春港-100%_亚麻-lookbook.pdf";
  const pdf = await prisma.exportJob.create({ data: { projectId: project, collectionId: series.id, userId: owner, format: "PDF",
    quality: "STANDARD", watermark: false, status: "SUCCEEDED", mimeType: "application/pdf", fileName,
    objectKey: `integration/record-only/${randomUUID()}`, sizeBytes: 100, expiresAt: new Date(Date.now() + 600000) } });
  try {
    for (const q of ["晚秋 · 松影", "春港 100%_亚麻"]) {
      const library = await service.list(owner, query({ q, kind: "document" }));
      expect(library.items).toEqual([expect.objectContaining({ title: fileName, sourceHref: `/${project}?collectionId=${series.id}` })]);
      const results = await generated.list(owner, project, { q, kind: "document", limit: 20 });
      expect(results.items).toEqual([expect.objectContaining({ title: fileName })]);
      expect((await service.list(stranger, query({ q, kind: "document" }))).items).toEqual([]);
    }
  } finally {
    await prisma.exportJob.delete({ where: { id: pdf.id } }); await prisma.collection.delete({ where: { id: series.id } });
    await prisma.designAsset.delete({ where: { id: assetId } });
  }
});
beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email: `asset-library-${randomUUID()}@example.com`,
      ownedWorkspaces: {
        create: {
          name: "资产库验证",
          projects: {
            create: [
              { name: "秋冬项目" },
              { name: "春夏项目", archived: true },
            ],
          },
        },
      },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  owner = user.id;
  workspace = required(user.ownedWorkspaces[0]).id;
  project = required(required(user.ownedWorkspaces[0]).projects[0]).id;
  second = required(required(user.ownedWorkspaces[0]).projects[1]).id;
  viewer = (
    await prisma.user.create({
      data: { email: `asset-reader-${randomUUID()}@example.com` },
    })
  ).id;
  stranger = (
    await prisma.user.create({
      data: { email: `asset-stranger-${randomUUID()}@example.com` },
    })
  ).id;
  bytes = await sharp({
    create: {
      width: 24,
      height: 32,
      channels: 4,
      background: { r: 45, g: 90, b: 60, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  objectKey = `integration/asset-library/${randomUUID()}/upload.png`;
  await storage.uploadBuffer(
    objectKey,
    bytes,
    "image/png",
    createHash("sha256").update(bytes).digest("base64"),
  );
  const file = await prisma.fileAsset.create({
    data: {
      ownerId: owner,
      originalName: "共享参考.png",
      mimeType: "image/png",
      sizeBytes: bytes.length,
      sha256: randomUUID(),
      objectKey,
      status: "READY",
      width: 24,
      height: 32,
    },
  });
  fileId = file.id;
  for (const projectId of [project, second]) {
    const id = randomUUID();
    await prisma.designAsset.create({
      data: {
        id,
        rootAssetId: id,
        projectId,
        operation: "IMPORTED",
        sourceFileId: fileId,
        url: `s3://${objectKey}`,
        createdAt: at,
      },
    });
  }
  for (let i = 0; i < 7; i++) {
    const id = randomUUID();
    ids.push(id);
    await prisma.designAsset.create({
      data: {
        id,
        rootAssetId: id,
        projectId: i % 2 ? second : project,
        operation: "GENERATED",
        url: `s3://${objectKey}`,
        createdAt: at,
        designStep: {
          create: {
            projectId: i % 2 ? second : project,
            actor: "test",
            tool: "t2i",
            intent: `外套方案 ${i}`,
            inputSnapshot: {},
          },
        },
      },
    });
  }
  const mask = randomUUID();
  await prisma.designAsset.create({
    data: {
      id: mask,
      rootAssetId: mask,
      projectId: project,
      operation: "GENERATED",
      url: `s3://${objectKey}`,
      designStep: {
        create: {
          projectId: project,
          actor: "test",
          tool: "wardrobe-material-mask",
          intent: "内部蒙版",
          inputSnapshot: {},
        },
      },
    },
  });
  const deleted = await prisma.project.create({
    data: { wsId: workspace, name: "已删除项目", deletedAt: at },
  });
  const hidden = randomUUID();
  await prisma.designAsset.create({
    data: {
      id: hidden,
      rootAssetId: hidden,
      projectId: deleted.id,
      operation: "GENERATED",
      url: `s3://${objectKey}`,
    },
  });
  const show = await prisma.runwayShow.create({
    data: {
      projectId: project,
      ownerId: owner,
      title: "服装秀测试",
      draft: {},
      requestKey: randomUUID(),
    },
  });
  const run = await prisma.runwayRun.create({
    data: {
      projectId: project,
      userId: owner,
      showId: show.id,
      requestKey: randomUUID(),
      inputSnapshot: {},
      status: "SUCCEEDED",
    },
  });
  for (const uploaded of [false, true])
    await prisma.runwayMedia.create({
      data: {
        projectId: project,
        runId: run.id,
        kind: uploaded ? "model" : "music",
        mimeType: uploaded ? "image/png" : "audio/mpeg",
        originalName: uploaded ? "模特参考.png" : "生成音乐.mp3",
        objectKey: `integration/record-only/${randomUUID()}`,
        sha256: randomUUID(),
        sizeBytes: 12,
        source: { input: uploaded },
        createdAt: at,
      },
    });
  for (const expired of [false, true]) {
    const record = await prisma.exportJob.create({
      data: {
        projectId: project,
        userId: owner,
        format: "PDF",
        quality: "STANDARD",
        watermark: false,
        status: expired ? "EXPIRED" : "SUCCEEDED",
        objectKey: `integration/record-only/${randomUUID()}`,
        fileName: "技术包.pdf",
        expiresAt: expired ? at : new Date(Date.now() + 600000),
        createdAt: at,
      },
    });
    if (expired) exportId = record.id;
  }
  const module = await Test.createTestingModule({
    controllers: [AssetLibraryController, ProjectGeneratedFilesController],
    providers: [{ provide: AssetLibraryService, useValue: service }, { provide: ProjectGeneratedFilesService, useValue: generated }],
  }).compile();
  app = module.createNestApplication();
  app.use(
    (req: Request & { auth?: unknown }, _res: Response, next: NextFunction) => {
      req.auth = { userId: req.headers["x-test-user"] ?? owner };
      next();
    },
  );
  await app.init();
}, 30000);
afterAll(async () => {
  await app?.close();
  if (objectKey) await storage.delete(objectKey);
  if (workspace) await prisma.workspace.delete({ where: { id: workspace } });
  for (const id of [owner, viewer, stranger].filter(Boolean))
    await prisma.user.delete({ where: { id } });
}, 30000);

async function allPages(options: Partial<AssetQuery>) {
  const result: LibraryAsset[] = [];
  let cursor: string | undefined;
  do {
    const page = await service.list(
      owner,
      query({ ...options, limit: 3, ...(cursor ? { cursor } : {}) }),
    );
    result.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return result;
}
describe("跨项目资产库真实数据库与存储", () => {
  it("删掉草图的最后一处画布摆放后从资产库移除，撤销后恢复原文件和评级", async () => {
    const canvas = new CanvasService(prisma, new ProjectAccessPolicy(prisma));
    const origin = await prisma.project.create({ data: { wsId: workspace, name: "绘制草图" } });
    const shared = await prisma.project.create({ data: { wsId: workspace, name: "复用草图" } });
    const title = "白板草图.png";
    const key = `integration/asset-library/${randomUUID()}/sketch.png`;
    const file = await prisma.fileAsset.create({ data: {
      ownerId: owner, originalName: title, mimeType: "image/png", sizeBytes: bytes.length,
      sha256: randomUUID(), objectKey: key, status: "READY",
    } });
    const http = request(app.getHttpServer());
    const list = async () => (await http.get("/assets").query({ q: title }).expect(200)).body;
    const asset = { id: `file:${file.id}`, title, rating: 4 };
    const sketch = {
      kind: "asset", type: "sketch", title: "白板草图", x: 0, y: 0,
      payload: { fileAssetId: file.id, canvasStrokeVersion: { color: "black" } },
    };
    const save = (document: CanvasDocumentView, bindings: CanvasSave["bindings"]) => canvas.save(owner, document.projectId, {
      mutationId: randomUUID(), baseRevision: document.revision, bindings,
      snapshot: { store: Object.fromEntries(bindings.map(({ shapeId, nodeId }) => [shapeId, {
        id: shapeId, typeName: "shape", type: "draw", meta: { canvasNodeId: nodeId },
      }])) },
    });
    try {
      await storage.uploadBuffer(key, bytes, "image/png", createHash("sha256").update(bytes).digest("base64"));
      for (const projectId of [origin.id, shared.id]) {
        await prisma.workflowGraph.create({ data: { projectId, nodes: { create: { ...sketch, id: randomUUID() } } } });
      }
      expect(await list()).toMatchObject({ items: [{ id: asset.id, rating: null }], counts: { image: 1 } });
      const originDocument = await canvas.initialize(owner, origin.id);
      const sharedDocument = await canvas.initialize(owner, shared.id);
      const { shapeId, nodeId } = required(originDocument.bindings[0]);
      const original = required(sharedDocument.bindings[0]);
      const fork = await prisma.workflowNode.create({ data: {
        ...sketch, id: randomUUID(), projectId: shared.id, payload: { ...sketch.payload, sourceNodeId: original.nodeId },
      } });
      const copy = { shapeId: "shape:sketch-copy", nodeId };
      const reused = { shapeId: original.shapeId, nodeId: fork.id };
      const withCopy = await save(originDocument, [{ shapeId, nodeId }, copy]);
      const withShared = await save(sharedDocument, [reused]);
      await http.patch(`/assets/file/${file.id}/rating`).send({ rating: 4 }).expect(200);

      const afterFirstRemoval = await save(withCopy, [copy]);
      expect(await list()).toMatchObject({ items: [{ ...asset, projects: expect.arrayContaining([
        expect.objectContaining({ id: origin.id }), expect.objectContaining({ id: shared.id }),
      ]) }] });
      await save(afterFirstRemoval, []);
      expect(await list()).toMatchObject({ items: [{ ...asset, projects: [{ id: shared.id }] }] });

      const afterLastRemoval = await save(withShared, []);
      expect(await list()).toEqual({ items: [], counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 }, nextCursor: null });
      await http.get(`/assets/file/${file.id}/download`).expect(404);

      await save(afterLastRemoval, [reused]);
      expect(await list()).toMatchObject({ items: [{ ...asset, projects: [{ id: shared.id }] }], counts: { image: 1 } });
      const download = await http.get(`/assets/file/${file.id}/download`).expect(200);
      expect(Buffer.from(await (await fetch(download.body.url)).arrayBuffer())).toEqual(bytes);
    } finally {
      await storage.delete(key);
      await prisma.project.deleteMany({ where: { id: { in: [origin.id, shared.id] } } });
      await prisma.fileAsset.delete({ where: { id: file.id } });
    }
  });
  it("独立加入项目的参考图在画布摆放移除后仍可在资产库查到", async () => {
    const reference = await prisma.project.create({ data: { wsId: workspace, name: "独立参考" } });
    const title = "助手独立参考.png";
    const file = await prisma.fileAsset.create({ data: {
      ownerId: owner, originalName: title, mimeType: "image/png", sizeBytes: bytes.length,
      sha256: randomUUID(), objectKey: `integration/record-only/${randomUUID()}`, status: "READY",
    } });
    try {
      const nodeId = randomUUID();
      await prisma.workflowGraph.create({ data: { projectId: reference.id, nodes: { create: {
        id: nodeId, kind: "asset", type: "reference_image", title, x: 0, y: 0,
        payload: { fileAssetId: file.id, canvasPlacement: "manual" },
      } } } });
      await prisma.canvasObjectBinding.create({ data: {
        projectId: reference.id, nodeId, shapeId: "shape:removed-reference", removedAt: at,
      } });
      expect(await service.list(owner, query({ q: title }))).toMatchObject({
        items: [{ id: `file:${file.id}`, projects: [{ id: reference.id }] }], counts: { image: 1 },
      });
    } finally {
      await prisma.project.delete({ where: { id: reference.id } });
      await prisma.fileAsset.delete({ where: { id: file.id } });
    }
  });
  it("对象读取期间删除项目后拒绝签发资产库预览，也不改写导出记录", async () => {
    const isolated = await prisma.project.create({ data: { wsId: workspace, name: "交付中删除的项目" } });
    const job = await prisma.exportJob.create({ data: { projectId: isolated.id, userId: owner, format: "PNG", quality: "STANDARD",
      status: "SUCCEEDED", watermark: false, objectKey, fileName: "样图.png", sizeBytes: bytes.length, expiresAt: new Date(Date.now() + 60000) } });
    const readHead = storage.head.bind(storage);
    const head = vi.spyOn(storage, "head").mockImplementationOnce(async key => {
      const metadata = await readHead(key);
      await prisma.project.update({ where: { id: isolated.id }, data: { deletedAt: new Date() } });
      return metadata;
    });
    const sign = vi.spyOn(storage, "createDownloadUrl");
    try {
      await request(app.getHttpServer()).get(`/assets/export/${job.id}/content`).expect(404);
      expect(head).toHaveBeenCalledOnce();
      expect(sign).not.toHaveBeenCalled();
      expect(await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "SUCCEEDED", objectKey, errorCode: null });
    } finally {
      sign.mockRestore();
      head.mockRestore();
      await prisma.project.delete({ where: { id: isolated.id } });
    }
  });
  it.each(["library-download", "library-content", "generated-download"] as const)(
    "%s 只交付原文件，文件被截短后两个目录都保留失效记录", async entry => {
      const key = `integration/asset-library/${randomUUID()}/lookbook.pdf`;
      const fileName = `松影样册-${randomUUID()}.pdf`;
      const pdf = Buffer.from("%PDF-1.4\ncollection fixture\n%%EOF");
      const put = (body: Buffer) => storage.uploadBuffer(key, body, "application/pdf", createHash("sha256").update(body).digest("base64"));
      const job = await prisma.exportJob.create({ data: { projectId: project, userId: owner, status: "SUCCEEDED", format: "PDF",
        quality: "STANDARD", watermark: false, objectKey: key, fileName, sizeBytes: pdf.length, expiresAt: new Date(Date.now() + 60000) } });
      const projectPath = (id: string) => `/projects/${id}/generated-files/export/${job.id}/download`;
      const preview = entry === "library-content";
      const path = entry === "generated-download" ? projectPath(project) : `/assets/export/${job.id}/${preview ? "content" : "download"}`;
      const http = request(app.getHttpServer());
      try {
        await put(pdf);
        await http.get(projectPath(second)).expect(404);
        await http.get(path).set("x-test-user", stranger).expect(entry === "generated-download" ? 403 : 404);
        const ticket = await http.get(path).expect(preview ? 307 : 200);
        const url = new URL(preview ? ticket.headers.location : ticket.body.url);
        if (!preview) expect(ticket.body.fileName).toBe(fileName);
        expect(url.searchParams.has("response-content-disposition")).toBe(!preview);
        const response = await fetch(url);
        expect(response.ok).toBe(true);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
        await put(pdf.subarray(0, 5));
        const failed = await http.get(path).expect(410);
        expect(failed.body.code).toBe("EXPORT_FILE_UNAVAILABLE");
        expect(await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
          status: "EXPIRED", errorCode: "EXPORT_FILE_UNAVAILABLE", sizeBytes: pdf.length, fileName, objectKey: key,
        });
        expect((await service.list(owner, query({ q: fileName }))).items).toMatchObject([{ status: "expired", contentUrl: null }]);
        expect((await generated.list(owner, project, { kind: "document", q: fileName, limit: 5 })).items).toMatchObject([{ status: "expired", contentUrl: null }]);
      } finally {
        await storage.delete(key);
        await prisma.exportJob.delete({ where: { id: job.id } });
      }
    },
  );
  it("聚合四种资源、去重上传、保留归档项目且过滤内部及删除资源", async () => {
    const page = await service.list(owner, query({ limit: 60 }));
    expect(page.items).toHaveLength(12);
    expect(page.counts).toEqual({
      all: 12,
      image: 9,
      video: 0,
      audio: 1,
      document: 2,
    });
    expect(
      page.items.find((item) => item.domain === "file")?.projects,
    ).toHaveLength(2);
    expect(
      page.items.filter((item) => item.title === "共享参考.png"),
    ).toHaveLength(1);
    expect(page.items.some((item) => item.archived)).toBe(true);
    expect(
      page.items.find((item) => item.resourceId === exportId)?.status,
    ).toBe("expired");
    expect(
      page.items.find((item) => item.resourceId === exportId)?.contentUrl,
    ).toBeNull();
  });
  it("同时间跨资源连续分页与双向时间排序无重复遗漏", async () => {
    for (const sort of ["newest", "oldest"] as const) {
      const rows = await allPages({ sort });
      const whole = await service.list(owner, query({ sort, limit: 60 }));
      expect(rows.map((row) => row.id)).toEqual(
        whole.items.map((row) => row.id),
      );
      expect(new Set(rows.map((row) => row.id)).size).toBe(12);
    }
  });
  it("只有项目所有者能设置和读取自己的评级，其他账号无权限", async () => {
    await request(app.getHttpServer())
      .patch(`/assets/asset/${ids[0]}/rating`)
      .set("x-test-user", viewer)
      .send({ rating: 4 })
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/assets/asset/${ids[0]}/rating`)
      .send({ rating: 5 })
      .expect(200);
    expect(
      (await service.list(owner, query({ rating: "5" }))).items.map(
        (item) => item.resourceId,
      ),
    ).toEqual([ids[0]]);
    expect(
      (
        await prisma.assetRating.findUniqueOrThrow({
          where: {
            userId_domain_resourceId: {
              userId: owner,
              domain: "asset",
              resourceId: required(ids[0]),
            },
          },
        })
      ).rating,
    ).toBe(5);
  });
  it("跨页按评级排序，未评级始终最后，清除后恢复未评级", async () => {
    await service.rate(owner, "asset", required(ids[1]), 2);
    await service.rate(owner, "file", fileId, 5);
    for (const sort of ["rating-asc", "rating-desc"] as const) {
      const rows = await allPages({ sort });
      expect(rows).toHaveLength(12);
      expect(new Set(rows.map((row) => row.id)).size).toBe(12);
      expect(rows.slice(0, 3).map((row) => row.rating)).toEqual(
        sort === "rating-asc" ? [2, 5, 5] : [5, 5, 2],
      );
      expect(rows.slice(3).every((row) => row.rating === null)).toBe(true);
    }
    await service.rate(owner, "asset", required(ids[1]), null);
    expect(
      (
        await service.list(owner, query({ rating: "unrated", limit: 60 }))
      ).items.some((row) => row.resourceId === ids[1]),
    ).toBe(true);
  });
  it("搜索、来源和分类数量由完整数据库结果计算", async () => {
    const generated = await service.list(
      owner,
      query({ source: "generated", kind: "audio", limit: 1 }),
    );
    expect(generated.items).toHaveLength(1);
    expect(generated.counts.all).toBe(8);
    const matching = await service.list(
      owner,
      query({ q: "春夏项目", kind: "image", limit: 60 }),
    );
    expect(matching.items.length).toBeGreaterThan(1);
    expect(
      matching.items.every((row) =>
        row.projects.some((p) => p.name === "春夏项目"),
      ),
    ).toBe(true);
    expect((await service.list(owner, query({ q: "%_" }))).items).toHaveLength(
      0,
    );
  });
  it("空分类页仍返回完整筛选数量，列表和数量只投影一次资产", async () => {
    const queries = vi.spyOn(prisma, "$queryRaw");
    try {
      const page = await service.list(owner, query({ source: "generated", kind: "document", limit: 1 }));
      expect(page.items).toEqual([]);
      expect(page.nextCursor).toBeNull();
      expect(page.counts).toEqual({ all: 8, image: 7, audio: 1, video: 0, document: 0 });
      expect(queries).toHaveBeenCalledTimes(1);
    } finally {
      queries.mockRestore();
    }
  });
  it("校验评级、游标账号和筛选范围，陌生账号无法读写或签名", async () => {
    for (const rating of [0, 6, 1.5, "5"])
      await request(app.getHttpServer())
        .patch(`/assets/asset/${ids[0]}/rating`)
        .send({ rating })
        .expect(400);
    const first = await service.list(owner, query({ limit: 2 }));
    await expect(
      service.list(
        owner,
        query({ cursor: required(first.nextCursor), sort: "oldest" }),
      ),
    ).rejects.toThrow("分页信息");
    await expect(
      service.list(viewer, query({ cursor: required(first.nextCursor) })),
    ).rejects.toThrow("分页信息");
    expect((await service.list(stranger, query())).items).toEqual([]);
    await request(app.getHttpServer())
      .patch(`/assets/asset/${ids[0]}/rating`)
      .set("x-test-user", stranger)
      .send({ rating: 4 })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/assets/file/${fileId}/download`)
      .set("x-test-user", stranger)
      .expect(404);
  });
  it("原文件下载保留真实字节，其他账号不计入可见项目或文件统计", async () => {
    const download = await request(app.getHttpServer())
      .get(`/assets/file/${fileId}/download`)
      .expect(200);
    expect(
      Buffer.from(await (await fetch(download.body.url)).arrayBuffer()),
    ).toEqual(bytes);
    await request(app.getHttpServer())
      .get(`/assets/file/${fileId}/content`)
      .expect(307);
    await request(app.getHttpServer())
      .get(`/assets/export/${exportId}/download`)
      .expect(410);
    expect(await service.list(viewer, query())).toMatchObject({
      items: [],
      counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 },
      nextCursor: null,
    });
    await request(app.getHttpServer())
      .get(`/assets/file/${fileId}/content`)
      .set("x-test-user", viewer)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/assets/asset/${ids[0]}/download`)
      .set("x-test-user", viewer)
      .expect(404);
  });
  it("通过与存储端点不同的 CDN 地址找回私有原图", async () => {
    const id = required(ids[0]);
    vi.stubEnv("ASSET_CDN_ORIGIN", "https://media.example/designs");
    try {
      await prisma.designAsset.update({ where: { id }, data: { url: storage.publicUrl(objectKey) } });
      const response = await request(app.getHttpServer()).get(`/assets/asset/${id}/download`).expect(200);
      expect(Buffer.from(await (await fetch(response.body.url)).arrayBuffer())).toEqual(bytes);
    } finally {
      vi.unstubAllEnvs();
      await prisma.designAsset.update({ where: { id }, data: { url: `s3://${objectKey}` } });
    }
  });
});
