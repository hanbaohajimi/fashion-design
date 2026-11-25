import { prisma } from "@fashion/db";
import { expect, it } from "vitest";
import { ProjectsService } from "./projects.service";

it("跨实例复制同一编号只创建一个副本，编号与来源及操作绑定", async () => {
  const user = await prisma.user.create({
    data: { email: `project-replay-${crypto.randomUUID()}@example.invalid`, ownedWorkspaces: { create: { name: "确认副本" } } },
  });
  const service = new ProjectsService(prisma);
  const otherInstance = new ProjectsService(prisma);
  const key = crypto.randomUUID();
  const conflict = { status: 409, response: { code: "IDEMPOTENCY_KEY_REUSED" } };
  try {
    const source = await service.create(user.id, { name: "秋冬订单" }, crypto.randomUUID());
    const other = await service.create(user.id, { name: "春夏订单" }, crypto.randomUUID());
    const replies = await Promise.all([
      service.duplicate(user.id, source.id, key),
      otherInstance.duplicate(user.id, source.id, key),
      otherInstance.duplicate(user.id, source.id, key),
    ]);
    const copy = replies[0];
    if (!copy) throw new Error("缺少副本回执");
    expect(replies.map(reply => reply.id)).toEqual([copy.id, copy.id, copy.id]);
    expect(await prisma.project.count({ where: { workspace: { ownerId: user.id } } })).toBe(3);
    await expect(service.duplicate(user.id, other.id, key)).rejects.toMatchObject(conflict);
    await expect(service.create(user.id, { name: "同键新项目" }, key)).rejects.toMatchObject(conflict);

    await service.remove(user.id, source.id);
    await expect(service.duplicate(user.id, source.id, key)).resolves.toMatchObject({ id: copy.id });
    await expect(service.duplicate(user.id, source.id, crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
    await service.remove(user.id, copy.id);
    await expect(service.duplicate(user.id, source.id, key)).rejects.toMatchObject(conflict);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});

it("创建请求以初始名称确认回执，既有无指纹请求仍可按已知操作恢复", async () => {
  const user = await prisma.user.create({
    data: { email: `legacy-project-replay-${crypto.randomUUID()}@example.invalid`, ownedWorkspaces: { create: { name: "历史副本" } } },
    include: { ownedWorkspaces: true },
  });
  const workspace = user.ownedWorkspaces[0];
  if (!workspace) throw new Error("缺少验证工作区");
  const service = new ProjectsService(prisma);
  const createKey = crypto.randomUUID();
  const legacyKey = crypto.randomUUID();
  const conflict = { status: 409, response: { code: "IDEMPOTENCY_KEY_REUSED" } };
  try {
    const project = await service.create(user.id, { name: "起始名称" }, createKey);
    await service.update(user.id, project.id, { name: "已更名" });
    await expect(service.create(user.id, { name: "起始名称" }, createKey)).resolves.toMatchObject({ id: project.id, name: "已更名" });
    await expect(service.create(user.id, { name: "已更名" }, createKey)).rejects.toMatchObject(conflict);
    const oldCopy = await prisma.project.create({ data: { wsId: workspace.id, idempotencyKey: legacyKey, name: "历史副本",
      canvasDocument: { create: { snapshot: {}, initializedFrom: "project_copy" } } } });
    await expect(service.duplicate(user.id, project.id, legacyKey)).resolves.toMatchObject({ id: oldCopy.id });
    await expect(service.create(user.id, { name: "误用历史编号" }, legacyKey)).rejects.toMatchObject(conflict);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});
