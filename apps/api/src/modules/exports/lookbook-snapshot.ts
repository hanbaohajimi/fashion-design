import type { Prisma } from "@fashion/db";
import { lookbookSnapshotSchema, readLookbookPalette, type LookbookSnapshotV1 } from "@fashion/shared";
import { ConflictException, NotFoundException } from "@nestjs/common";

interface SnapshotSource {
  collectionName: string;
  projectName: string;
  heroProjectId: string;
  palette: unknown;
  looks: Array<LookbookSnapshotV1["looks"][number] & { projectId: string }>;
}

export async function captureLookbook(tx: Prisma.TransactionClient, userId: string, projectId: string, collectionId: string) {
  // A single statement gives the title, palette and ordered image references the
  // same PostgreSQL snapshot, even if a designer saves while this export is admitted.
  const [source] = await tx.$queryRaw<SnapshotSource[]>`
    SELECT c.name AS "collectionName", p.name AS "projectName", hero.project_id AS "heroProjectId", dna.palette,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'assetId', asset.id, 'projectId', asset.project_id, 'url', asset.url,
               'ordinal', look.ordinal, 'garmentTypeLabel', look.garment_type_label
             ) ORDER BY look.ordinal)
             FROM collection_looks look JOIN design_assets asset ON asset.id = look.design_asset_id
             WHERE look.collection_id = c.id
           ), '[]'::jsonb) AS looks
    FROM collections c
    JOIN projects p ON p.id = c.project_id
    JOIN workspaces w ON w.id = p.ws_id
    JOIN design_assets hero ON hero.id = c.hero_asset_id
    LEFT JOIN collection_dna dna ON dna.collection_id = c.id
    WHERE c.id = ${collectionId} AND p.id = ${projectId} AND p.deleted_at IS NULL AND w.owner_id = ${userId}
  `;
  if (!source) throw new NotFoundException({ code: "EXPORT_COLLECTION_NOT_FOUND", message: "待导出的系列不存在" });
  if (source.heroProjectId !== projectId || source.looks.some(look => look.projectId !== projectId)) {
    throw new ConflictException({ code: "EXPORT_SOURCE_PROJECT_MISMATCH", message: "导出来源与项目不一致，请重新选择系列" });
  }
  if (!source.looks.length) throw new ConflictException({ code: "EXPORT_COLLECTION_EMPTY", message: "系列尚无可导出的款式" });
  const result = lookbookSnapshotSchema.safeParse({
    version: 1, projectId, collectionId, projectName: source.projectName, collectionName: source.collectionName,
    palette: readLookbookPalette(source.palette),
    looks: source.looks.map(({ assetId, url, ordinal, garmentTypeLabel }) => ({ assetId, url, ordinal, garmentTypeLabel })),
  });
  if (!result.success) throw new ConflictException({ code: "EXPORT_LOOKBOOK_INVALID", message: "系列资料不完整，请检查款图后重新导出" });
  return result.data;
}
