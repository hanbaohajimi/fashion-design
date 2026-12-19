import type { Prisma } from "@fashion/db";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { studioAssetVisibility } from "../studio/studio-asset-visibility";

const documentFields = { snapshot: true, formatVersion: true } as const;
const bindingFields = { shapeId: true, nodeId: true, removedAt: true } as const;
const creationFields = (projectId: string) => ({
  id: true, title: true, module: true, draft: true, position: true, resource: true,
  currentResultNodeId: true, removedAt: true, createdAt: true,
  runs: {
    where: { projectId },
    select: { id: true, requestHash: true, draftSnapshot: true, toolNodeId: true, createdAt: true },
  },
} as const);

type CopySource = Prisma.ProjectGetPayload<{ include: {
  designAssets: true;
  canvasDocument: { select: typeof documentFields };
  canvasBindings: { select: typeof bindingFields };
  canvasCreations: { select: ReturnType<typeof creationFields> };
  collections: { include: { dna: true } };
  workflowGraph: { select: { nodes: true; edges: true } };
  designContext: { select: { state: true } };
} }> & {
  looks: Prisma.CollectionLookGetPayload<true>[];
  similarities: Prisma.CollectionLookSimilarityGetPayload<true>[];
  internalAssetIds: Set<string>;
};

/** All reads share the caller's RepeatableRead snapshot and one PostgreSQL connection. */
export async function readProjectCopySource(tx: Prisma.TransactionClient, projectId: string): Promise<CopySource> {
  // A single deep include dispatches sibling queries concurrently on that connection.
  // Read one relation at a time, omitting task commands, errors and conversation data.
  const project = await tx.project.findUnique({
    where: { id: projectId },
    include: { designAssets: { where: studioAssetVisibility } },
  });
  if (!project || project.deletedAt) {
    throw new NotFoundException({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
  }
  const where = { projectId };
  const canvasDocument = await tx.canvasDocument.findUnique({ where, select: documentFields });
  const canvasBindings = await tx.canvasObjectBinding.findMany({ where, select: bindingFields });
  const canvasCreations = await tx.canvasCreation.findMany({ where, select: creationFields(projectId) });
  const collections = await tx.collection.findMany({ where, include: { dna: true } });
  const collectionWhere = { collection: { projectId } };
  const looks = collections.length ? await tx.collectionLook.findMany({ where: collectionWhere }) : [];
  const similarities = collections.length ? await tx.collectionLookSimilarity.findMany({ where: collectionWhere }) : [];
  const graph = await tx.workflowGraph.findUnique({ where, select: { nodes: true } });
  const workflowGraph = graph ? { nodes: graph.nodes, edges: await tx.workflowEdge.findMany({ where }) } : null;
  const designContext = await tx.projectDesignContext.findUnique({ where, select: { state: true } });
  // Legacy collections and canvas nodes can still depend on a hidden intermediate.
  // Keep only referenced inputs, and never turn an ID from another project into a local asset.
  const dependencies = new Set(collections.map(row => row.heroAssetId));
  for (const look of looks) dependencies.add(look.designAssetId);
  for (const { kind, payload } of graph?.nodes ?? []) {
    if (kind === "asset" && payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.assetId === "string") {
      dependencies.add(payload.assetId);
    }
  }
  for (const asset of project.designAssets) dependencies.delete(asset.id);
  const internalAssets = dependencies.size
    ? await tx.designAsset.findMany({ where: { projectId, id: { in: [...dependencies] } } })
    : [];
  const internalAssetIds = new Set(internalAssets.map(asset => asset.id));
  return {
    ...project, designAssets: [...project.designAssets, ...internalAssets], internalAssetIds,
    canvasDocument, canvasBindings, canvasCreations, collections, looks, similarities, workflowGraph, designContext,
  };
}

export function requiredMappedId(idMap: ReadonlyMap<string, string>, sourceId: string): string {
  const mapped = idMap.get(sourceId);
  if (!mapped) {
    throw new ConflictException({ code: "PROJECT_COPY_REFERENCE_UNAVAILABLE", message: "项目引用的素材不可用，请核对后再复制" });
  }
  return mapped;
}

export async function copyProjectCollections(
  tx: Prisma.TransactionClient,
  source: Pick<CopySource, "collections" | "looks" | "similarities">,
  projectId: string,
  collectionIds: ReadonlyMap<string, string>,
  assetIds: ReadonlyMap<string, string>,
) {
  const collectionId = (id: string) => requiredMappedId(collectionIds, id);
  const assetId = (id: string) => requiredMappedId(assetIds, id);
  const heroes = new Map(source.collections.map(row => [row.id, row.heroAssetId]));
  await tx.collection.createMany({
    data: source.collections.map(row => ({
      id: collectionId(row.id), projectId, heroAssetId: assetId(row.heroAssetId), name: row.name,
      sourceGarmentTypeCode: row.sourceGarmentTypeCode, sourceGarmentTypeLabel: row.sourceGarmentTypeLabel,
    })),
  });

  const dnaRows = source.collections.flatMap(({ id, dna }) => dna ? [{
    collectionId: collectionId(id),
    extractionStatus: dna.extractionStatus,
    // A manual edit belongs to the document. The extraction attempt belongs to the source.
    extractionPhase: dna.extractionPhase === "manual" ? "manual" : null,
    fabrics: dna.fabrics, fabricsLocked: dna.fabricsLocked,
    moodWords: dna.moodWords, moodWordsLocked: dna.moodWordsLocked,
    palette: dna.palette as Prisma.InputJsonValue, paletteLocked: dna.paletteLocked,
    referenceFileIds: dna.referenceFileIds, signatureDetails: dna.signatureDetails,
    silhouettes: dna.silhouettes, silhouettesLocked: dna.silhouettesLocked,
  }] : []);
  if (dnaRows.length) await tx.collectionDna.createMany({ data: dnaRows });
  if (source.looks.length) await tx.collectionLook.createMany({
    data: source.looks.map(look => ({
      // No source analysis job can finish in the new project. Allow an explicit retry.
      analysisStatus: !look.isHero && look.designAssetId !== heroes.get(look.collectionId) &&
        (look.analysisStatus === "PENDING" || look.analysisStatus === "RUNNING") ? "FAILED" : look.analysisStatus,
      collectionId: collectionId(look.collectionId), designAssetId: assetId(look.designAssetId),
      isHero: look.isHero, garmentTypeCode: look.garmentTypeCode, garmentTypeLabel: look.garmentTypeLabel,
      ordinal: look.ordinal, similarityScore: look.similarityScore, slotKey: look.slotKey,
      variationAxis: look.variationAxis, warningIgnored: look.warningIgnored,
    })),
  });
  if (source.similarities.length) await tx.collectionLookSimilarity.createMany({
    data: source.similarities.map(row => {
      const pair: [string, string] = [assetId(row.leftAssetId), assetId(row.rightAssetId)];
      const [leftAssetId, rightAssetId] = pair.sort();
      return { collectionId: collectionId(row.collectionId), leftAssetId, rightAssetId, score: row.score };
    }),
  });
}
