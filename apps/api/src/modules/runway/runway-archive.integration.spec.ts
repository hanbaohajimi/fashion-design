import { prisma } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { RunwayService } from "./runway.service";
import { RunwayStorage } from "./runway-storage.service";

afterAll(() => prisma.$disconnect());

it("归档检查覆盖所有制作记录，并与失败记录重新入队按作品串行", async () => {
  vi.stubEnv("RUNWAY_ENABLED", "true");
  vi.stubEnv("RUNWAY_PROVIDER_MODE", "mock");
  vi.stubEnv("RUNWAY_INTEGRATION", "1");
  const id = randomUUID();
  const user = await prisma.user.create({ data: { email: `runway-archive-${id}@example.invalid` } });
  const projectId = randomUUID();
  const service = new RunwayService(prisma, new ProjectAccessPolicy(prisma), new RunwayStorage());
  try {
    await prisma.workspace.create({ data: { ownerId: user.id, name: "Archive test", projects: { create: { id: projectId, name: "Archive" } } } });
    await prisma.runwayWorkerHeartbeat.create({ data: { id, mode: "mock", capabilities: {}, updatedAt: new Date() } });
    const draft = { prompt: "隔离归档验证", modelCount: 1, inputs: [], withMusic: false };
    const show = await prisma.runwayShow.create({ data: { projectId, ownerId: user.id, title: "隔离作品", draft, requestKey: id } });
    const runData = { projectId, showId: show.id, userId: user.id, inputSnapshot: draft, modelSnapshot: { mode: "mock" }, state: {} };
    const pending = await prisma.runwayRun.create({ data: { ...runData, requestKey: randomUUID(), status: "WAITING_INPUT", stage: "prepare" } });
    await prisma.runwayRun.create({ data: { ...runData, requestKey: randomUUID(), status: "SUCCEEDED", stage: "finished" } });
    const archive = () => service.update(user.id, projectId, show.id, { expectedVersion: 1, requestKey: "archive", archived: true });
    await expect(archive()).rejects.toMatchObject({ status: 409, response: { code: "RUNWAY_SHOW_ACTIVE" } });
    await prisma.runwayRun.update({ where: { id: pending.id }, data: { status: "FAILED", stage: "compose" } });
    const retry = () => service.action(user.id, projectId, pending.id, { kind: "retry", expectedVersion: 1, requestKey: "retry" });
    const outcomes = await Promise.allSettled([archive(), retry()]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const stored = await service.show(user.id, projectId, show.id);
    if (stored.archived) {
      expect(outcomes[1]).toMatchObject({ status: "rejected", reason: { response: { code: "RUNWAY_SHOW_ARCHIVED" } } });
      expect((await service.run(user.id, projectId, pending.id)).status).toBe("FAILED");
    } else {
      expect(outcomes[0]).toMatchObject({ status: "rejected", reason: { response: { code: "RUNWAY_SHOW_ACTIVE" } } });
      expect((await service.run(user.id, projectId, pending.id)).status).toBe("QUEUED");
    }
  } finally {
    await prisma.runwayWorkerHeartbeat.deleteMany({ where: { id } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.delete({ where: { id: user.id } });
    vi.unstubAllEnvs();
  }
});
