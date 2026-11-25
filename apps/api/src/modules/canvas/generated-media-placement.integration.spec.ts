import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { prisma } from "@fashion/db";
import { canvasCommandSchema, canvasMediaUrl, type CanvasCommand } from "@fashion/shared";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import type { Request, Response, NextFunction } from "express";
import request from "supertest";
import { CanvasService } from "./canvas.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { WorkflowsService } from "../workflows/workflows.service";
import { S3FileStorage } from "../files/storage.service";
import { CanvasCommandService } from "../workflow-runtime/canvas-command.service";
import { CanvasCommandsController } from "../workflow-runtime/canvas-commands.controller";
import { CanvasCreationsService } from "../workflow-runtime/canvas-creations.service";
import { RateLimitGuard } from "../../security/rate-limit.guard";
import { ProjectGeneratedFilesService } from "../project-generated-files/project-generated-files.service";
import { generatedAudioBytes, generatedVideoBytes } from "../../../../../tests/e2e/generated-media-fixture";
import { RunwayController } from "../runway/runway.controller";
import { RunwayService } from "../runway/runway.service";
import { RunwayStorage } from "../runway/runway-storage.service";
import { ProjectsService } from "../projects/projects.service";

const storage = new S3FileStorage(), access = new ProjectAccessPolicy(prisma), workflows = new WorkflowsService(prisma, access);
const canvas = new CanvasService(prisma, access), commands = new CanvasCommandService(canvas, workflows, {} as never, storage);
const cleanups = new Set<() => Promise<void>>();
let app: INestApplication;
beforeAll(async () => {
  const mediaStorage = new RunwayStorage();
  const module = await Test.createTestingModule({ controllers: [CanvasCommandsController, RunwayController], providers: [
    { provide: CanvasCommandService, useValue: commands },
    { provide: CanvasCreationsService, useValue: new CanvasCreationsService(canvas, commands, workflows, access) },
    { provide: RunwayService, useValue: new RunwayService(prisma, access, mediaStorage) },
    { provide: RunwayStorage, useValue: mediaStorage },
  ] }).overrideGuard(RateLimitGuard).useValue({ canActivate: () => true }).compile();
  app = module.createNestApplication();
  app.use((req: Request & { auth?: unknown }, _res: Response, next: NextFunction) => { req.auth = { userId: req.headers["x-test-user"] }; next(); });
  await app.init();
});
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); await app?.close(); });
async function fixture(kind: "video" | "audio" = "video") {
  const user = await prisma.user.create({ data: { email: `place-media-${randomUUID()}@example.test`, ownedWorkspaces: { create: { name: "媒体白板隔离", projects: { create: { name: "媒体项目" } } } } }, include: { ownedWorkspaces: { include: { projects: true } } } });
  const workspace = user.ownedWorkspaces[0], project = workspace?.projects[0]; if (!workspace || !project) throw new Error("缺少项目");
  let storedKey: string | null = null;
  const cleanup = async () => { if (storedKey) await storage.delete(storedKey); await prisma.workspace.delete({ where: { id: workspace.id } }); await prisma.user.delete({ where: { id: user.id } }); cleanups.delete(cleanup); };
  cleanups.add(cleanup);
  const show = await prisma.runwayShow.create({ data: { ownerId: user.id, projectId: project.id, title: "秋冬作品", requestKey: randomUUID(), draft: {} } });
  const run = await prisma.runwayRun.create({ data: { userId: user.id, projectId: project.id, showId: show.id, requestKey: randomUUID(), inputSnapshot: {}, modelSnapshot: { mode: "live" }, status: "SUCCEEDED" } });
  const key = `integration/generated-media/${randomUUID()}.${kind === "video" ? "mp4" : "wav"}`, mimeType = kind === "video" ? "video/mp4" : "audio/wav";
  storedKey = key;
  const bytes = kind === "video" ? generatedVideoBytes : generatedAudioBytes();
  await storage.uploadBuffer(key, bytes, mimeType, createHash("sha256").update(bytes).digest("base64"));
  const media = await prisma.runwayMedia.create({ data: { runId: run.id, projectId: project.id, kind: kind === "video" ? "FINAL_VIDEO" : "MUSIC", objectKey: key, mimeType, sha256: createHash("sha256").update(bytes).digest("hex"), originalName: kind === "video" ? "秋冬成片.mp4" : "系列配乐.wav", sizeBytes: bytes.length, durationMs: 2000, width: kind === "video" ? 240 : null, height: kind === "video" ? 160 : null, source: {} } });
  await canvas.initialize(user.id, project.id);
  const command: Extract<CanvasCommand, { type: "place_generated_media" }> = { type: "place_generated_media", mutationId: randomUUID(), mediaId: media.id, position: { x: 125, y: 280 } };
  return { user: user.id, workspace: workspace.id, project: project.id, media, show, key, bytes, command,
    send: (input: object = command, account = user.id) => request(app.getHttpServer()).post(`/projects/${project.id}/canvas/commands`).set("x-test-user", account).send(input),
    cleanup };
}

