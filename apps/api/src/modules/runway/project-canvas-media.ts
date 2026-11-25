import type { Prisma, PrismaClient } from "@fashion/db";
import { canvasMediaPayloadSchema, canvasMediaUrl } from "@fashion/shared";

const snapshotFields = {
  id: true, kind: true, objectKey: true, mimeType: true, originalName: true,
  sizeBytes: true, width: true, height: true, durationMs: true, createdAt: true,
} as const;

type SnapshotMedia = Prisma.ProjectMediaSnapshotGetPayload<{ select: typeof snapshotFields }>;
type ReadDatabase = Pick<PrismaClient, "projectMediaSnapshot" | "runwayMedia">;
type ProjectCanvasMedia = SnapshotMedia & { origin: { runId: string; showId: string; title: string } | null };

function mediaIsInput(source: unknown): boolean {
  return Boolean(source && typeof source === "object" && "input" in source && source.input === true);
}

function playable(media: SnapshotMedia): boolean {
  return media.sizeBytes > 0 && Boolean(media.objectKey) && /^(video|audio)\//u.test(media.mimeType);
}

export async function copyProjectCanvasMedia(
  transaction: Prisma.TransactionClient,
  sourceProjectId: string,
  targetProjectId: string,
  nodes: readonly { type: string; payload: unknown }[],
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.type !== "media") continue;
    const parsed = canvasMediaPayloadSchema.safeParse(node.payload);
    if (!parsed.success || parsed.data.fileAssetId) continue;
    const { mediaId, mediaUrl } = parsed.data;
    if (mediaUrl === canvasMediaUrl(sourceProjectId, mediaId)) ids.add(mediaId);
  }
  if (ids.size === 0) return ids;
  const [generated, copied] = await Promise.all([
    transaction.runwayMedia.findMany({
      where: { projectId: sourceProjectId, id: { in: [...ids] } },
      select: { ...snapshotFields, source: true },
    }),
    transaction.projectMediaSnapshot.findMany({
      where: { projectId: sourceProjectId, id: { in: [...ids] } },
      select: snapshotFields,
    }),
  ]);
  const rows = new Map(copied.filter(playable).map(media => [media.id, media]));
  for (const { source, ...media } of generated) {
    if (playable(media) && !mediaIsInput(source)) rows.set(media.id, media);
  }
  if (rows.size > 0) {
    await transaction.projectMediaSnapshot.createMany({
      data: Array.from(rows.values(), media => ({ ...media, projectId: targetProjectId })),
    });
  }
  return new Set(rows.keys());
}

/** Query only a snapshot explicitly held by this project. */
export function findProjectMediaSnapshot(database: Pick<ReadDatabase, "projectMediaSnapshot">, projectId: string, id: string): Promise<SnapshotMedia | null> {
  return database.projectMediaSnapshot.findUnique({ where: { projectId_id: { projectId, id } }, select: snapshotFields });
}

/** Replacing a canvas placement can use either an owned result or a saved copy. */
export async function findProjectCanvasMedia(database: ReadDatabase, projectId: string, id: string): Promise<ProjectCanvasMedia | null> {
  const generated = await database.runwayMedia.findFirst({
    where: { projectId, id },
    select: { ...snapshotFields, runId: true, source: true, run: { select: { showId: true, show: { select: { title: true } } } } },
  });
  if (generated) {
    if (!playable(generated) || mediaIsInput(generated.source)) return null;
    return { ...generated, origin: { runId: generated.runId, showId: generated.run.showId, title: generated.run.show.title } };
  }
  const snapshot = await findProjectMediaSnapshot(database, projectId, id);
  return snapshot && playable(snapshot) ? { ...snapshot, origin: null } : null;
}

export async function projectCopiedMediaPayloads(database: Pick<ReadDatabase, "projectMediaSnapshot">, projectId: string,
  nodes: readonly { id: string; type: string; payload: Prisma.JsonValue }[],
): Promise<ReadonlyMap<string, Prisma.JsonObject>> {
  // Legacy copies retain the original run/show metadata in their history.
  // Project only the independently authorized snapshot into current views.
  const candidates = nodes.flatMap(node => {
    if (node.type !== "media") return [];
    const parsed = canvasMediaPayloadSchema.safeParse(node.payload);
    if (!parsed.success || parsed.data.fileAssetId || parsed.data.copied
      || parsed.data.mediaUrl !== canvasMediaUrl(projectId, parsed.data.mediaId)) return [];
    return [{ nodeId: node.id, payload: parsed.data }];
  });
  if (!candidates.length) return new Map();
  const snapshots = await database.projectMediaSnapshot.findMany({
    where: { projectId, id: { in: [...new Set(candidates.map(candidate => candidate.payload.mediaId))] } },
    select: { id: true, mimeType: true, width: true, height: true, durationMs: true },
  });
  const byId = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));
  const result = new Map<string, Prisma.JsonObject>();
  for (const { nodeId, payload } of candidates) {
    const snapshot = byId.get(payload.mediaId);
    if (!snapshot || payload.mimeType !== snapshot.mimeType
      || payload.mediaKind !== (snapshot.mimeType.startsWith("video/") ? "video" : "audio")
      || payload.width !== snapshot.width || payload.height !== snapshot.height || payload.durationMs !== snapshot.durationMs) continue;
    const metadata = Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "runId" && key !== "showId"));
    result.set(nodeId, { ...metadata, copied: true });
  }
  return result;
}
