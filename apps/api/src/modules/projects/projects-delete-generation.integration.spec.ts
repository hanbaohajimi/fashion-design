import { prisma } from "@fashion/db";
import { expect, it, vi } from "vitest";
import { GenerationService } from "../generation/generation.service";
import { WorkflowsService } from "../workflows/workflows.service";
import { ProjectsService } from "./projects.service";

function signal() {
  let fire: () => void = () => undefined;
  const pending = new Promise<void>(resolve => { fire = resolve; });
  return { pending, fire };
}

async function fixture() {
  const account = await prisma.user.create({
    data: {
      email: `project-deletion-${crypto.randomUUID()}@example.com`,
      ownedWorkspaces: { create: { name: "Studio", projects: { create: { name: "Look" } } } },
    },
    include: { ownedWorkspaces: { include: { projects: true } } },
  });
  const project = account.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("未建立隔离项目");
  return {
    userId: account.id,
    projectId: project.id,
    cleanup: () => prisma.user.delete({ where: { id: account.id } }),
  };
}

function generation(client: typeof prisma = prisma) {
  return new GenerationService(client, {
    enqueue: vi.fn().mockResolvedValue(undefined), cancel: vi.fn().mockResolvedValue(undefined),
  }, {
    compile: vi.fn().mockResolvedValue({
      enhancement: "keywords", mode: "text_only", negativePrompt: "", positivePrompt: "linen coat", version: 1,
    }),
  } as never, {} as never);
}

it("删除等待已进入持久化受理事务的生成，并停止其排队任务", async () => {
  const f = await fixture();
  const entered = signal();
  const release = signal();
  const deletingStarted = signal();
  const client = prisma.$extends({ query: { generationTask: {
    async create({ args, query }) {
      const task = await query(args);
      entered.fire();
      await release.pending;
      return task;
    },
  } } });
  const projectClient = prisma.$extends({ query: { project: {
    async updateMany({ args, query }) {
      deletingStarted.fire();
      return query(args);
    },
  } } });
  const projects = new ProjectsService(projectClient as unknown as typeof prisma);
  const creating = generation(client as unknown as typeof prisma).create(f.userId, {
    taskType: "t2i", projectId: f.projectId, prompt: "亚麻长外套", width: 1024, height: 1024,
  }, crypto.randomUUID());
  let deleting: Promise<void> | undefined;
  try {
    await Promise.race([entered.pending, creating.then(() => { throw new Error("未等待任务事务"); })]);
    deleting = projects.remove(f.userId, f.projectId);
    await Promise.race([deletingStarted.pending, deleting.then(() => { throw new Error("未等待删除事务"); })]);
    release.fire();
    const [{ taskId }] = await Promise.all([creating, deleting]);
    expect(await prisma.generationTask.findUniqueOrThrow({ where: { id: taskId } }))
      .toMatchObject({ status: "CANCELED", canceledAt: expect.any(Date), completedAt: expect.any(Date) });
    await expect(generation().create(f.userId, {
      taskType: "t2i", projectId: f.projectId, prompt: "第二件外套", width: 1024, height: 1024,
    }, crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
  } finally {
    release.fire();
    await Promise.allSettled([creating, deleting]);
    await f.cleanup();
  }
});

it("删除先锁定项目时，从旧读取开始的并行请求也不能受理", async () => {
  const f = await fixture();
  const deleteLocked = signal();
  const releaseDelete = signal();
  const generationStarted = signal();
  const projectClient = prisma.$extends({ query: { project: {
    async updateMany({ args, query }) {
      const result = await query(args);
      deleteLocked.fire();
      await releaseDelete.pending;
      return result;
    },
  } } });
  const generationClient = prisma.$extends({ query: { generationTask: {
    async findUnique({ args, query }) {
      generationStarted.fire();
      return query(args);
    },
  } } });
  const deleting = new ProjectsService(projectClient as unknown as typeof prisma).remove(f.userId, f.projectId);
  let creating: Promise<{ taskId: string }> | undefined;
  try {
    await Promise.race([deleteLocked.pending, deleting.then(() => { throw new Error("未等待删除事务"); })]);
    creating = generation(generationClient as unknown as typeof prisma).create(f.userId, {
      taskType: "t2i", projectId: f.projectId, prompt: "羊毛大衣", width: 1024, height: 1024,
    }, crypto.randomUUID());
    await Promise.race([generationStarted.pending, creating.then(() => { throw new Error("未等待任务事务"); })]);
    releaseDelete.fire();
    await deleting;
    await expect(creating).rejects.toMatchObject({ status: 404 });
    expect(await prisma.generationTask.count({ where: { projectId: f.projectId } })).toBe(0);
  } finally {
    releaseDelete.fire();
    await Promise.allSettled([deleting, creating]);
    await f.cleanup();
  }
});

it("项目删除与已关联的生成终态回执一并落库，重复删除不改终态时间", async () => {
  const f = await fixture();
  const toolNodeId = crypto.randomUUID();
  const projects = new ProjectsService(prisma);
  try {
    await new WorkflowsService(prisma).patch(f.userId, f.projectId, {
      mode: "semantic", baseRevision: 0, mutationId: crypto.randomUUID(),
      operations: [{
        type: "add_node",
        node: {
          id: toolNodeId, kind: "tool", type: "generate_design", title: "生成", x: 0, y: 0,
          payload: { toolKey: "generate_design", toolVersion: "1", params: { prompt: "navy coat", width: 1024, height: 1024 } },
        },
      }],
    });
    const createTask = (status: "QUEUED" | "RUNNING" | "SUCCEEDED", projectId?: string) => prisma.generationTask.create({
      data: { userId: f.userId, projectId: projectId ?? null, taskType: "t2i", input: {}, status },
    });
    const [queued, running, complete, legacy] = await Promise.all([
      createTask("QUEUED", f.projectId), createTask("RUNNING", f.projectId),
      createTask("SUCCEEDED", f.projectId), createTask("QUEUED"),
    ]);
    const attempt = await prisma.workflowAttempt.create({
      data: {
        projectId: f.projectId, toolNodeId, ordinal: 0, executionKey: crypto.randomUUID(),
        status: "running", requestSnapshot: {}, generationTaskId: running.id,
      },
    });
    await projects.remove(f.userId, f.projectId);
    const canceled = await prisma.generationTask.findUniqueOrThrow({ where: { id: running.id } });
    expect(canceled).toMatchObject({ status: "CANCELED", canceledAt: expect.any(Date) });
    await projects.remove(f.userId, f.projectId);
    const states = await Promise.all([queued, running, complete, legacy].map(task =>
      prisma.generationTask.findUniqueOrThrow({ where: { id: task.id } })));
    expect(states.map(task => task.status)).toEqual(["CANCELED", "CANCELED", "SUCCEEDED", "QUEUED"]);
    expect(states[1]?.canceledAt).toEqual(canceled.canceledAt);
    expect(await prisma.workflowOutbox.findMany({
      where: { eventType: "generation.terminal", attemptId: attempt.id },
    })).toMatchObject([{ generationTaskId: running.id, payload: { status: "CANCELED", assetIds: [] } }]);
  } finally { await f.cleanup(); }
});