it.each(["video", "audio"] as const)("%s放回沿用原媒体文件，保存位置、来源和稳定地址，重复请求幂等", async kind => {
  const f = await fixture(kind);
  try {
    const [first, replay] = await Promise.all([f.send().expect(201), f.send().expect(201)]);
    expect(first.body.nodeId).toBe(replay.body.nodeId);
    const node = first.body.graph.nodes.find((item: { id: string }) => item.id === first.body.nodeId);
    expect(node).toMatchObject({ type: "media", kind: "asset", payload: { mediaId: f.media.id, mediaKind: kind, runId: f.media.runId, showId: f.show.id, mediaUrl: canvasMediaUrl(f.project, f.media.id) } });
    expect(first.body.canvas.snapshot.placementHints[`shape:generated-media-${f.command.mutationId}`]).toEqual(f.command.position);
    expect(await prisma.runwayMedia.count({ where: { projectId: f.project } })).toBe(1);
    expect(await prisma.workflowNode.count({ where: { projectId: f.project } })).toBe(1);
    expect(await prisma.canvasMutation.count({ where: { projectId: f.project } })).toBe(1);
    expect(await prisma.generationTask.count({ where: { projectId: f.project } })).toBe(0);
    const listed = await new ProjectGeneratedFilesService(prisma, access, storage).list(f.user, f.project, { kind, q: "", limit: 30 });
    expect(listed.items[0]).toMatchObject({ resourceId: f.media.id, nodeId: first.body.nodeId });
    const downloaded = await new ProjectGeneratedFilesService(prisma, access, storage).download(f.user, f.project, "runway", f.media.id);
    expect(Buffer.from(await (await fetch(downloaded.url)).arrayBuffer())).toEqual(f.bytes);
    await f.send({ ...f.command, position: { x: 0, y: 0 } }).expect(409);
  } finally { await f.cleanup(); }
}, 30000);

it("媒体原文件丢失或类型不一致不留下半份摆放，原编号可续办", async () => {
  const f = await fixture();
  try {
    await storage.delete(f.key); await f.send().expect(503);
    expect(await prisma.canvasMutation.count({ where: { projectId: f.project } })).toBe(0);
    await storage.uploadBuffer(f.key, f.bytes, "application/octet-stream", createHash("sha256").update(f.bytes).digest("base64"));
    await f.send().expect(503);
    await storage.uploadBuffer(f.key, f.bytes.subarray(0, 24), f.media.mimeType, createHash("sha256").update(f.bytes.subarray(0, 24)).digest("base64"));
    await f.send().expect(503);
    await storage.uploadBuffer(f.key, f.bytes, f.media.mimeType, createHash("sha256").update(f.bytes).digest("base64"));
    await f.send().expect(201);
    expect(await prisma.canvasObjectBinding.count({ where: { projectId: f.project } })).toBe(1);
  } finally { await f.cleanup(); }
}, 30000);

