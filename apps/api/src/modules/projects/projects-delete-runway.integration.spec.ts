import { prisma } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { RunwayService } from "../runway/runway.service";
import { RunwayStorage } from "../runway/runway-storage.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { ProjectsService } from "./projects.service";

const draft = { prompt: "亚麻外套系列", modelCount: 1, inputs: [], withMusic: false };

function signal() {
  let fire: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => { fire = resolve; });
  return { fire, pending };
}

async function fixture() {
  const projectId = randomUUID();
  const user = await prisma.user.create({
    data: {
      email: `runway-delete-${projectId}@example.invalid`,
      ownedWorkspaces: { create: { name: "Runway", projects: { create: { id: projectId, name: "服装秀" } } } },
    },
  });
  return {
    projectId,
    userId: user.id,
    async cleanup() {
      await prisma.project.deleteMany({ where: { id: projectId } });
      await prisma.user.delete({ where: { id: user.id } });
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

it("删除项目一次性结束排队、执行、等待审核的服装秀制作，保留历史终态", async () => {
  const f = await fixture();
  const projects = new ProjectsService(prisma);
  try {
    const show = await prisma.runwayShow.create({
      data: { projectId: f.projectId, ownerId: f.userId, title: "亚麻外套系列", draft, requestKey: randomUUID() },
    });
    const createRun = (status: string) => prisma.runwayRun.create({
      data: {
        projectId: f.projectId,
        userId: f.userId,
        showId: show.id,
        requestKey: randomUUID(),
        inputSnapshot: draft,
        status,
        ...(status === "WAITING_INPUT" ? { pendingInput: { interruptId: "review-a" } } : {}),
      },
    });
    const [queued, running, waiting, succeeded, failed, canceled] = await Promise.all([
      createRun("QUEUED"), createRun("RUNNING"), createRun("WAITING_INPUT"),
      createRun("SUCCEEDED"), createRun("FAILED"), createRun("CANCELED"),
    ]);
    const activeRunIds = [queued.id, running.id, waiting.id];
    const [queuedCommand, runningCommand, reviewedCommand] = await Promise.all([
      prisma.runwayCommand.create({ data: { runId: queued.id, kind: "start", requestKey: randomUUID() } }),
      prisma.runwayCommand.create({
        data: {
          runId: running.id, kind: "start", requestKey: randomUUID(), status: "RUNNING",
          leaseOwner: "active-worker", leaseUntil: new Date(Date.now() + 60_000),
        },
      }),
      prisma.runwayCommand.create({
        data: { runId: waiting.id, kind: "start", requestKey: randomUUID(), status: "SUCCEEDED", completedAt: new Date() },
      }),
    ]);
    await projects.remove(f.userId, f.projectId);
    const deleted = await prisma.project.findUniqueOrThrow({ where: { id: f.projectId } });
    await projects.remove(f.userId, f.projectId);
    expect(deleted.deletedAt).toBeInstanceOf(Date);

    const activeRuns = await prisma.runwayRun.findMany({
      where: { id: { in: activeRunIds } },
      include: { events: true },
    });
    expect(activeRuns).toHaveLength(3);
    for (const run of activeRuns) {
      expect(run).toMatchObject({
        status: "CANCELED", pendingInput: null, cancelRequestedAt: deleted.deletedAt,
        finishedAt: deleted.deletedAt, version: 2, eventSequence: 1,
        events: [{ sequence: 1, type: "state", data: { status: "CANCELED", reason: "PROJECT_DELETED" } }],
      });
    }
    for (const command of [queuedCommand, runningCommand]) {
      expect(await prisma.runwayCommand.findUniqueOrThrow({ where: { id: command.id } })).toMatchObject({
        status: "CANCELED", leaseOwner: null, leaseUntil: null,
        completedAt: deleted.deletedAt, errorCode: "PROJECT_DELETED",
      });
    }
    expect(await prisma.runwayCommand.findUniqueOrThrow({ where: { id: reviewedCommand.id } })).toEqual(reviewedCommand);
    for (const run of [succeeded, failed, canceled]) {
      expect(await prisma.runwayRun.findUniqueOrThrow({ where: { id: run.id } })).toEqual(run);
    }
  } finally {
    await f.cleanup();
  }
});

it("删除锁定项目后，基于旧访问检查开始的新服装秀也不能落库", async () => {
  vi.stubEnv("RUNWAY_ENABLED", "true");
  const f = await fixture();
  const deleteLocked = signal();
  const releaseDelete = signal();
  const accessRead = signal();
  const deletingClient = prisma.$extends({ query: { project: {
    async updateMany({ args, query }) {
      const result = await query(args);
      deleteLocked.fire();
      await releaseDelete.pending;
      return result;
    },
  } } });
  const access = new ProjectAccessPolicy(prisma);
  const requireAccess = access.require.bind(access);
  vi.spyOn(access, "require").mockImplementation(async (...args) => {
    const result = await requireAccess(...args);
    if (!args[2]) accessRead.fire();
    return result;
  });
  const service = new RunwayService(prisma, access, new RunwayStorage());
  const deleting = new ProjectsService(deletingClient as unknown as typeof prisma).remove(f.userId, f.projectId);
  let creating: ReturnType<RunwayService["create"]> | undefined;
  try {
    await Promise.race([deleteLocked.pending, deleting.then(() => { throw new Error("删除事务提前完成"); })]);
    creating = service.create(f.userId, f.projectId, { title: "亚麻外套系列", draft, requestKey: randomUUID() });
    await Promise.race([accessRead.pending, creating.then(() => { throw new Error("未执行旧版本访问检查"); })]);
    releaseDelete.fire();

    await deleting;
    await expect(creating).rejects.toMatchObject({ status: 404, response: { code: "PROJECT_NOT_FOUND" } });
    expect(await prisma.runwayShow.count({ where: { projectId: f.projectId } })).toBe(0);
  } finally {
    releaseDelete.fire();
    await Promise.allSettled([deleting, creating]);
    await f.cleanup();
  }
});
