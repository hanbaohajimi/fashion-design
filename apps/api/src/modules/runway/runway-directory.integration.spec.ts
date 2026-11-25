import { prisma } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { RunwayService } from "./runway.service";
import { RunwayStorage } from "./runway-storage.service";

afterAll(() => prisma.$disconnect());

it("超过一百部作品的目录按时间和 ID 完整续读，支持字面查找和归档范围，旧详情保留媒体", async () => {
  const ownerId = randomUUID(), outsiderId = randomUUID(), workspaceId = randomUUID();
  const projectId = randomUUID(), otherProject = randomUUID();
  const service = new RunwayService(prisma, new ProjectAccessPolicy(prisma), new RunwayStorage());
  const draft = { prompt: "待验证的制作需求", modelCount: 1, inputs: [], withMusic: false };
  const time = new Date("2026-11-24T01:02:03.123Z");
  const literal = "50%_羊毛\\样";
  const rows = Array.from({ length: 107 }, (_, i) => ({
    id: `${projectId}-${String(i).padStart(3, "0")}`, projectId, ownerId, requestKey: String(i), draft,
    title: i < 2 ? `LOOK ${literal} ${i}` : i === 2 ? "Look 500a羊毛\\样" : `系列 ${i}`,
    archived: i % 2 === 0, updatedAt: new Date(time.getTime() - (i % 3) * 1000),
  }));
  const sorted = [...rows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id));
  const newest = sorted[0];
  if (!newest) throw new Error("缺少目录数据");
  try {
    await prisma.user.createMany({ data: [ownerId, outsiderId].map(id => ({ id, email: `runway-dir-${id}@example.invalid` })) });
    await prisma.workspace.create({ data: { id: workspaceId, ownerId, name: "目录验证" } });
    await prisma.project.createMany({ data: [projectId, otherProject].map(id => ({ id, wsId: workspaceId, name: "服装秀目录验证" })) });
    await prisma.runwayShow.createMany({ data: [...rows, {
      projectId: otherProject, ownerId, requestKey: "other", title: `LOOK ${literal}`, draft, archived: false, updatedAt: time,
    }] });
    const run = await prisma.runwayRun.create({ data: {
      showId: newest.id, projectId, userId: ownerId, requestKey: "run", inputSnapshot: draft,
      media: { create: { projectId, kind: "storyboard", objectKey: randomUUID(), mimeType: "image/png",
        originalName: "分镜.png", sizeBytes: 100, sha256: "0".repeat(64) } },
    } });
    const detail = await service.show(ownerId, projectId, newest.id);
    expect(detail.runs[0]).toMatchObject({ id: run.id, media: [{ originalName: "分镜.png" }] });
    const legacy = await service.list(ownerId, projectId);
    expect(legacy).toHaveLength(100);
    expect(legacy.find(item => item.id === newest.id)?.runs[0]?.media).toHaveLength(1);

    const search = { q: `  look ${literal}  ` };
    expect((await service.directory(ownerId, projectId, search)).items.map(item => item.id)).toEqual(rows.slice(0, 2).map(item => item.id));
    expect((await service.directory(ownerId, projectId, { ...search, archived: "active" })).items.map(item => item.id)).toEqual([rows[1]?.id]);
    expect((await service.directory(ownerId, projectId, { ...search, archived: "archived" })).items.map(item => item.id)).toEqual([rows[0]?.id]);
    expect((await service.directory(ownerId, projectId, { q: "不存在的款" })).items).toEqual([]);
    await expect(service.directory(outsiderId, projectId, {})).rejects.toMatchObject({ status: 403 });

    let page = await service.directory(ownerId, projectId, {});
    expect(page.items).toHaveLength(30);
    expect(page.items[0]).toEqual({ id: newest.id, title: newest.title, updatedAt: newest.updatedAt.toISOString(), archived: newest.archived });
    const boundary = page.items.at(-1);
    if (!page.nextCursor || !boundary) throw new Error("缺少第一页边界");
    // Later pages must survive deletion of the last seen row and insertion before it.
    await prisma.runwayShow.delete({ where: { id: boundary.id } });
    await prisma.runwayShow.create({ data: { projectId, ownerId, title: "刚新增的服装秀", draft, requestKey: "later", updatedAt: new Date(time.getTime() + 1000) } });
    const ids = page.items.map(item => item.id);
    for (let i = 0; i < 4 && page.nextCursor; i++) {
      page = await service.directory(ownerId, projectId, { cursor: page.nextCursor });
      ids.push(...page.items.map(item => item.id));
    }
    expect(page.nextCursor).toBeNull();
    expect(ids).toEqual(sorted.map(row => row.id));
  } finally {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, outsiderId] } } });
  }
});
