import { expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Queue } from "../../apps/worker/node_modules/bullmq";
import { GENERATION_QUEUE_NAME } from "../../packages/shared/src";

export async function verifyGenerationProjectDeletion(page: Page, info: TestInfo) {
  const redis = process.env.REDIS_URL;
  if (process.env.TRIAL_E2E !== "1" || redis !== "redis://127.0.0.1:26379" ||
    !/^fashion-trial(?:-[a-z0-9-]+)?$/u.test(process.env.TRIAL_COMPOSE_PROJECT ?? "") ||
    new URL(process.env.DATABASE_URL ?? "").pathname !== "/fashion_trial") {
    throw new Error("删除项目与暂停生成队列的验证仅用于隔离试用环境");
  }
  const { prisma } = await import("../../packages/db/dist/src/client.js");
  const json = async (path: string, method = "GET", data?: unknown) => {
    const response = await page.request.fetch(`/api${path}`, { method, data,
      headers: { Origin: "http://localhost:4300", "Idempotency-Key": randomUUID() } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  const create = async (label: "deleted" | "archived" | "legacy") => {
    const project = await json("/projects", "POST", { name: `生成恢复试用 ${label}` });
    const creations = `/projects/${project.id}/canvas/creations`;
    const creation = await json(creations, "POST", { id: randomUUID(), mutationId: randomUUID(), module: "image",
      title: `生成恢复 ${label}`, draft: { prompt: `TRIAL-GENERATION-LIFECYCLE-${label} 制作腰带设计稿` } });
    await json(`${creations}/${creation.id}/runs`, "POST", { expectedRevision: creation.revision, mutationId: randomUUID() });
    const task = await prisma.generationTask.findFirstOrThrow({ where: { projectId: project.id } });
    expect(task.status).toBe("QUEUED");
    expect(await prisma.workflowAttempt.count({ where: { generationTaskId: task.id } })).toBe(1);
    return { projectId: project.id as string, taskId: task.id };
  };
  const queue = new Queue(GENERATION_QUEUE_NAME, { connection: { url: redis } });
  const readTask = (id: string) => prisma.generationTask.findUniqueOrThrow({ where: { id } });
  try {
    expect(await queue.isPaused()).toBe(false);
    await queue.pause();
    let deleted, archived, legacy;
    try {
      deleted = await create("deleted");
      archived = await create("archived");
      legacy = await create("legacy");
      await json(`/projects/${deleted.projectId}`, "DELETE");
      await json(`/projects/${archived.projectId}`, "PATCH", { archived: true });
      // Emulate a pre-upgrade deletion which did not stop generation in the deletion transaction.
      await prisma.project.update({ where: { id: legacy.projectId }, data: { deletedAt: new Date() } });
      expect(await readTask(deleted.taskId)).toMatchObject({ status: "CANCELED", providerJob: null });
      expect(await readTask(archived.taskId)).toMatchObject({ status: "QUEUED" });
      expect(await readTask(legacy.taskId)).toMatchObject({ status: "QUEUED" });
      expect(await prisma.workflowOutbox.count({ where: { generationTaskId: deleted.taskId, eventType: "generation.terminal" } })).toBe(1);
    } finally { await queue.resume(); }
    await expect.poll(async () => (await readTask(archived.taskId)).status, { timeout: 45_000 }).toBe("SUCCEEDED");
    await expect.poll(async () => (await readTask(legacy.taskId)).status, { timeout: 45_000 }).toBe("CANCELED");
    expect(await readTask(deleted.taskId)).toMatchObject({ status: "CANCELED", providerJob: null });
    for (const { projectId, taskId } of [deleted, legacy]) {
      expect(await prisma.designAsset.count({ where: { projectId } })).toBe(0);
      expect(await prisma.workflowOutbox.findMany({ where: { generationTaskId: taskId, eventType: "generation.terminal" },
        select: { payload: true } })).toMatchObject([{ payload: { status: "CANCELED", assetIds: [] } }]);
      expect((await page.request.get(`/api/generations/${taskId}`)).status()).toBe(404);
    }
    const receipt = await page.request.get("http://127.0.0.1:4302/trial/generation-lifecycle");
    expect(receipt.ok()).toBe(true);
    const calls = await receipt.json();
    expect(calls).toEqual({ deleted: 0, legacy: 0, archived: 1 });
    const path = info.outputPath("generation-lifecycle.json");
    await writeFile(path, JSON.stringify({ deleted: { ...deleted, status: "CANCELED", persistedAssets: 0 },
      legacy: { ...legacy, status: "CANCELED", persistedAssets: 0 }, archived: { ...archived, status: "SUCCEEDED" }, calls }, null, 2));
    await info.attach("generation-lifecycle", { path, contentType: "application/json" });
  } finally { await queue.close(); }
}