it("项目外、只读、归档项目及输入媒体禁止放置，拒绝任意播放URL", async () => {
  const f = await fixture(), other = await fixture();
  const viewer = await prisma.user.create({ data: { email: `media-viewer-${randomUUID()}@example.test` } });
  try {
    await f.send(f.command, viewer.id).expect(403);
    await f.send({ ...f.command, mediaId: other.media.id }).expect(400);
    await prisma.runwayMedia.update({ where: { id: f.media.id }, data: { source: { input: true } } });
    await f.send().expect(400);
    await prisma.project.update({ where: { id: f.project }, data: { archived: true } });
    await f.send().expect(403);
    expect(canvasCommandSchema.safeParse({ ...f.command, mediaUrl: "https://outside.test/forged.mp4" }).success).toBe(false);
    expect(await prisma.canvasMutation.count({ where: { projectId: f.project } })).toBe(0);
  } finally { await f.cleanup(); await other.cleanup(); await prisma.user.delete({ where: { id: viewer.id } }); }
}, 30000);

it("归档来源可回看，删除摆放后重新放入复用同一素材节点且原媒体不变", async () => {
  const f = await fixture();
  try {
    await prisma.runwayShow.update({ where: { id: f.show.id }, data: { archived: true } });
    const first = await f.send().expect(201);
    const binding = first.body.canvas.bindings[0];
    await prisma.canvasObjectBinding.update({ where: { projectId_shapeId: { projectId: f.project, shapeId: binding.shapeId } }, data: { removedAt: new Date() } });
    const next = await f.send({ ...f.command, mutationId: randomUUID(), position: { x: 900, y: 600 } }).expect(201);
    expect(next.body.nodeId).toBe(first.body.nodeId);
    expect(await prisma.workflowNode.count({ where: { projectId: f.project } })).toBe(1);
    expect(await prisma.runwayMedia.count({ where: { projectId: f.project } })).toBe(1);
    expect(next.body.canvas.bindings).toHaveLength(2);
  } finally { await f.cleanup(); }
}, 30000);

it("一般语义修改也不能伪造媒体来源、身份或格式", async () => {
  const f = await fixture();
  try {
    const first = await f.send().expect(201);
    const node = first.body.graph.nodes.find((item: { id: string }) => item.id === first.body.nodeId);
    await expect(workflows.applySystemMutation(f.project, { mode: "semantic", mutationId: randomUUID(), baseRevision: first.body.graph.revision, operations: [{ type: "update_node", nodeId: node.id, payload: { ...node.payload, mediaUrl: "https://outside.test/file.mp4" } }] }, undefined, undefined, undefined, f.user)).rejects.toThrow("不一致");
  } finally { await f.cleanup(); }
}, 30000);

it("同一媒体认证入口支持真实字节范围与原文件下载，项目外身份不能读取", async () => {
  const f = await fixture();
  try {
    await f.send().expect(201);
    const path = `/projects/${f.project}/runway/media/${f.media.id}/content`;
    const binary = (response: request.Response, done: (error: Error | null, body?: Buffer) => void) => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.on("end", () => done(null, Buffer.concat(chunks)));
      response.on("error", error => done(error));
    };
    const range = await request(app.getHttpServer()).get(path).set("x-test-user", f.user).set("Range", "bytes=20-89").buffer(true).parse(binary).expect(206);
    expect(range.body).toEqual(f.bytes.subarray(20, 90));
    expect(range.headers["content-range"]).toBe(`bytes 20-89/${f.bytes.length}`);
    expect(range.headers["cache-control"]).toBe("private, no-store");
    const original = await request(app.getHttpServer()).get(`${path}?download=1`).set("x-test-user", f.user).buffer(true).parse(binary).expect(200);
    expect(original.body).toEqual(f.bytes); expect(original.headers["content-disposition"]).toContain("attachment");
    await request(app.getHttpServer()).get(path).set("x-test-user", randomUUID()).expect(403);
    await request(app.getHttpServer()).get(path).set("x-test-user", f.user).set("Range", "bytes=999999-9999999").expect(416);
  } finally { await f.cleanup(); }
}, 30000);

