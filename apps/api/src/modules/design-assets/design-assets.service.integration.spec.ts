import {
  DesignAssetOperation,
  FileStatus,
  GenerationTaskStatus,
  prisma,
} from "@fashion/db";
import { HttpStatus } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ContextCompilerService } from "../generation/compiler/context-compiler.service";
import { GenerationService } from "../generation/generation.service";
import { WorkflowsService } from "../workflows/workflows.service";

import { DesignAssetsService } from "./design-assets.service";

const service = new DesignAssetsService(prisma, {
  createDownloadUrl: async (objectKey: string) =>
    `https://signed.test/${objectKey}`,
  head: async () => ({ contentLength: 1024, contentType: "image/png" }),
} as never);

describe("DesignAssetsService lineage integration", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("全尺寸 HEIC 转码期间项目被删除，已读取的预览也不会发给浏览器", async () => {
    const fixture = await createImportFixture();
    const source = await readFile(resolve(__dirname, "../../../../../tests/fixtures/upload/color-panel-mif1.heic"));
    const assetId = crypto.randomUUID();
    const readPrefix = vi.fn(async () => {
      await prisma.project.update({ where: { id: fixture.projectId }, data: { deletedAt: new Date() } });
      return source;
    });
    try {
      await prisma.designAsset.create({ data: { id: assetId, rootAssetId: assetId, projectId: fixture.projectId,
        url: `s3://originals/test/${assetId}/source`, operation: DesignAssetOperation.IMPORTED } });
      const images = new DesignAssetsService(prisma, { head: async () => ({ contentType: "image/heic", contentLength: source.length }), readPrefix } as never);
      await expect(images.displayImage(fixture.userId, assetId)).rejects.toMatchObject({ status: 404 });
      expect(readPrefix).toHaveBeenCalledOnce();
    } finally { await prisma.user.delete({ where: { id: fixture.userId } }); }
  });

  it("原图核验时归档项目会拒绝首次导入，已完成导入可在归档后读取同一回执", async () => {
    const fixture = await createImportFixture();
    const { userId, fileId, projectId } = fixture;
    const head = vi.fn(async () => {
      await prisma.project.update({ where: { id: projectId }, data: { archived: true } });
      return { contentLength: 1024, contentType: "image/png" };
    });
    const importing = new DesignAssetsService(prisma, { head } as never);
    try {
      await expect(importing.importFile(userId, projectId, fileId)).rejects.toMatchObject({ status: 403, response: { code: "PROJECT_ARCHIVED" } });
      expect(await prisma.designAsset.count({ where: { projectId } })).toBe(0);
      expect(await prisma.designStep.count({ where: { projectId } })).toBe(0);
      await prisma.project.update({ where: { id: projectId }, data: { archived: false } });
      const [first, second] = await Promise.all([service.importFile(userId, projectId, fileId), service.importFile(userId, projectId, fileId)]);
      expect(second).toEqual(first);
      expect(await prisma.designStep.count({ where: { projectId } })).toBe(1);
      await prisma.project.update({ where: { id: projectId }, data: { archived: true } });
      head.mockRejectedValue(new Error("storage unavailable"));
      await expect(importing.importFile(userId, projectId, fileId)).resolves.toEqual(first);
      expect(head).toHaveBeenCalledOnce();
    } finally { await prisma.user.delete({ where: { id: userId } }); }
  });

  it("新画布被修改或移除后仍按真实执行版本读取旧候选路径", async () => {
    const fixture = await createImportFixture();
    try {
      const workflows = new WorkflowsService(prisma);
      const goalId = crypto.randomUUID(), toolId = crypto.randomUUID(), outputId = crypto.randomUUID();
      await workflows.patch(fixture.userId, fixture.projectId, {
        mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 0,
        operations: [
          { type: "add_node", node: { id: goalId, kind: "asset", type: "reference_text", title: "原要求", payload: { text: "保留藏蓝色" }, x: 0, y: 0 } },
          { type: "add_node", node: { id: toolId, kind: "tool", type: "generate_design", title: "初稿", payload: { toolKey: "generate_design", toolVersion: "1", params: { prompt: "保留廓形", count: 1 } }, x: 340, y: 0 } },
          { type: "add_edge", edge: { id: crypto.randomUUID(), sourceNodeId: goalId, targetNodeId: toolId, sourcePort: "out", targetPort: "reference" } },
        ],
      });
      const version = await prisma.workflowNodeVersion.findFirstOrThrow({ where: { nodeId: toolId } });
      const goalVersion = await prisma.workflowNodeVersion.findFirstOrThrow({ where: { nodeId: goalId } });
      const task = await prisma.generationTask.create({ data: { userId: fixture.userId, projectId: fixture.projectId, status: "SUCCEEDED", taskType: "t2i", input: {} } });
      const output = await prisma.designAsset.create({ data: { projectId: fixture.projectId, rootAssetId: crypto.randomUUID(), generationTaskId: task.id, operation: "GENERATED", url: "s3://generated/frozen.png" } });
      const conversation = await prisma.agentConversation.create({ data: { projectId: fixture.projectId, createdById: fixture.userId, title: "发起会话" } });
      const execution = await prisma.workflowExecution.create({ data: { projectId: fixture.projectId, userId: fixture.userId, toolNodeId: toolId, nodeVersionId: version.id,
        conversationId: conversation.id, executionKey: crypto.randomUUID(), status: "completed", requestSnapshot: {} } });
      const attempt = await prisma.workflowAttempt.create({ data: { projectId: fixture.projectId, toolNodeId: toolId, nodeVersionId: version.id, executionId: execution.id,
        generationTaskId: task.id, ordinal: 1, executionKey: crypto.randomUUID(), status: "completed", requestSnapshot: {
          params: { prompt: "保留廓形", count: 1 }, inputBindings: version.inputBindings,
          inputSnapshot: [{ id: goalId, nodeVersionId: goalVersion.id, type: "reference_text", title: "原要求", payload: { text: "保留藏蓝色" } }],
          request: { prompt: "保留廓形\n保留藏蓝色", width: 1024, referenceImageUrl: "https://signed.test/private?token=secret" }, toolVersion: "1",
        } } });
      await workflows.applySystemMutation(fixture.projectId, { mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 1, operations: [
        { type: "add_node", node: { id: outputId, kind: "asset", type: "candidate", title: "旧候选", payload: { assetId: output.id, attemptId: attempt.id, generationTaskId: task.id }, x: 680, y: 0, status: "completed" } },
        { type: "add_edge", edge: { id: crypto.randomUUID(), sourceNodeId: toolId, targetNodeId: outputId, sourcePort: "out", targetPort: "source" } },
      ] });
      // Simulate a migrated/current projection that no longer contains the original path.
      await prisma.workflowEdge.deleteMany({ where: { projectId: fixture.projectId } });
      await prisma.workflowNode.update({ where: { id: toolId }, data: { payload: { params: { prompt: "当前银色分支" } } } });
      await prisma.workflowNode.delete({ where: { id: outputId } });
      const path = await service.path(fixture.userId, output.id);
      expect(path.incomplete).toBe(false);
      expect(path.steps).toHaveLength(1);
      expect(path.steps[0]).toMatchObject({ id: execution.id, conversationId: conversation.id, snapshotAvailable: true,
        parameters: { prompt: "保留廓形\n保留藏蓝色", width: 1024 }, sources: [{ elementId: goalId, role: "reference", text: "保留藏蓝色" }],
        outputs: [{ id: output.id, url: `/api/design-assets/${output.id}/content` }] });
      expect(JSON.stringify(path)).not.toContain("当前银色分支");
      expect(JSON.stringify(path)).not.toContain("signed.test");
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("已否决产物仍保留原执行快照和会话关联", async () => {
    const fixture = await createImportFixture();
    try {
      const conversation = await prisma.agentConversation.create({
        data: {
          projectId: fixture.projectId,
          createdById: fixture.userId,
          title: "可回溯的节点重试",
        },
      });
      const task = await prisma.generationTask.create({
        data: {
          userId: fixture.userId,
          projectId: fixture.projectId,
          status: GenerationTaskStatus.SUCCEEDED,
          taskType: "t2i",
          input: { prompt: "初次设计" },
          designStep: {
            create: {
              projectId: fixture.projectId,
              actor: "agent",
              tool: "t2i",
              intent: "初次设计",
              inputSnapshot: {
                version: 1,
                sources: [],
                constraints: {
                  palette: [],
                  notes: ["原始衣领要求"],
                  avoidLabels: [],
                  fabricTerms: [],
                },
                parameters: { prompt: "初次设计" },
              },
            },
          },
        },
      });
      await prisma.agentMessage.create({
        data: {
          conversationId: conversation.id,
          role: "ASSISTANT",
          kind: "execution_result",
          content: "初次设计已完成",
          generationTaskId: task.id,
        },
      });
      const asset = await prisma.designAsset.create({
        data: {
          projectId: fixture.projectId,
          rootAssetId: crypto.randomUUID(),
          generationTaskId: task.id,
          operation: DesignAssetOperation.GENERATED,
          url: "s3://generated/old-attempt.png",
        },
      });
      const path = await service.path(fixture.userId, asset.id);
      expect(path.steps.at(-1)).toMatchObject({
        conversationId: conversation.id,
        parameters: { prompt: "初次设计" },
        constraints: { notes: ["原始衣领要求"] },
        outputs: [
          { id: asset.id, url: `/api/design-assets/${asset.id}/content` },
        ],
      });
      expect(path).not.toHaveProperty("decisions");
      expect(JSON.stringify(path)).not.toContain("重新设计更窄的衣领");
      expect(JSON.stringify(path)).not.toContain("s3://");
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("Agent 编辑任务与步骤一起写入，白板修改和请求重放不覆盖原快照", async () => {
    const fixture = await createImportFixture();
    try {
      const root = await service.importFile(
        fixture.userId,
        fixture.projectId,
        fixture.fileId,
      );
      const note = await prisma.boardElement.create({
        data: {
          projectId: fixture.projectId,
          shapeId: "shape:note",
          shapeType: "fashion-text",
          record: { props: { text: "保留袖口" } },
        },
      });
      const storage = {
        createDownloadUrl: async (key: string) => `https://signed.test/${key}`,
      };
      const model = { analyzeImage: vi.fn(), enhancePrompt: vi.fn() };
      const generation = new GenerationService(
        prisma,
        { enqueue: vi.fn(), cancel: vi.fn() },
        new ContextCompilerService(prisma, model, storage),
        storage as never,
      );
      const request = {
        taskType: "i2i" as const,
        parentAssetId: root.id,
        projectId: fixture.projectId,
        prompt: "revised coat",
        referenceImageUrl: "https://cdn.test/placeholder.png",
        width: 1024,
        height: 1024,
        shapeIds: [note.shapeId],
      };
      const first = await generation.createFromAgent(
        fixture.userId,
        request,
        "agent-replay",
        "调整衣领，保留袖口",
      );
      await prisma.boardElement.update({
        where: { id: note.id },
        data: { record: { props: { text: "新便签内容" } } },
      });
      const replay = await generation.createFromAgent(
        fixture.userId,
        request,
        "agent-replay",
        "调整衣领，保留袖口",
      );
      expect(replay.taskId).toBe(first.taskId);
      expect(model.enhancePrompt).not.toHaveBeenCalled();
      await expect(
        prisma.designStep.count({ where: { generationTaskId: first.taskId } }),
      ).resolves.toBe(1);
      await prisma.generationTask.update({
        where: { id: first.taskId },
        data: { status: GenerationTaskStatus.SUCCEEDED },
      });
      const output = await prisma.designAsset.create({
        data: {
          projectId: fixture.projectId,
          parentAssetId: root.id,
          rootAssetId: root.id,
          generationTaskId: first.taskId,
          operation: DesignAssetOperation.VARIATION,
          url: "https://cdn.test/output.png",
        },
      });
      const path = await service.path(fixture.userId, output.id);
      expect(path.steps.at(-1)).toMatchObject({
        actor: "agent",
        tool: "i2i",
        intent: "调整衣领，保留袖口",
        constraints: { notes: ["素材1（素材1）：保留袖口"] },
        sources: expect.arrayContaining([
          expect.objectContaining({ elementId: note.id, text: "保留袖口" }),
          expect.objectContaining({ assetId: root.id, role: "edit_source" }),
        ]),
      });
      expect(JSON.stringify(path.steps.at(-1))).not.toContain(
        "https://signed.test",
      );
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("分页显示完整血缘，恢复会创建新版本且可再次反向恢复", async () => {
    const fixture = await createFixture();
    try {
      const firstPage = await service.versions(
        fixture.userId,
        fixture.currentId,
        undefined,
        2,
      );
      expect(firstPage.items.map((item) => item.id)).toEqual([
        fixture.currentId,
        fixture.middleId,
      ]);
      expect(firstPage.nextCursor).toBe(fixture.middleId);

      const secondPage = await service.versions(
        fixture.userId,
        fixture.currentId,
        firstPage.nextCursor ?? undefined,
        2,
      );
      expect(secondPage.items.map((item) => item.id)).toEqual([fixture.rootId]);
      expect(secondPage.nextCursor).toBeNull();

      const restoredRoot = await service.restore(
        fixture.userId,
        fixture.rootId,
        fixture.currentId,
      );
      expect(restoredRoot).toMatchObject({
        operation: "restore",
        parentAssetId: fixture.currentId,
        restoredFromAssetId: fixture.rootId,
        url: "https://cdn.test/root.png",
      });

      const restoredCurrent = await service.restore(
        fixture.userId,
        fixture.currentId,
        restoredRoot.id,
      );
      expect(restoredCurrent).toMatchObject({
        operation: "restore",
        parentAssetId: restoredRoot.id,
        restoredFromAssetId: fixture.currentId,
        url: "https://cdn.test/current.png",
      });
      await expect(
        prisma.designAsset.findUniqueOrThrow({
          where: { id: restoredRoot.id },
        }),
      ).resolves.toMatchObject({ archivedAt: null });
      const path = await service.path(fixture.userId, restoredCurrent.id);
      expect(path.steps).toHaveLength(5);
      expect(path.steps.at(-1)).toMatchObject({
        tool: "restore",
        snapshotAvailable: true,
        sources: expect.arrayContaining([
          expect.objectContaining({
            assetId: restoredRoot.id,
            role: "edit_source",
          }),
          expect.objectContaining({
            assetId: fixture.currentId,
            role: "restore_source",
          }),
        ]),
      });
      expect(path.incomplete).toBe(false);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("版本恢复请求重放只创建一个资产，异参复用请求号会冲突", async () => {
    const fixture = await createFixture();
    try {
      const requestId = crypto.randomUUID();
      const [first, replay] = await Promise.all([
        service.restore(fixture.userId, fixture.rootId, fixture.currentId, requestId),
        service.restore(fixture.userId, fixture.rootId, fixture.currentId, requestId),
      ]);
      expect(replay.id).toBe(first.id);
      await expect(service.restore(fixture.userId, fixture.middleId, fixture.currentId, requestId)).rejects.toMatchObject({ status: 409 });
      expect(await prisma.designAsset.count({ where: { id: first.id } })).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("用户不能读取其他用户的资产时间线", async () => {
    const fixture = await createFixture();
    const outsider = await prisma.user.create({
      data: { email: `lineage-outsider-${crypto.randomUUID()}@example.com` },
    });
    try {
      await expect(
        service.versions(outsider.id, fixture.currentId, undefined, 10),
      ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
      await expect(service.designProcess(outsider.id, fixture.currentId))
        .rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("设计过程展开同批出图、同一创作的其他轮次和已归档的派生图", async () => {
    const { projectId, userId } = await createImportFixture();
    const workflows = new WorkflowsService(prisma);
    try {
      const creationId = crypto.randomUUID();
      const referenceId = crypto.randomUUID();
      const unrelatedId = crypto.randomUUID();
      await prisma.canvasCreation.create({ data: { id: creationId, projectId, createdById: userId, title: "外套", draft: {} } });
      await prisma.designAsset.createMany({ data: [
        { id: referenceId, projectId, rootAssetId: referenceId, operation: "IMPORTED", url: "s3://images/reference.png" },
        { id: unrelatedId, projectId, rootAssetId: referenceId, parentAssetId: referenceId, operation: "VARIATION", url: "s3://images/unrelated.png" },
      ] });
      const referenceNodeId = crypto.randomUUID();
      const toolIds = [crypto.randomUUID(), crypto.randomUUID()];
      await workflows.applySystemMutation(projectId, {
        mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 0,
        operations: [
          { type: "add_node", node: { id: referenceNodeId, kind: "asset", type: "candidate", title: "参考外套", payload: { assetId: referenceId }, x: 0, y: 0, status: "completed" } },
          ...toolIds.flatMap((id) => [
            { type: "add_node" as const, node: { id, kind: "tool" as const, type: "generate_design" as const, title: "生成外套", payload: { canvasCreationId: creationId, toolKey: "generate_design", toolVersion: "1", params: { prompt: "通勤外套" } }, x: 300, y: 0 } },
            { type: "add_edge" as const, edge: { id: crypto.randomUUID(), sourceNodeId: referenceNodeId, targetNodeId: id, sourcePort: "out" as const, targetPort: "reference" as const } },
          ]),
        ],
      });
      const reference = await prisma.workflowNodeVersion.findFirstOrThrow({ where: { nodeId: referenceNodeId } });
      const outputs = [];
      for (const [index, toolId] of toolIds.entries()) {
        const version = await prisma.workflowNodeVersion.findFirstOrThrow({ where: { nodeId: toolId } });
        await prisma.canvasCreationRun.create({ data: {
          id: crypto.randomUUID(), projectId, creationId, actorId: userId, mutationId: crypto.randomUUID(),
          requestHash: "fixture", draftRevision: index, draftSnapshot: {}, command: {}, toolNodeId: toolId, state: "completed",
        } });
        const execution = await prisma.workflowExecution.create({ data: {
          projectId, userId, toolNodeId: toolId, nodeVersionId: version.id, executionKey: crypto.randomUUID(), status: "completed", requestSnapshot: {},
        } });
        for (let ordinal = 1; ordinal <= (index === 0 ? 2 : 1); ordinal += 1) {
          const id = crypto.randomUUID();
          const task = await prisma.generationTask.create({ data: { userId, projectId, status: "SUCCEEDED", taskType: "t2i", input: {} } });
          const attempt = await prisma.workflowAttempt.create({ data: {
            projectId, toolNodeId: toolId, ordinal, nodeVersionId: version.id, executionId: execution.id, generationTaskId: task.id,
            executionKey: crypto.randomUUID(), status: "completed", requestSnapshot: {
              inputSnapshot: [{ id: referenceNodeId, nodeVersionId: reference.id, title: "参考外套", type: "candidate", payload: { assetId: referenceId } }],
              request: { prompt: index === 0 ? "第一版通勤外套" : "重新生成短款外套" },
            },
          } });
          await prisma.designAsset.create({ data: { id, projectId, rootAssetId: id, generationTaskId: task.id, operation: "GENERATED", url: "s3://images/generated.png" } });
          await prisma.workflowNodeVersion.create({ data: {
            projectId, nodeId: crypto.randomUUID(), version: 1, graphRevision: version.graphRevision + 1,
            kind: "asset", type: "candidate", title: "生成结果", origin: "system",
            payload: { assetId: id, attemptId: attempt.id, generationTaskId: task.id },
            inputBindings: [{ sourceNodeId: toolId, sourceNodeVersionId: version.id, sourcePort: "out", targetPort: "source" }],
          } });
          outputs.push(id);
        }
      }
      const [current, sibling, rerun] = outputs;
      if (!current || !sibling || !rerun) throw new Error("出图记录不完整");
      const edited = await prisma.designAsset.create({ data: {
        projectId, rootAssetId: sibling, parentAssetId: sibling, operation: "INPAINT", url: "s3://images/cuff.png", archivedAt: new Date(),
      } });

      const process = await service.designProcess(userId, current);
      expect(process.incomplete).toBe(false);
      expect(process.versions.map((image) => image.id).sort()).toEqual([current, sibling, rerun, edited.id].sort());
      expect(process.steps).toEqual(expect.arrayContaining([
        expect.objectContaining({ creationId, intent: "第一版通勤外套", sources: [expect.objectContaining({ assetId: referenceId })],
          outputs: expect.arrayContaining([expect.objectContaining({ id: current }), expect.objectContaining({ id: sibling })]) }),
        expect.objectContaining({ creationId, intent: "重新生成短款外套", outputs: [expect.objectContaining({ id: rerun })] }),
        expect.objectContaining({ tool: "inpaint", outputs: [expect.objectContaining({ id: edited.id, parentAssetId: sibling })] }),
      ]));
      expect(JSON.stringify(process)).not.toContain(unrelatedId);
    } finally {
      await prisma.user.delete({ where: { id: userId } });
    }
  });

  it("设计过程跨过单批读取数量，保留全部可读版本", async () => {
    const { projectId, userId } = await createImportFixture();
    try {
      const rootId = crypto.randomUUID();
      await prisma.designAsset.create({ data: {
        id: rootId, projectId, rootAssetId: rootId, operation: "GENERATED", url: "s3://images/root.png",
      } });
      const branchIds = Array.from({ length: 105 }, () => crypto.randomUUID());
      await prisma.designAsset.createMany({ data: branchIds.map((id) => ({
        id, projectId, rootAssetId: rootId, parentAssetId: rootId, operation: "VARIATION", url: "s3://images/version.png",
      })) });
      const process = await service.designProcess(userId, rootId);
      expect(process.incomplete).toBe(false);
      expect(process.versions.map((version) => version.id).sort()).toEqual([rootId, ...branchIds].sort());
      expect(process.steps.flatMap((step) => step.outputs.map((output) => output.id)).sort()).toEqual([rootId, ...branchIds].sort());
    } finally {
      await prisma.user.delete({ where: { id: userId } });
    }
  });

  it("将已就绪的上传文件幂等导入为系列可用的根资产", async () => {
    const fixture = await createImportFixture();
    try {
      const first = await service.importFile(
        fixture.userId,
        fixture.projectId,
        fixture.fileId,
      );
      const second = await service.importFile(
        fixture.userId,
        fixture.projectId,
        fixture.fileId,
      );

      expect(second.id).toBe(first.id);
      expect(first).toMatchObject({
        height: 1536,
        operation: "imported",
        parentAssetId: null,
        projectId: fixture.projectId,
        thumbnailUrl: `/api/design-assets/${first.id}/thumbnail`,
        url: `/api/design-assets/${first.id}/content`,
        width: 1024,
      });
      await expect(
        prisma.designAsset.findUniqueOrThrow({ where: { id: first.id } }),
      ).resolves.toMatchObject({
        rootAssetId: first.id,
        sourceFileId: fixture.fileId,
      });
      await expect(
        prisma.designAsset.count({
          where: {
            projectId: fixture.projectId,
            sourceFileId: fixture.fileId,
          },
        }),
      ).resolves.toBe(1);
      const path = await service.path(fixture.userId, first.id);
      expect(path.steps[0]).toMatchObject({
        tool: "imported",
        snapshotAvailable: true,
        sources: [
          expect.objectContaining({
            fileAssetId: fixture.fileId,
            title: "系列核心.png",
          }),
        ],
      });
      await expect(
        prisma.designStep.count({ where: { outputAssetId: first.id } }),
      ).resolves.toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("旧资产作为新图候选引用后仍能读取原始导入路径", async () => {
    const fixture = await createImportFixture();
    try {
      const imported = await service.importFile(fixture.userId, fixture.projectId, fixture.fileId);
      const workflows = new WorkflowsService(prisma);
      await workflows.patch(fixture.userId, fixture.projectId, {
        mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 0,
        operations: [{ type: "add_node", node: {
          id: crypto.randomUUID(), kind: "asset", type: "candidate", title: "旧候选引用",
          payload: { assetId: imported.id }, x: 100, y: 100,
        } }],
      });
      const path = await service.path(fixture.userId, imported.id);
      expect(path.steps.some((step) => step.tool === "imported")).toBe(true);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

  it("从旧资产继续设计时不会把缺失的根路径标成完整", async () => {
    const fixture = await createImportFixture();
    try {
      const imported = await service.importFile(fixture.userId, fixture.projectId, fixture.fileId);
      const restored = await service.restore(fixture.userId, imported.id, imported.id);
      const workflows = new WorkflowsService(prisma);
      const sourceNodeId = crypto.randomUUID();
      const toolNodeId = crypto.randomUUID();
      const outputNodeId = crypto.randomUUID();
      await workflows.applySystemMutation(fixture.projectId, {
        mode: "semantic", mutationId: crypto.randomUUID(), baseRevision: 0,
        operations: [
          { type: "add_node", node: { id: sourceNodeId, kind: "asset", type: "candidate", title: "历史导入资产", payload: { assetId: imported.id }, x: 100, y: 100 } },
          { type: "add_node", node: { id: toolNodeId, kind: "tool", type: "restore_version", title: "从旧资产继续", payload: { toolKey: "restore_version", toolVersion: "1", params: {} }, x: 440, y: 100, status: "completed" } },
          { type: "add_node", node: { id: outputNodeId, kind: "asset", type: "candidate", title: "恢复结果", payload: { assetId: restored.id }, x: 780, y: 100, status: "completed" } },
          { type: "add_edge", edge: { id: crypto.randomUUID(), sourceNodeId, targetNodeId: toolNodeId, sourcePort: "out", targetPort: "source" } },
          { type: "add_edge", edge: { id: crypto.randomUUID(), sourceNodeId: toolNodeId, targetNodeId: outputNodeId, sourcePort: "out", targetPort: "source" } },
        ],
      });
      const path = await service.path(fixture.userId, restored.id);
      expect(path.steps.some((step) => step.tool === "imported") || path.incomplete).toBe(true);
    } finally {
      await prisma.user.delete({ where: { id: fixture.userId } });
    }
  });

});

async function createImportFixture(): Promise<{
  readonly fileId: string;
  readonly projectId: string;
  readonly userId: string;
}> {
  const user = await prisma.user.create({
    data: {
      email: `asset-import-${crypto.randomUUID()}@example.com`,
      ownedWorkspaces: {
        create: {
          name: "Asset import workspace",
          projects: { create: { name: "Asset import project" } },
        },
      },
    },
    include: {
      ownedWorkspaces: { include: { projects: true } },
    },
  });
  const projectId = user.ownedWorkspaces[0]?.projects[0]?.id;
  if (!projectId) throw new Error("测试项目创建失败");
  const file = await prisma.fileAsset.create({
    data: {
      height: 1536,
      mimeType: "image/png",
      objectKey: `originals/${user.id}/${crypto.randomUUID()}/source`,
      originalName: "系列核心.png",
      ownerId: user.id,
      sha256: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"),
      sizeBytes: 1024,
      status: FileStatus.READY,
      thumbnail1024Key: `thumbnails/${user.id}/hero-1024.webp`,
      thumbnail256Key: `thumbnails/${user.id}/hero-256.webp`,
      width: 1024,
    },
  });
  return { fileId: file.id, projectId, userId: user.id };
}

async function createFixture(): Promise<{
  readonly currentId: string;
  readonly middleId: string;
  readonly rootId: string;
  readonly userId: string;
}> {
  const user = await prisma.user.create({
    data: {
      email: `lineage-${crypto.randomUUID()}@example.com`,
      ownedWorkspaces: {
        create: {
          name: "Lineage workspace",
          projects: { create: { name: "Lineage project" } },
        },
      },
    },
    include: {
      ownedWorkspaces: { include: { projects: true } },
    },
  });
  const projectId = user.ownedWorkspaces[0]?.projects[0]?.id;
  if (!projectId) throw new Error("测试项目创建失败");
  const rootId = crypto.randomUUID();
  const middleId = crypto.randomUUID();
  const currentId = crypto.randomUUID();
  await prisma.designAsset.createMany({
    data: [
      {
        createdAt: new Date("2026-07-27T01:00:00.000Z"),
        id: rootId,
        operation: DesignAssetOperation.GENERATED,
        projectId,
        rootAssetId: rootId,
        url: "https://cdn.test/root.png",
      },
      {
        createdAt: new Date("2026-07-27T02:00:00.000Z"),
        id: middleId,
        operation: DesignAssetOperation.VARIATION,
        parentAssetId: rootId,
        projectId,
        rootAssetId: rootId,
        url: "https://cdn.test/middle.png",
      },
      {
        createdAt: new Date("2026-07-27T03:00:00.000Z"),
        id: currentId,
        operation: DesignAssetOperation.INPAINT,
        parentAssetId: middleId,
        projectId,
        rootAssetId: rootId,
        url: "https://cdn.test/current.png",
      },
    ],
  });
  return { currentId, middleId, rootId, userId: user.id };
}
