import { prisma } from "@fashion/db";
import { canvasCommandSchema, createCanvasCreationSchema } from "@fashion/shared";
import { describe, expect, it, vi } from "vitest";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { WorkflowsService } from "../workflows/workflows.service";
import { CanvasService } from "./canvas.service";
import { ProjectsService } from "../projects/projects.service";
import { CanvasCommandService } from "../workflow-runtime/canvas-command.service";
import { CanvasCreationsService } from "../workflow-runtime/canvas-creations.service";
import type { WorkflowRuntimeService } from "../workflow-runtime/workflow-runtime.service";

const workflows = new WorkflowsService(prisma);
const access = new ProjectAccessPolicy(prisma);
const canvas = new CanvasService(prisma, access);
const projects = new ProjectsService(prisma, access);
const commands = new CanvasCommandService(
  canvas,
  workflows,
  {} as WorkflowRuntimeService,
);
async function fixture() {
  const user = await prisma.user.create({
    data: {
      email: `canvas-${crypto.randomUUID()}@example.com`,
      ownedWorkspaces: {
        create: {
          name: "Canvas",
          projects: { create: { name: "Canvas integration" } },
        },
      },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  const project = user.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("fixture project missing");
  return { user, project };
}
describe("independent canvas persistence", () => {
  it("作品重命名同步已有摆放，保留图片、同批结果和执行历史", async () => {
    const { user, project } = await fixture();
    const assetId = crypto.randomUUID();
    const nodeId = crypto.randomUUID();
    const siblingId = crypto.randomUUID();
    const title = "雾蓝风衣 · 正面";
    try {
      await prisma.designAsset.create({ data: { id: assetId, rootAssetId: assetId, projectId: project.id, operation: "GENERATED", url: "s3://test/coat.png" } });
      await prisma.workflowGraph.create({ data: { projectId: project.id, nodes: { create: [
        { id: nodeId, kind: "asset", type: "candidate", title: "生成图 A", status: "completed", payload: { assetId }, x: 24, y: 56 },
        { id: siblingId, kind: "asset", type: "candidate", title: "生成图 B", status: "completed", payload: { assetId }, x: 360, y: 56 },
      ] } } });
      const snapshot = { inputNodeIds: [nodeId], inputs: [{ title: "生成图 A", assetId }] };
      const execution = await prisma.workflowExecution.create({ data: { projectId: project.id, userId: user.id, toolNodeId: "past-tool",
        executionKey: crypto.randomUUID(), status: "completed", requestSnapshot: snapshot } });
      await canvas.initialize(user.id, project.id);
      const placed = await commands.execute(user.id, project.id, { type: "place_canvas_material", nodeId, placement: "canvas", mutationId: crypto.randomUUID() });
      expect(placed.canvas.bindings.filter(binding => binding.nodeId === nodeId)).toHaveLength(2);
      const command = { type: "rename_image" as const, mutationId: crypto.randomUUID(), assetId, nodeId, expectedTitle: "生成图 A", title };
      for (const invalid of [{ title: "  " }, { title: "名".repeat(201) }, { payload: { assetId: siblingId } }]) {
        expect(canvasCommandSchema.safeParse({ ...command, ...invalid }).success).toBe(false);
      }
      expect(canvasCommandSchema.parse({ ...command, title: `  ${title}  ` })).toMatchObject({ title });
      const saved = await commands.execute(user.id, project.id, command);
      const replay = await commands.execute(user.id, project.id, command);
      expect(replay.graph.revision).toBe(saved.graph.revision);
      expect(saved.graph.revision).toBe(placed.graph.revision + 1);
      expect(saved.nodeId).toBe(nodeId);
      expect(saved.graph.nodes).toHaveLength(2);
      expect(saved.graph.nodes.find(node => node.id === nodeId)).toMatchObject({ title, status: "completed", x: 24, y: 56, payload: { assetId, artworkNameEdited: true } });
      expect(saved.graph.nodes.find(node => node.id === siblingId)?.title).toBe("生成图 B");
      expect(saved.canvas).toEqual(placed.canvas);
      expect((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: execution.id } })).requestSnapshot).toEqual(snapshot);
      await expect(commands.execute(user.id, project.id, { ...command, mutationId: crypto.randomUUID(), title: "过期的名称" })).rejects.toMatchObject({ status: 409 });
      await expect(commands.execute(user.id, project.id, { ...command, mutationId: crypto.randomUUID(), assetId: siblingId })).rejects.toMatchObject({ status: 400 });
      await prisma.project.update({ where: { id: project.id }, data: { archived: true } });
      await expect(commands.execute(user.id, project.id, { ...command, mutationId: crypto.randomUUID(), title: "只读" })).rejects.toMatchObject({ status: 403 });
      expect((await workflows.get(user.id, project.id)).nodes.find(node => node.id === nodeId)?.title).toBe(title);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("白板已上传的参考图可用同一命令改名，无需创建图片版本", async () => {
    const { user, project } = await fixture();
    const nodeId = crypto.randomUUID();
    const originalName = "外套原始参考.png";
    try {
      const file = await prisma.fileAsset.create({ data: {
        ownerId: user.id,
        originalName,
        mimeType: "image/png",
        sizeBytes: 100,
        sha256: "0".repeat(64),
        objectKey: `canvas-test/${nodeId}.png`,
        status: "READY",
      } });
      const payload = { fileAssetId: file.id, width: 600, height: 800 };
      await prisma.workflowGraph.create({ data: { projectId: project.id, nodes: { create: {
        id: nodeId, kind: "asset", type: "reference_image", status: "ready",
        title: originalName, payload, x: 60, y: 80,
      } } } });
      const before = await canvas.initialize(user.id, project.id);
      const update = {
        type: "rename_image" as const, nodeId, mutationId: crypto.randomUUID(),
        expectedTitle: originalName, title: "外套版型参考",
      };
      expect(canvasCommandSchema.safeParse(update).success).toBe(false);
      expect(canvasCommandSchema.safeParse({ ...update, assetId: file.id, fileId: file.id }).success).toBe(false);
      await expect(commands.execute(user.id, project.id, { ...update, fileId: "different-file" })).rejects.toMatchObject({ status: 400 });
      const renamed = await commands.execute(user.id, project.id, { ...update, fileId: file.id });
      expect(renamed.graph.nodes.find(node => node.id === nodeId)).toMatchObject({
        title: update.title, payload: { ...payload, artworkNameEdited: true }, x: 60, y: 80,
      });
      expect(renamed.canvas.bindings).toEqual(before.bindings);
      expect(await prisma.designAsset.count({ where: { projectId: project.id } })).toBe(0);
      expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).originalName).toBe(originalName);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("keeps bindings and references for existing text material", async () => {
    const { user, project } = await fixture();
    const legacyId = crypto.randomUUID();
    const toolId = crypto.randomUUID();
    try {
      await prisma.workflowGraph.create({ data: {
        projectId: project.id,
        nodes: { create: {
          id: legacyId, kind: "asset", type: "reference_text", title: "旧设计简报",
          payload: { text: "保留短款夹克的贴袋与领型" }, x: 10, y: 20,
        } },
      } });
      const loaded = await canvas.initialize(user.id, project.id);
      expect(loaded.bindings).toContainEqual({ shapeId: `shape:canvas-${legacyId}`, nodeId: legacyId, removed: false });
      const graph = await workflows.get(user.id, project.id);
      expect(graph.nodes.find(node => node.id === legacyId)).toMatchObject({
        type: "reference_text", payload: { text: "保留短款夹克的贴袋与领型" },
      });

      const connected = await workflows.patch(user.id, project.id, {
        mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: graph.revision,
        operations: [
          { type: "add_node", node: {
            id: toolId, kind: "tool", type: "generate_text", title: "写设计说明",
            payload: { toolKey: "generate_text", toolVersion: "1", params: { prompt: "整理设计说明" } }, x: 360, y: 20,
          } },
          { type: "add_edge", edge: {
            id: crypto.randomUUID(), sourceNodeId: legacyId, targetNodeId: toolId,
            sourcePort: "out", targetPort: "reference",
          } },
        ],
      });
      expect(connected.edges).toContainEqual(expect.objectContaining({ sourceNodeId: legacyId, targetPort: "reference" }));
      expect(await prisma.workflowNodeVersion.findFirst({ where: { nodeId: legacyId } }))
        .toMatchObject({ type: "reference_text", payload: { text: "保留短款夹克的贴袋与领型" } });

      const oldRequest = {
        type: "create_material" as const, mutationId: crypto.randomUUID(), materialType: "reference_text" as const,
        title: "旧客户端新建的文字", payload: { text: "墨绿色外套" },
      };
      const added = await commands.execute(user.id, project.id, oldRequest);
      expect((await commands.execute(user.id, project.id, oldRequest)).nodeId).toBe(added.nodeId);
      expect(await prisma.workflowNode.findUnique({ where: { id: added.nodeId } }))
        .toMatchObject({ type: "reference_text", payload: { text: "墨绿色外套" } });
      const copy = await projects.duplicate(user.id, project.id, crypto.randomUUID());
      expect(await prisma.workflowNode.findFirst({ where: { projectId: copy.id, title: "旧设计简报" } }))
        .toMatchObject({ type: "reference_text", payload: { text: "保留短款夹克的贴袋与领型" } });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("imports a material batch atomically and replays all bindings once", async () => {
    const { user, project } = await fixture();
    try {
      const before = await canvas.initialize(user.id, project.id);
      const batch = { type: "import_materials" as const, mutationId: crypto.randomUUID(), materials: [
        { materialType: "reference_text" as const, title: "来源资料", payload: { text: "海风" }, shapeId: "shape:batch-text" },
        { materialType: "swatch" as const, title: "配套色卡", payload: { colors: [{ hex: "invalid", name: "海蓝" }] }, shapeId: "shape:batch-palette" },
      ] };
      await expect(commands.execute(user.id, project.id, batch)).rejects.toMatchObject({ status: 400 });
      expect(await prisma.workflowNode.count({ where: { projectId: project.id } })).toBe(0);
      expect(await prisma.canvasObjectBinding.count({ where: { projectId: project.id } })).toBe(0);
      expect((await canvas.read(user.id, project.id)).revision).toBe(before.revision);
      batch.materials[1] = { materialType: "swatch", title: "配套色卡", payload: { colors: [{ hex: "#112233", name: "海蓝" }] }, shapeId: "shape:batch-palette" };
      const [first, second] = await Promise.all([commands.execute(user.id, project.id, batch), commands.execute(user.id, project.id, batch)]);
      expect(first.nodeId).toBe(second.nodeId);
      expect(second.graph.nodes).toHaveLength(2);
      expect(second.canvas.bindings).toHaveLength(2);
      expect(second.canvas.revision).toBe(before.revision + 1);
      expect(await prisma.canvasMutation.count({ where: { projectId: project.id } })).toBe(1);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("forks consumed material while preserving other placements and the execution snapshot", async () => {
    const { user, project } = await fixture();
    try {
      await canvas.initialize(user.id, project.id);
      const created = await commands.execute(user.id, project.id, {
        type: "create_material",
        mutationId: crypto.randomUUID(),
        materialType: "reference_text",
        title: "已用素材",
        payload: { text: "原需求" },
        shapeId: "shape:original",
      });
      await prisma.canvasObjectBinding.create({
        data: {
          projectId: project.id,
          shapeId: "shape:copy",
          nodeId: created.nodeId,
        },
      });
      const frozen = {
        inputNodeIds: [created.nodeId],
        inputSnapshot: [{ id: created.nodeId, payload: { text: "原需求" } }],
      };
      await prisma.workflowExecution.create({
        data: {
          projectId: project.id,
          toolNodeId: "historic-tool",
          userId: user.id,
          executionKey: crypto.randomUUID(),
          status: "completed",
          requestSnapshot: frozen,
        },
      });
      const command = {
        type: "update_material" as const,
        mutationId: crypto.randomUUID(),
        nodeId: created.nodeId,
        shapeId: "shape:copy",
        payload: { text: "新需求" },
      };
      const result = await commands.execute(user.id, project.id, command);
      expect(result.nodeId).not.toBe(created.nodeId);
      expect(
        result.canvas.bindings.find(
          (binding) => binding.shapeId === "shape:original",
        )?.nodeId,
      ).toBe(created.nodeId);
      expect(
        result.canvas.bindings.find(
          (binding) => binding.shapeId === "shape:copy",
        )?.nodeId,
      ).toBe(result.nodeId);
      expect(
        result.graph.nodes.find((node) => node.id === created.nodeId)?.payload,
      ).toEqual({ text: "原需求" });
      expect(
        (await commands.execute(user.id, project.id, command)).nodeId,
      ).toBe(result.nodeId);
      expect(
        (
          await prisma.workflowExecution.findFirstOrThrow({
            where: { projectId: project.id },
          })
        ).requestSnapshot,
      ).toEqual(frozen);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("单一默认摆放分叉后可重开、移除和撤销，且不补写旧素材", async () => {
    const { user, project } = await fixture();
    try {
      await canvas.initialize(user.id, project.id);
      const original = await commands.execute(user.id, project.id, {
        type: "create_material", mutationId: crypto.randomUUID(), materialType: "reference_text",
        title: "原需求", payload: { text: "原需求" },
      });
      const shapeId = `shape:canvas-${original.nodeId}`;
      expect(original.canvas.bindings).toEqual([{ shapeId, nodeId: original.nodeId, removed: false }]);
      const execution = await prisma.workflowExecution.create({ data: {
        projectId: project.id, userId: user.id, toolNodeId: "historical", executionKey: crypto.randomUUID(),
        status: "completed", requestSnapshot: { inputNodeIds: [original.nodeId] },
      } });
      const command = { type: "update_material" as const, mutationId: crypto.randomUUID(),
        nodeId: original.nodeId, shapeId, payload: { text: "新需求" } };
      const forked = await commands.execute(user.id, project.id, command);
      expect(forked.nodeId).not.toBe(original.nodeId);
      expect(forked.canvas.bindings).toEqual([{ shapeId, nodeId: forked.nodeId, removed: false }]);
      expect((await commands.execute(user.id, project.id, command)).canvas.revision).toBe(forked.canvas.revision);
      const removed = await canvas.save(user.id, project.id, { mutationId: crypto.randomUUID(),
        baseRevision: forked.canvas.revision, snapshot: { store: {} }, bindings: [] });
      expect((await canvas.read(user.id, project.id)).bindings).toEqual([{ shapeId, nodeId: forked.nodeId, removed: true }]);
      const restored = await canvas.save(user.id, project.id, { mutationId: crypto.randomUUID(), baseRevision: removed.revision,
        snapshot: { store: { [shapeId]: { id: shapeId, typeName: "shape", type: "fashion-text", props: { text: "新需求" } } } },
        bindings: [{ shapeId, nodeId: forked.nodeId }] });
      expect(restored.bindings).toEqual(forked.canvas.bindings);
      expect((await prisma.workflowNode.findUniqueOrThrow({ where: { id: original.nodeId } })).payload).toEqual({ text: "原需求" });
      expect((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: execution.id } })).requestSnapshot).toEqual({ inputNodeIds: [original.nodeId] });
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("创作节点保存期间归档项目时，业务修改及请求回执一起回滚", async () => {
    const { user, project } = await fixture();
    const creations = new CanvasCreationsService(canvas, commands, workflows, access);
    try {
      const creation = await creations.create(user.id, project.id, createCanvasCreationSchema.parse({
        id: crypto.randomUUID(), mutationId: crypto.randomUUID(), title: "原创作名称",
      }));
      const update = { mutationId: crypto.randomUUID(), expectedRevision: creation.revision, title: "新的创作名称" };
      await expect(creations.update(user.id, project.id, creation.id, update, async () => {
        await prisma.project.update({ where: { id: project.id }, data: { archived: true } });
      })).rejects.toMatchObject({ status: 403 });
      expect(await prisma.canvasCreation.findUniqueOrThrow({ where: { id: creation.id } })).toMatchObject({
        revision: creation.revision, title: creation.title,
      });
      expect(await prisma.canvasMutation.count({ where: { projectId: project.id, mutationId: update.mutationId } })).toBe(0);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("round-trips a copied placement reserved before the browser saves its shape", async () => {
    const { user, project } = await fixture();
    try {
      await canvas.initialize(user.id, project.id);
      await commands.execute(user.id, project.id, {
        type: "create_material",
        mutationId: crypto.randomUUID(),
        materialType: "reference_text",
        title: "等待渲染的面料说明",
        payload: { text: "使用哑光棉斜纹" },
      });
      const copy = await projects.duplicate(user.id, project.id, crypto.randomUUID());
      const document = await canvas.read(user.id, copy.id);
      const bindings = document.bindings.map(({ shapeId, nodeId }) => ({ shapeId, nodeId }));
      const binding = bindings[0];
      if (!binding) throw new Error("复制缺少待渲染的白板对象");
      const input = {
        mutationId: crypto.randomUUID(),
        baseRevision: document.revision,
        snapshot: document.snapshot,
        bindings,
      };
      const saved = await canvas.save(user.id, copy.id, input);
      expect(saved.bindings).toEqual(document.bindings);
      expect((await canvas.save(user.id, copy.id, input)).revision).toBe(document.revision + 1);
      await expect(canvas.save(user.id, copy.id, {
        ...input,
        mutationId: crypto.randomUUID(),
        baseRevision: saved.revision,
        bindings: [...bindings, { ...binding, shapeId: "shape:not-reserved" }],
      })).rejects.toMatchObject({ status: 400 });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("creates a whiteboard and restricts archived projects to their owner", async () => {
    const { user } = await fixture();
    const viewer = await prisma.user.create({
      data: { email: `canvas-viewer-${crypto.randomUUID()}@example.com` },
    });
    try {
      const key = crypto.randomUUID();
      const project = await projects.create(user.id, { name: "新版白板" }, key);
      const document = await prisma.canvasDocument.findUniqueOrThrow({ where: { projectId: project.id } });
      expect(document).toMatchObject({ revision: 0, initializedFrom: "empty", snapshot: {} });
      expect((await projects.create(user.id, { name: "新版白板" }, key)).id).toBe(project.id);
      const copy = await projects.duplicate(user.id, project.id, crypto.randomUUID());
      expect(await prisma.canvasDocument.findUniqueOrThrow({ where: { projectId: copy.id } }))
        .toMatchObject({ revision: 0, initializedFrom: "project_copy", snapshot: {} });

      await expect(canvas.initialize(viewer.id, project.id)).rejects.toMatchObject({ status: 403 });
      const material = await commands.execute(user.id, project.id, {
        type: "create_material",
        mutationId: crypto.randomUUID(),
        materialType: "reference_text",
        title: "设计说明",
        payload: { text: "保留立领" },
      });
      const initialized = await canvas.initialize(user.id, project.id);
      expect(initialized.canEdit).toBe(true);
      expect(initialized.bindings).toEqual([expect.objectContaining({ nodeId: material.nodeId })]);
      await expect(
        commands.execute(viewer.id, project.id, {
          type: "create_material",
          mutationId: crypto.randomUUID(),
          materialType: "reference_text",
          title: "不能写入",
          payload: {},
        }),
      ).rejects.toMatchObject({ status: 403 });

      await prisma.project.update({ where: { id: project.id }, data: { archived: true } });
      expect(await canvas.initialize(user.id, project.id)).toEqual({ ...initialized, canEdit: false });
      expect(await canvas.read(user.id, project.id)).toEqual({ ...initialized, canEdit: false });
      await expect(canvas.read(viewer.id, project.id)).rejects.toMatchObject({ status: 403 });
      await expect(
        canvas.save(user.id, project.id, {
          mutationId: crypto.randomUUID(),
          baseRevision: initialized.revision,
          snapshot: {},
          bindings: [],
        }),
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.user.delete({ where: { id: viewer.id } });
    }
  });

  it("有画布内容的旧项目在实际编辑后回到首页首位，读取和重放不会更新编辑时间", async () => {
    const { user, project } = await fixture();
    try {
      const material = await commands.execute(user.id, project.id, { type: "create_material", mutationId: crypto.randomUUID(), materialType: "reference_text", title: "设计说明", payload: { text: "短款外套" } });
      const initialized = await canvas.initialize(user.id, project.id);
      const shapeId = `shape:canvas-${material.nodeId}`;
      const bindings = [{ shapeId, nodeId: material.nodeId }];
      const snapshot = (x: number) => ({ document: { store: { [shapeId]: { id: shapeId, typeName: "shape", type: "fashion-text", x, y: 0 } } } });
      const first = await canvas.save(user.id, project.id, { mutationId: crypto.randomUUID(), baseRevision: initialized.revision, bindings, snapshot: snapshot(0) });
      const list = () => projects.list(user.id, { archived: "active", limit: 6, search: "", page: 1 });
      for (let i = 0; i < 6; i++) await projects.create(user.id, { name: `新项目${i}` }, crypto.randomUUID());
      expect((await list()).items.map(item => item.id)).not.toContain(project.id);
      const packet = { mutationId: crypto.randomUUID(), baseRevision: first.revision, bindings, snapshot: snapshot(450) };
      await canvas.save(user.id, project.id, packet);
      const edited = (await list()).items[0];
      if (!edited) throw new Error("缺少最近编辑的项目");
      expect(edited).toMatchObject({ id: project.id, assetCount: 0, canvasObjectCount: 1 });
      const replay = await canvas.save(user.id, project.id, packet);
      await canvas.read(user.id, project.id);
      await canvas.save(user.id, project.id, { ...packet, baseRevision: replay.revision, mutationId: crypto.randomUUID(), snapshot: { ...packet.snapshot, session: { zoom: 2 } } });
      expect((await list()).items[0]?.lastEditedAt).toEqual(edited.lastEditedAt);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("归档读取只投影未绑定素材，恢复项目后才补建绑定", async () => {
    const { user, project } = await fixture();
    try {
      const initial = await canvas.initialize(user.id, project.id);
      const nodeId = crypto.randomUUID();
      await workflows.patch(user.id, project.id, { mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 0,
        operations: [{ type: "add_node", node: { id: nodeId, kind: "asset", type: "reference_text", title: "待摆放", payload: { text: "草稿" }, x: 0, y: 0 } }],
      });
      await prisma.project.update({ where: { id: project.id }, data: { archived: true } });
      for (const view of [await canvas.read(user.id, project.id), await canvas.initialize(user.id, project.id)]) {
        expect(view).toMatchObject({ canEdit: false, revision: initial.revision, bindings: [{ shapeId: `shape:canvas-${nodeId}`, nodeId, removed: false }] });
      }
      expect(await prisma.canvasObjectBinding.count({ where: { projectId: project.id } })).toBe(0);
      expect((await prisma.canvasDocument.findUniqueOrThrow({ where: { projectId: project.id } })).revision).toBe(initial.revision);
      await prisma.project.update({ where: { id: project.id }, data: { archived: false } });
      expect((await canvas.initialize(user.id, project.id)).revision).toBe(initial.revision + 1);
      expect(await prisma.canvasObjectBinding.count({ where: { projectId: project.id } })).toBe(1);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("initializes concurrently and binds workflow materials without changing their history", async () => {
    const { user, project } = await fixture();
    try {
      await workflows.patch(user.id, project.id, {
        mode: "semantic",
        mutationId: crypto.randomUUID(),
        baseRevision: 0,
        operations: [
          {
            type: "add_node",
            node: {
              id: "brief",
              kind: "asset",
              type: "reference_text",
              title: "需求",
              payload: { text: "外套" },
              x: 10,
              y: 20,
            },
          },
        ],
      });
      const original = await workflows.get(user.id, project.id);
      const results = await Promise.all([
        canvas.initialize(user.id, project.id),
        canvas.initialize(user.id, project.id),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0]?.bindings).toHaveLength(1);
      expect(results[0]?.initializedFrom).toBe("empty");
      expect(results[0]?.snapshot).toEqual({});
      expect(await workflows.get(user.id, project.id)).toEqual(original);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("keeps layout independent, deduplicates writes and does not resurrect removed placements", async () => {
    const { user, project } = await fixture();
    try {
      await canvas.initialize(user.id, project.id);
      const command = {
        type: "create_material" as const,
        mutationId: crypto.randomUUID(),
        materialType: "reference_text" as const,
        title: "素材",
        payload: { text: "海风" },
        shapeId: "shape:material",
      };
      const created = await commands.execute(user.id, project.id, command);
      const replay = await commands.execute(user.id, project.id, command);
      expect(replay.nodeId).toBe(created.nodeId);
      const before = await workflows.get(user.id, project.id);
      const save = {
        mutationId: crypto.randomUUID(),
        baseRevision: replay.canvas.revision,
        snapshot: {
          document: {
            store: {
              "shape:material": {
                id: "shape:material",
                typeName: "shape",
                type: "fashion-text",
                x: 400,
                y: 900,
              },
            },
          },
        },
        bindings: [{ shapeId: "shape:material", nodeId: created.nodeId }],
      };
      const saved = await canvas.save(user.id, project.id, save);
      expect((await canvas.save(user.id, project.id, save)).revision).toBe(
        saved.revision,
      );
      expect(await workflows.get(user.id, project.id)).toEqual(before);
      const removed = await canvas.save(user.id, project.id, {
        mutationId: crypto.randomUUID(),
        baseRevision: saved.revision,
        snapshot: { document: { store: {} } },
        bindings: [],
      });
      expect(removed.bindings[0]?.removed).toBe(true);
      expect((await canvas.read(user.id, project.id)).bindings).toEqual(
        removed.bindings,
      );
      await expect(
        canvas.save(user.id, project.id, {
          ...save,
          mutationId: crypto.randomUUID(),
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        canvas.save("another-user", project.id, save),
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("saves new, reassigned and restored bindings without rewriting unchanged rows", async () => {
    const { user, project } = await fixture();
    try {
      const firstId = crypto.randomUUID();
      const secondId = crypto.randomUUID();
      await prisma.workflowGraph.create({ data: { projectId: project.id, nodes: { create: [firstId, secondId].map(id => ({
        id, kind: "asset", type: "reference_text", title: "资料", x: 0, y: 0, payload: { canvasPlacement: "manual" },
      })) } } });
      const save = (baseRevision: number, pairs: [string, string][]) => canvas.save(user.id, project.id, {
        mutationId: crypto.randomUUID(), baseRevision,
        snapshot: { store: Object.fromEntries(pairs.map(([id]) => [id, { id, typeName: "shape", type: "fashion-text" }])) },
        bindings: pairs.map(([shapeId, nodeId]) => ({ shapeId, nodeId })),
      });
      const rowVersion = () => prisma.$queryRaw<{ version: string }[]>`
        SELECT xmin::text AS version FROM canvas_object_bindings
        WHERE project_id = ${project.id} AND shape_id = 'shape:unchanged'`;
      const initial = await canvas.initialize(user.id, project.id);
      const first = await save(initial.revision, [["shape:unchanged", firstId], ["shape:changed", firstId], ["shape:restored", firstId]]);
      const version = await rowVersion();
      const second = await save(first.revision, [["shape:unchanged", firstId], ["shape:changed", secondId], ["shape:new", firstId]]);
      expect(second.bindings).toEqual(expect.arrayContaining([
        { shapeId: "shape:changed", nodeId: secondId, removed: false },
        { shapeId: "shape:restored", nodeId: firstId, removed: true },
        { shapeId: "shape:new", nodeId: firstId, removed: false },
      ]));
      const third = await save(second.revision, [["shape:unchanged", firstId], ["shape:restored", secondId]]);
      expect(third.bindings).toContainEqual({ shapeId: "shape:restored", nodeId: secondId, removed: false });
      expect(version).toHaveLength(1);
      expect(await rowVersion()).toEqual(version);
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("rejects a layout save when the project was archived while waiting for the canvas lock", async () => {
    const { user, project } = await fixture();
    const client = new CanvasService(prisma, access);
    try {
      const initial = await client.initialize(user.id, project.id);
      const lock = client.lock.bind(client);
      vi.spyOn(client, "lock").mockImplementationOnce(async (tx, id) => {
        await prisma.project.update({ where: { id }, data: { archived: true } });
        await lock(tx, id);
      });
      await expect(client.save(user.id, project.id, {
        baseRevision: initial.revision, mutationId: crypto.randomUUID(), snapshot: {}, bindings: [],
      })).rejects.toMatchObject({ status: 403 });
      expect(await prisma.canvasDocument.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ revision: initial.revision });
    } finally { await prisma.user.delete({ where: { id: user.id } }); }
  });

  it("drops retired objects with their stale bindings", async () => {
    const { user, project } = await fixture();
    try {
      const snapshot = {
        document: {
          store: {
            "shape:old": {
              typeName: "shape",
              id: "shape:old",
              type: "fashion-note",
              props: { text: "历史灵感" },
            },
            "shape:frame": {
              typeName: "shape",
              id: "shape:frame",
              type: "frame",
              props: { name: "整理" },
            },
            "shape:palette": {
              typeName: "shape",
              id: "shape:palette",
              type: "fashion-swatch",
              props: {
                color: "#112233",
                colors: [
                  { color: "#112233", label: "藏蓝" },
                  { color: "#DDCCBB", label: "燕麦" },
                ],
              },
            },
          },
        },
      };
      const initialized = await canvas.initialize(user.id, project.id);
      expect(initialized).toMatchObject({ initializedFrom: "empty", bindings: [], snapshot: {} });
      expect((await workflows.get(user.id, project.id)).nodes).toEqual([]);
      const saved = await canvas.save(user.id, project.id, {
        mutationId: crypto.randomUUID(),
        baseRevision: initialized.revision,
        snapshot,
        bindings: [{ shapeId: "shape:old", nodeId: "foreign" }],
      });
      expect(saved.bindings).toEqual([]);
      expect(JSON.stringify(saved.snapshot)).not.toContain("shape:old");
      expect((await workflows.get(user.id, project.id)).nodes).toEqual([]);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
