import type { PrismaClient } from "@fashion/db";
import { describe, expect, it, vi } from "vitest";
import type { ProjectAccessPolicy } from "../studio/project-access.policy";
import { RunwayController } from "./runway.controller";
import { RunwayService } from "./runway.service";
import type { RunwayStorage } from "./runway-storage.service";

const actor = { userId: "owner", authUserId: "auth", email: "test@example.invalid" };
const updatedAt = new Date("2026-11-24T00:00:00.123Z");
const shows = ["b", "a"].map(id => ({ id, updatedAt, title: "羊毛", archived: false }));
function fixture() {
  const findMany = vi.fn().mockResolvedValue(shows);
  const requireAccess = vi.fn().mockResolvedValue({});
  const storage = {} as RunwayStorage;
  const service = new RunwayService({ runwayShow: { findMany } } as unknown as PrismaClient,
    { require: requireAccess } as unknown as ProjectAccessPolicy, storage);
  return { controller: new RunwayController(service, storage), service, findMany, requireAccess };
}

describe("服装秀目录", () => {
  it("无 view 仍走原列表，目录视图仅读取展示字段与下一页所需的一行", async () => {
    const { controller, findMany, requireAccess, service } = fixture();
    const list = vi.spyOn(service, "list").mockResolvedValue([]);
    await expect(controller.shows(actor, "p")).resolves.toEqual([]);
    expect(list).toHaveBeenCalledExactlyOnceWith(actor.userId, "p");
    const page = await controller.shows(actor, "p", { view: "directory", archived: "active", q: "  a%_  ", limit: "1" });
    expect(requireAccess).toHaveBeenCalledExactlyOnceWith(actor.userId, "p");
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      select: { id: true, title: true, archived: true, updatedAt: true },
      where: { projectId: "p", archived: false, title: { contains: "a\\%\\_", mode: "insensitive" } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 2,
    });
    expect(page).toEqual({ items: [{ ...shows[0], updatedAt: updatedAt.toISOString() }], nextCursor: expect.any(String) });
  });

  it("拒绝跨账号、项目及查询条件的游标，仍先执行项目读取权限核验", async () => {
    const { service, findMany, requireAccess } = fixture();
    const filters = { limit: 1, q: "羊毛", archived: "active" };
    const { nextCursor: cursor } = await service.directory("owner", "p", filters);
    for (const [user, project, q, archived] of [
      ["other", "p", "羊毛", "active"], ["owner", "other", "羊毛", "active"],
      ["owner", "p", "丝缎", "active"], ["owner", "p", "羊毛", "archived"],
    ]) {
      await expect(service.directory(user ?? "", project ?? "", { cursor, q, archived })).rejects.toMatchObject({
        status: 400, response: { code: "INVALID_RUNWAY_DIRECTORY_CURSOR" },
      });
    }
    requireAccess.mockRejectedValueOnce(new Error("项目不可读"));
    await expect(service.directory("guest", "p", {})).rejects.toThrow("项目不可读");
    expect(findMany).toHaveBeenCalledOnce();
  });

  it.each([{ limit: 0 }, { limit: 101 }, { q: "布".repeat(121) }, { archived: "other" }, { cursor: "" }, { cursor: "invalid!" }])(
    "无效的范围或游标不会被解释为第一页：%o", async query => {
      const { service, findMany } = fixture();
      await expect(service.directory("owner", "p", query)).rejects.toMatchObject({ status: 400 });
      expect(findMany).not.toHaveBeenCalled();
    },
  );
});
