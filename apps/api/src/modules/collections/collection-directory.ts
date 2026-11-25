import type { PrismaClient } from "@fashion/db";
import type { CollectionDirectoryPage } from "@fashion/shared";
import { BadRequestException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { z } from "zod";
import { readDirectoryCursor, writeDirectoryCursor } from "../directory-cursor";

const filters = z.strictObject({
  q: z.string().trim().max(120).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().optional(),
});

export async function readCollectionDirectory(db: Pick<PrismaClient, "collection">, userId: string, projectId: string, input: unknown): Promise<CollectionDirectoryPage> {
  const parsed = filters.safeParse(input);
  if (!parsed.success) throw new BadRequestException({ code: "INVALID_COLLECTION_DIRECTORY_QUERY", message: "系列查询条件无效。" });
  const { q, limit, cursor } = parsed.data;
  const scope = createHash("sha256").update(JSON.stringify(["collections", userId, projectId, q])).digest("hex");
  const after = readDirectoryCursor(cursor, scope, () => new BadRequestException({
    code: "INVALID_COLLECTION_DIRECTORY_CURSOR", message: "系列分页位置已失效，请重新读取。",
  }));
  const term = { contains: q.replace(/[\\%_]/gu, char => `\\${char}`), mode: "insensitive" as const };
  const rows = await db.collection.findMany({
    where: { projectId, AND: [
      ...(q ? [{ OR: [{ name: term }, { sourceGarmentTypeLabel: term }] }] : []),
      ...(after ? [{ OR: [{ updatedAt: { lt: after.updatedAt } }, { updatedAt: after.updatedAt, id: { lt: after.id } }] }] : []),
    ] },
    select: { id: true, name: true, heroAssetId: true, sourceGarmentTypeLabel: true, updatedAt: true,
      heroAsset: { select: { thumbnailUrl: true } }, _count: { select: { looks: true } } },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit + 1,
  });
  const items = rows.slice(0, limit).map(row => ({
    id: row.id, name: row.name, heroAssetId: row.heroAssetId,
    previewUrl: `/api/design-assets/${encodeURIComponent(row.heroAssetId)}/${row.heroAsset.thumbnailUrl ? "thumbnail" : "content"}`,
    garmentTypeLabel: row.sourceGarmentTypeLabel, lookCount: row._count.looks, updatedAt: row.updatedAt.toISOString(),
  }));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? writeDirectoryCursor(scope, last) : null };
}