it.each(["video", "audio"] as const)("复制白板后 %s 沿用私有原件，可在来源项目删除后播放、下载和再放置", async kind => {
  const f = await fixture(kind);
  const projects = new ProjectsService(prisma, access);
  const files = new ProjectGeneratedFilesService(prisma, access, storage);
  const binary = (response: request.Response, done: (error: Error | null, body?: Buffer) => void) => {
    const chunks: Buffer[] = [];
    response.on("data", chunk => chunks.push(Buffer.from(chunk)));
    response.on("end", () => done(null, Buffer.concat(chunks)));
    response.on("error", error => done(error));
  };
  try {
    await f.send().expect(201);
    const copy = await projects.duplicate(f.user, f.project, randomUUID());
    const unrelated = await prisma.project.create({ data: { name: "另一个项目", wsId: f.workspace } });
    await projects.remove(f.user, f.project);
    const path = `/projects/${copy.id}/runway/media/${f.media.id}/content`;
    const range = await request(app.getHttpServer()).get(path).set("x-test-user", f.user)
      .set("Range", "bytes=20-89").buffer(true).parse(binary).expect(206);
    expect(range.body).toEqual(f.bytes.subarray(20, 90));
    expect(range.headers["content-range"]).toBe(`bytes 20-89/${f.bytes.length}`);
    expect(range.headers["cache-control"]).toBe("private, no-store");
    const download = await files.download(f.user, copy.id, "runway", f.media.id);
    expect(download.fileName).toBe(f.media.originalName);
    expect(Buffer.from(await (await fetch(download.url)).arrayBuffer())).toEqual(f.bytes);
    await request(app.getHttpServer()).get(path).set("x-test-user", randomUUID()).expect(403);
    await request(app.getHttpServer()).get(`/projects/${f.project}/runway/media/${f.media.id}/content`).set("x-test-user", f.user).expect(404);
    await request(app.getHttpServer()).get(`/projects/${unrelated.id}/runway/media/${f.media.id}/content`).set("x-test-user", f.user).expect(404);
    await expect(files.download(f.user, unrelated.id, "runway", f.media.id)).rejects.toMatchObject({ status: 404 });
    expect(await prisma.runwayRun.count({ where: { projectId: copy.id } })).toBe(0);

    const listed = await files.list(f.user, copy.id, { kind, q: "", limit: 30 });
    const [item] = listed.items;
    expect(item).toMatchObject({ resourceId: f.media.id, title: f.media.originalName, sourceHref: null });
    const replace = await request(app.getHttpServer()).post(`/projects/${copy.id}/canvas/commands`).set("x-test-user", f.user).send({
      ...f.command, mutationId: randomUUID(), position: { x: 400, y: 400 },
    }).expect(201);
    expect(replace.body.nodeId).toBe(item?.nodeId);
    const node = replace.body.graph.nodes.find((entry: { id: string }) => entry.id === replace.body.nodeId);
    expect(node.payload).toMatchObject({ copied: true, mediaId: f.media.id, mediaUrl: canvasMediaUrl(copy.id, f.media.id) });
    await expect(workflows.applySystemMutation(copy.id, {
      mode: "semantic", mutationId: randomUUID(), baseRevision: replace.body.graph.revision,
      operations: [{ type: "update_node", nodeId: node.id, payload: { ...node.payload, mediaUrl: canvasMediaUrl(unrelated.id, f.media.id) } }],
    }, undefined, undefined, undefined, f.user)).rejects.toThrow("不一致");
  } finally { await f.cleanup(); }
}, 30000);

