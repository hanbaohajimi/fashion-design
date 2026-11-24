import { withVerificationProject } from "./manual/workflow-verification";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { DesignAssetsService } from "../apps/api/src/modules/design-assets/design-assets.service";
import { CanvasCreationsService } from "../apps/api/src/modules/workflow-runtime/canvas-creations.service";
import { WorkflowRuntimeService } from "../apps/api/src/modules/workflow-runtime/workflow-runtime.service";
import { prisma } from "../packages/db/dist/src/client.js";
import {
  createCanvasCreationSchema,
  type CanvasCreation,
  type CanvasCreationDraft,
} from "../packages/shared/dist/index.js";

async function main() {
  await withVerificationProject("图片生成、修改与版本恢复验收", async ({ app, storage, userId, projectId }) => {
    const creations = app.get(CanvasCreationsService);
    const runtime = app.get(WorkflowRuntimeService);
    const assets = app.get(DesignAssetsService);

    async function runImage(title: string, draft: Partial<CanvasCreationDraft>) {
      const creation = await creations.create(userId, projectId, createCanvasCreationSchema.parse({
        id: randomUUID(),
        mutationId: randomUUID(),
        module: "image",
        title,
        draft,
      }));
      const request = { mutationId: randomUUID(), expectedRevision: creation.revision };
      await creations.run(userId, projectId, creation.id, request);
      const deadline = Date.now() + 12 * 60_000;
      while (Date.now() < deadline) {
        await runtime.sync(userId, projectId);
        const current: CanvasCreation = await creations.read(userId, projectId, creation.id);
        const run = current.runs[0];
        if (run?.status === "completed" && current.currentResult?.assetId) {
          const replay = await creations.run(userId, projectId, creation.id, request);
          assert.equal(replay.runs.length, 1, "重复提交产生了额外执行记录");
          assert.equal(replay.runs[0]?.id, run.id, "重复提交没有确认原执行");
          return { creation: current, run, assetId: current.currentResult.assetId };
        }
        if (run && ["partial_failed", "failed", "canceled"].includes(run.status))
          throw new Error(`${title}失败：${run.error ?? run.status}`);
        await wait(1_000);
      }
      throw new Error(`${title}超时`);
    }

    const initial = await runImage("生成通勤外套", {
      prompt: "生成一张浅米色通勤外套的正面服装设计图，立领，简洁背景。",
    });
    const referenceId = randomUUID();
    const edited = await runImage("基于原图修改配色", {
      prompt: "保留这件外套的版型和立领，仅将外套面料改为藏蓝色。",
      inputs: [{ id: referenceId, creationId: initial.creation.id }],
      basedOnInputId: referenceId,
    });
    assert.equal(edited.run.inputSnapshot[0]?.assetId, initial.assetId, "修改没有冻结原图版本");
    const restoreRequestId = randomUUID();
    const restored = await assets.restore(userId, initial.assetId, edited.assetId, restoreRequestId);
    assert.equal(restored.restoredFromAssetId, initial.assetId);
    assert.equal(restored.parentAssetId, edited.assetId);
    assert.equal((await assets.restore(userId, initial.assetId, edited.assetId, restoreRequestId)).id, restored.id);
    const history = await assets.versions(userId, restored.id, undefined, 20);
    assert.deepEqual(new Set(history.items.map(item => item.id)), new Set([initial.assetId, edited.assetId, restored.id]));
    assert.equal(history.items.find(item => item.id === edited.assetId)?.parentAssetId, initial.assetId);
    assert.equal(await prisma.generationTask.count({ where: { projectId } }), 2);

    const artifactDir = resolve("output/workflow-verification");
    await mkdir(artifactDir, { recursive: true });
    for (const [id, name] of [[initial.assetId, "real-candidate.png"], [edited.assetId, "real-edit.png"]] as const) {
      const asset = await prisma.designAsset.findUniqueOrThrow({ where: { id } });
      assert(asset.url.startsWith("s3://"), "生成结果未保存到私有存储");
      const bytes = await storage.get(asset.url.slice(5));
      assert(bytes.length > 0, "生成图为空");
      await writeFile(resolve(artifactDir, name), bytes);
    }
    await writeFile(resolve(artifactDir, "real-workflow.json"), JSON.stringify({
      runs: [initial.run.id, edited.run.id],
      versions: history.items.map(({ id, operation, parentAssetId, restoredFromAssetId }) => ({
        id, operation, parentAssetId, restoredFromAssetId,
      })),
    }, null, 2), "utf8");
    console.log("通过图片生成、基于原图修改、重复提交与版本恢复验收。");
  });
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "真实工作流验收失败");
  process.exitCode = 1;
});
