import type { PrismaClient } from "@fashion/db";
import type { RunwayShowDirectoryPage } from "@fashion/shared";
import { BadRequestException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { z } from "zod";
import { readDirectoryCursor, writeDirectoryCursor } from "../directory-cursor";

const filters = z.strictObject({
  q: z.string().trim().max(120).default(""),
  archived: z.enum(["active", "archived", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().optional(),
});

export async function readRunwayDirectory(
  database: Pick<PrismaClient, "runwayShow">,
  userId: string,
  projectId: string,
  input: unknown,
): Promise<RunwayShowDirectoryPage> {
  const parsed = filters.safeParse(input);
  if (!parsed.success) throw new BadRequestException({ code: "INVALID_RUNWAY_DIRECTORY_QUERY", message: "服装秀目录查询参数无效。" });
  const { q, archived, limit, cursor } = parsed.data;
  const scope = createHash("sha256").update(JSON.stringify([userId, projectId, archived, q])).digest("hex");
  const after = readDirectoryCursor(cursor, scope, () => new BadRequestException({
    code: "INVALID_RUNWAY_DIRECTORY_CURSOR", message: "服装秀分页位置已失效，请重新读取作品目录。",
  }));
  const rows = await database.runwayShow.findMany({
    select: { id: true, title: true, archived: true, updatedAt: true },
    where: {
      projectId,
      ...(archived === "all" ? {} : { archived: archived === "archived" }),
      ...(q ? { title: { contains: q.replace(/[\\%_]/gu, character => `\\${character}`), mode: "insensitive" } } : {}),
      ...(after ? { OR: [
        { updatedAt: { lt: after.updatedAt } },
        { updatedAt: after.updatedAt, id: { lt: after.id } },
      ] } : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last
      ? writeDirectoryCursor(scope, last)
      : null,
  };
}