it("旧副本回填只采用真实复制基线、有效绑定和同工作区一致的媒体身份", async () => {
  const f = await fixture();
  const projects = new ProjectsService(prisma, access);
  let movedWorkspace: string | undefined;
  try {
    const placed = await f.send().expect(201);
    const original = placed.body.graph.nodes.find((entry: { id: string }) => entry.id === placed.body.nodeId);
    const copies = [];
    for (let index = 0; index < 4; index++) {
      const copy = await projects.duplicate(f.user, f.project, randomUUID());
      const node = await prisma.workflowNode.findFirstOrThrow({ where: { projectId: copy.id, type: "media" } });
      const payload = { ...original.payload, mediaUrl: canvasMediaUrl(copy.id, f.media.id), ...(index === 2 ? { width: 42 } : {}) };
      await prisma.workflowNode.update({ where: { id: node.id }, data: { payload } });
      await prisma.workflowNodeVersion.updateMany({ where: { projectId: copy.id, nodeId: node.id, baseline: true }, data: { payload } });
      await prisma.projectMediaSnapshot.deleteMany({ where: { projectId: copy.id } });
      copies.push({ id: copy.id, nodeId: node.id, payload });
    }
    const [verified, unbound, wrongSize, foreign] = copies;
    if (!verified || !unbound || !wrongSize || !foreign) throw new Error("缺少恢复场景");
    await prisma.canvasObjectBinding.updateMany({ where: { projectId: unbound.id }, data: { removedAt: new Date() } });
    const workspace = await prisma.workspace.create({ data: { name: "其他工作区", ownerId: f.user } });
    movedWorkspace = workspace.id;
    await prisma.project.update({ where: { id: foreign.id }, data: { wsId: workspace.id } });
    await projects.remove(f.user, f.project);

    const migration = await readFile(resolve(__dirname, "../../../../../packages/db/prisma/migrations/20261125012200_recover_copied_project_media/migration.sql"), "utf8");
    const scoped = migration.replace("/* project scope */", "AND target.id IN ($1, $2, $3, $4)");
    if (scoped === migration) throw new Error("只能对本测试的四个副本运行回填");
    const ids = copies.map(copy => copy.id);
    expect(await prisma.$executeRawUnsafe(scoped, ...ids)).toBe(1);
    expect(await prisma.$executeRawUnsafe(scoped, ...ids)).toBe(0);
    const found = await prisma.projectMediaSnapshot.findMany({ where: { projectId: { in: ids } } });
    expect(found.map(row => row.projectId)).toEqual([verified.id]);
    expect(found[0]).toMatchObject({ id: f.media.id, objectKey: f.key });

    // Only the current response hides the obsolete origin. No history was rewritten.
    const view = await workflows.get(f.user, verified.id);
    const shown = view.nodes.find(node => node.id === verified.nodeId);
    expect(shown?.payload).toMatchObject({ copied: true, mediaId: f.media.id });
    expect(shown?.payload).not.toHaveProperty("runId");
    expect((await prisma.workflowNode.findUniqueOrThrow({ where: { id: verified.nodeId } })).payload).toEqual(verified.payload);
    expect((await prisma.workflowNodeVersion.findFirstOrThrow({ where: { projectId: verified.id, nodeId: verified.nodeId, baseline: true } })).payload)
      .toEqual(verified.payload);
    await request(app.getHttpServer()).get(canvasMediaUrl(verified.id, f.media.id).replace(/^\/api/, "")).set("x-test-user", f.user)
      .set("Range", "bytes=20-89").expect(206);
    await request(app.getHttpServer()).get(canvasMediaUrl(foreign.id, f.media.id).replace(/^\/api/, "")).set("x-test-user", f.user).expect(404);
  } finally {
    if (movedWorkspace) await prisma.workspace.delete({ where: { id: movedWorkspace } });
    await f.cleanup();
  }
}, 30000);
