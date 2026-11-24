import { withVerificationProject } from "./manual/workflow-verification";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "../apps/worker/node_modules/sharp";
import { CanvasCommandService } from "../apps/api/src/modules/workflow-runtime/canvas-command.service";
import { WorkflowAssistantService } from "../apps/api/src/modules/workflow-runtime/workflow-assistant.service";
import { prisma } from "../packages/db/dist/src/client.js";

async function main() {
  const imagePath = process.argv[2] ?? resolve("output/workflow-verification/real-candidate.png");
  const { data, info } = await sharp(await readFile(imagePath))
    .rotate()
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  const thumbnail = await sharp(data).webp().toBuffer();

  await withVerificationProject("助手图片引用与会话回读验收", async ({ app, storage, userId, projectId }) => {
    const assistant = app.get(WorkflowAssistantService);
    const commands = app.get(CanvasCommandService);
    const objectKey = `verification/workflow-assistant/${projectId}/reference.png`;
    const thumbnailKey = `verification/workflow-assistant/${projectId}/thumbnail.webp`;
    const file = await prisma.fileAsset.create({
      data: {
        ownerId: userId,
        originalName: "服装参考.png",
        mimeType: "image/png",
        sizeBytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        objectKey,
        thumbnail1024Key: thumbnailKey,
        width: info.width,
        height: info.height,
        status: "READY",
        completedAt: new Date(),
      },
    });
    await storage.put(objectKey, data, "image/png");
    await storage.put(thumbnailKey, thumbnail, "image/webp");
    const reference = await commands.execute(userId, projectId, {
      type: "import_reference_image",
      mutationId: randomUUID(),
      fileId: file.id,
      placement: "reference",
    });
    const conversation = await prisma.agentConversation.create({
      data: { createdById: userId, projectId, title: "引用服装图片" },
    });
    const message = {
      clientRequestId: randomUUID(),
      content: "请用一句话描述参考图中服装的廓形，只写你从图中直接看到的细节。",
      referencedNodeIds: [reference.nodeId],
    };
    const turn = await assistant.send(userId, conversation.id, message);
    assert.equal(turn.assistantMessage.status, "completed", turn.assistantMessage.error?.message);
    assert.equal(turn.assistantMessage.kind, "reply", "描述图片应产生普通对话回复");
    assert(turn.assistantMessage.content.trim(), "助手回复为空");

    const history = await assistant.messages(userId, conversation.id, { limit: 20 });
    const savedUser = history.items.find(item => item.id === turn.userMessage.id);
    const savedReply = history.items.find(item => item.id === turn.assistantMessage.id);
    assert(savedUser && savedReply, "历史消息缺少原始输入或回复");
    assert.equal(savedUser.content, message.content);
    assert.deepEqual(savedUser.context.referencedNodeIds, message.referencedNodeIds);
    assert.equal(savedReply.content, turn.assistantMessage.content);
    const replay = await assistant.send(userId, conversation.id, message);
    assert.equal(replay.assistantMessage.id, turn.assistantMessage.id);
    assert.equal(await prisma.generationTask.count({ where: { projectId } }), 0);

    const context = await assistant.getContext(userId, conversation.id);
    const objective = "继续设计藏蓝通勤外套，保留已确认的版型。";
    await assistant.correctContext(userId, conversation.id, {
      baseRevision: context.revision,
      mutationId: randomUUID(),
      currentObjective: objective,
    });
    const next = await prisma.agentConversation.create({
      data: { createdById: userId, projectId, title: "跨会话回读" },
    });
    assert.equal((await assistant.getContext(userId, next.id)).currentObjective, objective);

    const outputDir = resolve("output/workflow-assistant-verification");
    await mkdir(outputDir, { recursive: true });
    await writeFile(resolve(outputDir, "real-assistant.json"), JSON.stringify({
      reply: savedReply.content,
      referenceCount: message.referencedNodeIds.length,
      inheritedObjective: objective,
      generatedImages: 0,
    }, null, 2), "utf8");
    console.log("通过助手图片引用、会话回读、重复提交与项目目标继承验收。");
  });
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "助手验收失败");
  process.exitCode = 1;
});
