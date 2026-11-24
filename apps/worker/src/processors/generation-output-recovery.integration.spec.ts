import { prisma } from "@fashion/db";
import type { GenerationJobData } from "@fashion/shared";
import { Queue } from "bullmq";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { S3ThumbnailStorage } from "../storage";

const workerDirectory = resolve(__dirname, "../..");
const fixture = resolve(workerDirectory, "tests/fixtures/generation-output-process.ts");
const due = new Date(1);

function startChild(action: "rollback" | "commit" | "resume" | "sweep", queue: string, taskId: string) {
  const child = spawn(process.execPath, ["--import", "tsx", fixture, action, queue, taskId], {
    cwd: workerDirectory, windowsHide: true,
    env: { ...process.env, TSX_TSCONFIG_PATH: resolve(workerDirectory, "tsconfig.json") },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let diagnostics = "";
  child.stderr?.on("data", (chunk: Buffer) => { diagnostics += chunk.toString("utf8"); });
  child.once("error", error => { diagnostics += error.message; });
  const deadline = setTimeout(() => {
    diagnostics += " 子进程等待超时";
    child.kill("SIGKILL");
  }, 18_000);
  const exit = new Promise<number | null>(done => child.once("close", code => {
    clearTimeout(deadline);
    done(code);
  }));
  const lostAck = new Promise<void>(done => child.on("message", message => {
    if (typeof message === "object" && message !== null && "event" in message && message.event === "lost-ack" &&
        "pid" in message && message.pid === child.pid) done();
  }));
  return {
    async waitForLostAck() {
      await Promise.race([lostAck, exit.then(code => { throw new Error(`故障进程提前结束 (${code})：${diagnostics}`); })]);
    },
    async finish() {
      const code = await exit;
      if (code !== 0) throw new Error(`子进程 ${action} 退出 (${code})：${diagnostics}`);
    },
    async kill(requireSignal = false) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exit;
      if (requireSignal) expect(child.signalCode).toBe("SIGKILL");
    },
  };
}

function outputKeys(taskId: string, userId: string, attempt: number) {
  return [1, 2].flatMap(index => ["source", "thumbnail-1024.webp"]
    .map(name => `generated/${userId}/${taskId}-${index}/attempt-${attempt}/${name}`));
}

async function verifyImages(storage: S3ThumbnailStorage, keys: string[]) {
  for (const key of keys) {
    await expect(sharp(await storage.get(key)).metadata()).resolves.toMatchObject({
      width: 12, height: 12, format: key.endsWith(".webp") ? "webp" : "png",
    });
  }
}

describe("生成图片发布的跨进程恢复", () => {
  afterAll(() => prisma.$disconnect());

  it.each(["rollback", "commit"] as const)("真实发布事务 %s 后失去回执，终止进程后安全对账", async fault => {
    const tag = randomUUID();
    const queue = new Queue<GenerationJobData>(`generation-output-test-${tag}`, {
      connection: { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" },
    });
    const storage = new S3ThumbnailStorage();
    const taskId = `output-test-${tag}`;
    const otherTaskId = `output-other-${tag}`;
    const userId = `output-owner-${tag}`;
    const projectId = `output-project-${tag}`;
    const first = outputKeys(taskId, userId, 1);
    const second = outputKeys(taskId, userId, 2);
    const children: ReturnType<typeof startChild>[] = [];
    const launch = (action: Parameters<typeof startChild>[0]) => {
      const child = startChild(action, queue.name, taskId);
      children.push(child);
      return child;
    };
    const batch = { taskId_attemptCount: { taskId, attemptCount: 1 } };
    try {
      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`,
        ownedWorkspaces: { create: { name: "发布恢复", projects: { create: { id: projectId, name: "恢复验证" } } } },
      } });
      await prisma.generationTask.create({ data: {
        id: taskId, projectId, userId, taskType: "t2i", status: "QUEUED",
        input: { taskType: "t2i", prompt: "本地发布恢复测试", width: 1024, height: 1024 },
      } });
      const job = await queue.add("generate", { taskId, userId }, { jobId: taskId, attempts: 1 });
      const writer = launch(fault);
      await writer.waitForLostAck();
      await writer.kill(true);
      await verifyImages(storage, first);
      if (fault === "rollback") {
        await expect(prisma.generationOutputBatch.findUnique({ where: batch })).resolves.toMatchObject({ userId, imageCount: 2 });
        await prisma.generationOutputBatch.update({ where: batch, data: { nextCheckAt: due } });
        await launch("sweep").finish();
        await verifyImages(storage, first);
        await expect(prisma.generationOutputBatch.findUnique({ where: batch })).resolves.not.toBeNull();

        // Historical restored assets can share exact object keys independently of the task.
        const copyId = `restore-${tag}`;
        await prisma.designAsset.create({ data: { id: copyId, projectId, rootAssetId: copyId, operation: "RESTORE",
          url: `s3://${first[0]}`, thumbnailUrl: `s3://${first[1]}` } });
        await prisma.generationTask.update({ where: { id: taskId }, data: { updatedAt: new Date(Date.now() - 90_000) } });
        await launch("resume").finish();
        expect(await job.getState()).toBe("completed");
        await expect(prisma.generationTask.findUnique({ where: { id: taskId } })).resolves.toMatchObject({ status: "SUCCEEDED", attemptCount: 2 });
        await expect(prisma.generationOutputBatch.findUnique({ where: { taskId_attemptCount: { taskId, attemptCount: 2 } } })).resolves.toBeNull();
        await prisma.generationOutputBatch.update({ where: batch, data: { nextCheckAt: due } });
        const otherBatch = await prisma.generationOutputBatch.create({
          data: { taskId: otherTaskId, attemptCount: 1, userId, imageCount: 1, nextCheckAt: due },
        });
        await launch("sweep").finish();
        await expect(prisma.generationOutputBatch.findUnique({
          where: { taskId_attemptCount: { taskId: otherTaskId, attemptCount: 1 } },
        })).resolves.toEqual(otherBatch);
        await verifyImages(storage, [...first.slice(0, 2), ...second]);
        for (const key of first.slice(2)) await expect(storage.get(key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
      } else {
        // The ledger row disappears inside the same commit that exposes the new assets.
        await expect(prisma.generationTask.findUnique({ where: { id: taskId } })).resolves.toMatchObject({ status: "SUCCEEDED", attemptCount: 1 });
        await expect(prisma.generationOutputBatch.findUnique({ where: batch })).resolves.toBeNull();
        await launch("resume").finish();
        await launch("sweep").finish();
        expect(await job.getState()).toBe("completed");
        await verifyImages(storage, first);
      }
      const published = await prisma.designAsset.findMany({
        where: { generationTaskId: taskId }, orderBy: { id: "asc" }, select: { url: true, thumbnailUrl: true },
      });
      expect(published.flatMap(asset => [asset.url, asset.thumbnailUrl])).toEqual(
        (fault === "rollback" ? second : first).map(key => `s3://${key}`),
      );
      await expect(prisma.generationOutputBatch.findUnique({ where: batch })).resolves.toBeNull();
    } finally {
      await Promise.all(children.map(child => child.kill()));
      await queue.obliterate({ force: true });
      await queue.close();
      await prisma.generationOutputBatch.deleteMany({ where: { taskId: { in: [taskId, otherTaskId] }, userId } });
      await Promise.all([...first, ...second].map(key => storage.delete(key)));
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  }, 60_000);
});
