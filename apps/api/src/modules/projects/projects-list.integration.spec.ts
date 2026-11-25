import { prisma } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { listProjectsSchema } from "./projects.schemas";
import { ProjectsService } from "./projects.service";

afterAll(async () => prisma.$disconnect());

it("同编辑时间按 ID 续页，新建项目和移除边界项目不会推移已读位置；项目名按字面检索", async () => {
  const prefix = randomUUID();
  const owner = await prisma.user.create({ data: { email: `project-list-${prefix}@example.invalid` } });
  const service = new ProjectsService(prisma);
  try {
    const workspace = await prisma.workspace.create({ data: { ownerId: owner.id, name: "项目库分页验证" } });
    const id = (suffix: string) => `${prefix}-${suffix}`;
    const add = (suffix: string, name: string, day: number) => ({
      wsId: workspace.id, id: id(suffix), name, lastEditedAt: new Date(Date.UTC(2026, 10, day)),
    });
    await prisma.project.createMany({ data: [
      add("a", "棉100%_A\\样", 1), add("b", "棉100XCA样", 1),
      add("c", "西服设计", 1), add("d", "西服设计", 1),
    ] });
    const query = listProjectsSchema.parse({ limit: 2 });
    const first = await service.list(owner.id, query);
    expect(first.items.map((item) => item.id)).toEqual([id("d"), id("c")]);
    if (!first.nextCursor) throw new Error("首屏缺少下一页游标");

    await prisma.project.createMany({ data: [add("e", "新增项目一", 2), add("f", "新增项目二", 2)] });
    await prisma.project.delete({ where: { id: id("c") } });
    const next = await service.list(owner.id, { ...query, page: 99, cursor: first.nextCursor });
    expect(next.items.map((item) => item.id)).toEqual([id("b"), id("a")]);
    expect(next).toMatchObject({ page: 2, hasMore: false, nextCursor: null, total: 5 });

    const numbered = await service.list(owner.id, { ...query, page: 2 });
    expect(numbered.items.map((item) => item.id)).toEqual([id("d"), id("b")]);
    expect(numbered).toMatchObject({ page: 2, hasMore: true, total: 5 });
    for (const search of ["棉100%", "_", "\\", "100%_a\\"]) {
      const result = await service.list(owner.id, { ...query, search });
      expect(result.items.map((item) => item.id)).toEqual([id("a")]);
      expect(result).toMatchObject({ total: 1, hasMore: false, nextCursor: null });
    }
  } finally {
    await prisma.user.delete({ where: { id: owner.id } });
  }
});
