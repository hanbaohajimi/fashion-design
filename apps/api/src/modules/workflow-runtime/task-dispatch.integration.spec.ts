import { prisma, appendWorkflowOutbox, type Prisma } from "@fashion/db";
import { collectionSimilarityJobOptions, type CollectionSimilarityJobData } from "@fashion/shared";
import { Queue, QueueEvents, UnrecoverableError, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TaskDispatchService } from "./task-dispatch.service";
import { BullCollectionSimilarityJobs } from "./collection-similarity-queue.service";

it("repairs an actual lost Redis job from durable PostgreSQL state without replaying canceled work", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: `dispatch-${suffix}@example.com`, ownedWorkspaces: { create: { name: "Dispatch integration", projects: { create: { name: "Recovery" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const project = user.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("Missing test project");
  const queue = new Queue(`trial-dispatch-${suffix}`, { connection: { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" } });
  const enqueue = async (id: string) => { await queue.add("generate", { taskId: id }, { jobId: id }); };
  const adapter = { enqueue, state: async (id: string) => { const job = await queue.getJob(id); return job ? job.getState() : "missing"; } };
  // Restrict the scan to this test owner, while retaining real SQL, transactions and Redis.
  const database = { $transaction: prisma.$transaction.bind(prisma),
    generationTask: { findMany: (args: Parameters<typeof prisma.generationTask.findMany>[0]) => prisma.generationTask.findMany({ ...args, where: { ...args?.where, userId: user.id } }) },
    exportJob: { findMany: async () => [] }, collectionLook: { findMany: async () => [] } };
  const service = new TaskDispatchService(database as never, adapter as never, adapter as never, { delete: async () => undefined },
    { enqueue: async () => { throw new Error("unexpected analysis"); }, state: async () => "missing" });
  try {
    const task = await prisma.$transaction(async (tx) => {
      const task = await tx.generationTask.create({ data: { id: randomUUID(), userId: user.id, projectId: project.id, taskType: "t2i", input: {} } });
      await appendWorkflowOutbox(tx, { projectId: project.id, eventKey: `generation:${task.id}:dispatch`, eventType: "generation.dispatch", generationTaskId: task.id, payload: { taskId: task.id, userId: user.id } });
      return task;
    });
    expect(await prisma.workflowOutbox.count({ where: { generationTaskId: task.id } })).toBe(1);
    await service.reconcile(); await service.reconcile();
    expect(await queue.getWaitingCount()).toBe(1);
    await (await queue.getJob(task.id))?.remove();
    await service.reconcile();
    expect(await queue.getWaitingCount()).toBe(1);
    await (await queue.getJob(task.id))?.remove();
    await prisma.generationTask.update({ where: { id: task.id }, data: { status: "CANCELED" } });
    await service.reconcile();
    expect(await queue.getJob(task.id)).toBeUndefined();
    expect(await prisma.generationTask.count({ where: { userId: user.id } })).toBe(1);
  } finally {
    await queue.obliterate({ force: true }); // Only this randomly named test queue.
    await queue.close(); await prisma.user.delete({ where: { id: user.id } });
  }
});

it("实际队列丢失后恢复同一手动分析，重复派发与漏记失败回执不重启终态任务", async () => {
  const attemptId = randomUUID();
  const user = await prisma.user.create({
    data: { email: `similarity-dispatch-${attemptId}@example.com`, ownedWorkspaces: { create: {
      name: "Similarity recovery", projects: { create: { name: "Series" } },
    } } },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  const project = user.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("Missing test project");
  const connection = { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
  const queue = new Queue<CollectionSimilarityJobData>(`trial-similarity-${attemptId}`, { connection });
  const events = new QueueEvents(queue.name, { connection });
  const producer = new class extends BullCollectionSimilarityJobs {
    protected override async getQueue() { return queue; }
  }();
  let worker: Worker<CollectionSimilarityJobData> | undefined;
  try {
    const [hero, asset] = await Promise.all([randomUUID(), randomUUID()].map(id => prisma.designAsset.create({
      data: { id, rootAssetId: id, operation: "GENERATED", projectId: project.id, url: `s3://fixture/${id}` },
    })));
    if (!hero || !asset) throw new Error("Missing fixture assets");
    const collection = await prisma.collection.create({ data: { projectId: project.id, name: "Series", heroAssetId: hero.id, looks: { create: [
      { designAssetId: hero.id, ordinal: 1, isHero: true },
      { designAssetId: asset.id, ordinal: 2, analysisAttemptId: attemptId, updatedAt: new Date(0) },
    ] } } });
    const data = { collectionId: collection.id, designAssetId: asset.id, analysisAttemptId: attemptId };
    const jobId = collectionSimilarityJobOptions(data).jobId;
    const database = {
      generationTask: { findMany: async () => [] }, exportJob: { findMany: async () => [] },
      collectionLook: {
        findMany: (args: Prisma.CollectionLookFindManyArgs) => prisma.collectionLook.findMany({
          ...args, where: { ...args.where, collectionId: collection.id },
        }),
        updateMany: (args: Prisma.CollectionLookUpdateManyArgs) => prisma.collectionLook.updateMany({
          ...args, where: { ...args.where, collectionId: collection.id },
        }),
      },
    };
    const service = new TaskDispatchService(database as never, {} as never, {} as never, { delete: async () => undefined }, producer);
    await Promise.all([service.reconcile(), service.reconcile()]);
    expect(await queue.getWaitingCount()).toBe(1);
    const lost = await queue.getJob(jobId);
    if (!lost) throw new Error("Missing initially dispatched job");
    expect(lost.data).toEqual(data);
    await lost.remove();
    expect(await producer.state(data)).toBe("missing");
    await service.reconcile();
    const recovered = await queue.getJob(jobId);
    if (!recovered) throw new Error("Missing recovered analysis job");
    expect(recovered.data).toEqual(data);
    await events.waitUntilReady();
    let executions = 0;
    worker = new Worker<CollectionSimilarityJobData>(queue.name, async () => {
      executions++;
      throw new UnrecoverableError("模拟模型失败");
    }, { connection });
    await expect(recovered.waitUntilFinished(events, 8_000)).rejects.toThrow("模拟模型失败");
    // Simulate a worker lost between BullMQ's terminal write and the DB failure receipt.
    expect((await prisma.collectionLook.findUniqueOrThrow({ where: { designAssetId: asset.id } })).analysisStatus).toBe("PENDING");
    await service.reconcile();
    expect(await prisma.collectionLook.findUnique({ where: { designAssetId: asset.id } })).toMatchObject({
      analysisStatus: "FAILED", analysisAttemptId: attemptId,
    });
    await producer.enqueue(data);
    expect(await producer.state(data)).toBe("failed");
    expect(await queue.getWaitingCount()).toBe(0);
    expect(executions).toBe(1);
  } finally {
    await worker?.close();
    await events.close();
    await queue.obliterate({ force: true }); // Only this test's random queue.
    await queue.close();
    await prisma.user.delete({ where: { id: user.id } });
  }
});
