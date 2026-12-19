import { Prisma, appendGenerationTerminalOutbox, ensureWorkflowNodeVersions, type PrismaClient } from "@fashion/db";
import { canvasMediaUrl, studioSlotSchema } from "@fashion/shared";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";

import {
  projectPageCursor,
  readProjectPageCursor,
  type CreateProjectInput,
  type ListProjectsInput,
  type UpdateProjectInput,
} from "./projects.schemas";

import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { studioAssetVisibility } from "../studio/studio-asset-visibility";
import { copyProjectCanvasMedia } from "../runway/project-canvas-media";
import { projectCopyContext, projectCopyName } from "./project-copy-metadata";

export const PROJECTS_DB = Symbol("PROJECTS_DB");

type ProjectsDatabase = Pick<
  PrismaClient,
  "$transaction" | "designAsset" | "project" | "workspace"
>;

interface ProjectRecord {
  readonly _count?: {
    readonly designAssets: number;
    readonly canvasCreations?: number;
  };
  readonly archived: boolean;
  readonly coverAssetId: string | null;
  readonly createdAt: Date;
  readonly deletedAt: Date | null;
  readonly id: string;
  readonly name: string;
  readonly designAssets?: readonly {
    readonly id: string;
  }[];
  readonly updatedAt: Date;
  readonly lastEditedAt?: Date;
  readonly canvasDocument?: { readonly objectCount: number } | null;
}

const projectSummary = {
  _count: { select: { designAssets: { where: studioAssetVisibility }, canvasCreations: true } },
  canvasDocument: { select: { objectCount: true } },
  designAssets: { where: studioAssetVisibility, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true }, take: 1 },
} satisfies Prisma.ProjectInclude;

const projectReceipt = {
  ...projectSummary,
  canvasDocument: { select: { objectCount: true, initializedFrom: true } },
} satisfies Prisma.ProjectInclude;

type ProjectOperation = "create" | "duplicate";

function fingerprintFor(operation: ProjectOperation, subject: string) {
  return createHash("sha256").update(JSON.stringify([1, operation, subject])).digest("hex");
}

function confirmProjectReplay(project: Prisma.ProjectGetPayload<{ include: typeof projectReceipt }>, operation: ProjectOperation, fingerprint: string) {
  if (project.deletedAt) {
    throw new ConflictException({ code: "IDEMPOTENCY_KEY_REUSED", message: "该请求编号已用于一个删除的项目" });
  }

  const origin = project.canvasDocument?.initializedFrom;
  const conflicts = project.requestFingerprint != null
    ? project.requestFingerprint !== fingerprint
    : operation === "create" ? origin === "project_copy" : origin === "empty";
  if (conflicts) {
    throw new ConflictException({ code: "IDEMPOTENCY_KEY_REUSED", message: "该请求编号已用于另一个项目操作" });
  }
  return project;
}

function toProjectResponse(project: ProjectRecord, covers: ReadonlyMap<string, string>) {
  const coverAssetId = covers.get(project.id) ?? project.designAssets?.[0]?.id ?? null;
  return {
    archived: project.archived,
    assetCount: project._count?.designAssets ?? 0,
    canvasObjectCount: project.canvasDocument?.objectCount ?? 0,
    creationCount: project._count?.canvasCreations ?? 0,
    coverAssetId,
    coverUrl: coverAssetId
      ? `/api/design-assets/${encodeURIComponent(coverAssetId)}/thumbnail`
      : null,
    createdAt: project.createdAt,
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt,
    lastEditedAt: project.lastEditedAt ?? project.updatedAt,
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(PROJECTS_DB) private readonly database: ProjectsDatabase,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy = new ProjectAccessPolicy(database),
  ) {}

  // A historical cover can be missing, internal, or no longer belong to this project.
  // Only explicit overrides need another read, shared by the entire page.
  private async confirmedCovers(projects: readonly ProjectRecord[]) {
    const coverKeys = projects.flatMap(project =>
      project.coverAssetId && project.coverAssetId !== project.designAssets?.[0]?.id
        ? [{ projectId: project.id, id: project.coverAssetId }]
        : [],
    );
    if (!coverKeys.length) return new Map<string, string>();
    const rows = await this.database.designAsset.findMany({
      where: { ...studioAssetVisibility, OR: coverKeys },
      select: { id: true, projectId: true },
    });
    return new Map(rows.map(row => [row.projectId, row.id]));
  }

  private async projectResponse(project: ProjectRecord) {
    return toProjectResponse(project, await this.confirmedCovers([project]));
  }

  async list(userId: string, input: ListProjectsInput) {
    const cursor = readProjectPageCursor(userId, input);
    const page = cursor?.page ?? input.page;
    const archived =
      input.archived === "all" ? undefined : input.archived === "archived";
    const where: Prisma.ProjectWhereInput = {
      ...this.access.readableWhere(userId),
      ...(archived === undefined ? {} : { archived }),
      ...(input.search
        ? {
            name: {
              contains: input.search.replace(/[\\%_]/gu, (value) => `\\${value}`),
              mode: "insensitive",
            },
          }
        : {}),
    };
    const statsProjectWhere: Prisma.ProjectWhereInput = {
      archived: false,
      ...this.access.readableWhere(userId),
    };
    const [projects, total, activeProjects, totalAssets, projectsWithAssets] =
      await Promise.all([
        this.database.project.findMany({
          include: projectSummary,
          where: cursor ? { AND: [where, { OR: [
            { lastEditedAt: { lt: cursor.lastEditedAt } },
            { lastEditedAt: cursor.lastEditedAt, id: { lt: cursor.id } },
          ] }] } : where,
          orderBy: [{ lastEditedAt: "desc" }, { id: "desc" }],
          ...(cursor ? {} : { skip: (page - 1) * input.limit }),
          take: input.limit + 1,
        }),
        this.database.project.count({ where }),
        this.database.project.count({ where: statsProjectWhere }),
        this.database.designAsset.count({
          where: { project: statsProjectWhere, ...studioAssetVisibility },
        }),
        this.database.project.count({
          where: {
            ...statsProjectWhere,
            designAssets: { some: studioAssetVisibility },
          },
        }),
      ]);

    const items = projects.slice(0, input.limit);
    const covers = await this.confirmedCovers(items);
    const hasMore = projects.length > input.limit;
    const last = items.at(-1);
    return {
      hasMore,
      nextCursor: hasMore && last ? projectPageCursor(userId, input, page + 1, last) : null,
      items: items.map(project => toProjectResponse(project, covers)),
      page,
      pageSize: input.limit,
      stats: {
        activeProjects,
        coverRate:
          activeProjects === 0
            ? 0
            : Math.round((projectsWithAssets / activeProjects) * 100),
        totalAssets,
      },
      total,
    };
  }

  async get(userId: string, projectId: string) {
    return this.projectResponse(await this.assertOwnership(userId, projectId));
  }

  async create(
    userId: string,
    input: CreateProjectInput,
    idempotencyKey: string,
  ) {
    const fingerprint = fingerprintFor("create", input.name);
    const workspace = await this.database.workspace.findFirst({
      where: { ownerId: userId },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });

    if (!workspace) {
      throw new NotFoundException({
        code: "WORKSPACE_NOT_FOUND",
        message: "未找到当前用户的工作区",
      });
    }

    const existing = await this.database.project.findFirst({
      include: projectReceipt,
      where: {
        idempotencyKey,
        wsId: workspace.id,
      },
    });

    if (existing) {
      return this.projectResponse(confirmProjectReplay(existing, "create", fingerprint));
    }

    try {
      const project = await this.database.project.create({
        include: projectSummary,
        data: {
          idempotencyKey,
          requestFingerprint: fingerprint,
          name: input.name,
          wsId: workspace.id,
          canvasDocument: { create: { snapshot: {}, initializedFrom: "empty" } },
        },
      });

      return this.projectResponse(project);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const duplicated = await this.database.project.findFirst({
          include: projectReceipt,
          where: {
            idempotencyKey,
            wsId: workspace.id,
          },
        });

        if (duplicated) {
          return this.projectResponse(confirmProjectReplay(duplicated, "create", fingerprint));
        }
      }

      throw error;
    }
  }

  async update(userId: string, projectId: string, input: UpdateProjectInput) {
    await this.access.require(userId, projectId);
    try {
      const project = await this.database.project.update({
        where: { ...this.access.readableWhere(userId), id: projectId },
        include: projectSummary,
        data: {
          ...(input.archived === undefined ? {} : { archived: input.archived }),
          ...(input.name === undefined ? {} : { name: input.name, lastEditedAt: new Date() }),
        },
      });
      return this.projectResponse(project);
    } catch (error) {
      // Deletion or an ownership change can win the race after the first check.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        await this.access.require(userId, projectId);
        throw new ConflictException({ code: "PROJECT_CHANGED", message: "项目状态已变化，请刷新后重试" });
      }
      throw error;
    }
  }

  async duplicate(userId: string, projectId: string, idempotencyKey: string) {
    const fingerprint = fingerprintFor("duplicate", projectId);
    try {
      const duplicated = await this.database.$transaction(async (transaction) => {
          const scope = await this.copyScope(userId, projectId, transaction);
          const existing = await transaction.project.findFirst({
            include: projectReceipt,
            where: { idempotencyKey, wsId: scope.wsId },
          });
          if (existing && (!scope.deletedAt || existing.requestFingerprint != null)) {
            return confirmProjectReplay(existing, "duplicate", fingerprint);
          }
          if (scope.deletedAt) throw new NotFoundException({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
          const source = await transaction.project.findUnique({
            where: { id: projectId },
            include: {
              canvasDocument: true,
              canvasBindings: true,
              canvasCreations: { include: { runs: true } },
              collections: { include: { dna: true, looks: true, similarities: true } },
              designAssets: { where: studioAssetVisibility },
              workflowGraph: { include: { nodes: true, edges: true } },
              designContext: true,
            },
          });
          if (!source || source.deletedAt) {
            throw new NotFoundException({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
          }
          const assetIdMap = new Map(
            source.designAssets.map((asset) => [asset.id, randomUUID()]),
          );
          const ids = new Map<string, string>(assetIdMap);
          for (const [previous, next] of assetIdMap) {
            ids.set(`source:${previous}`, `source:${next}`);
          }
          const creations = source.canvasCreations ?? [];
          for (const creation of creations) {
            const id = randomUUID();
            ids.set(creation.id, id);
            ids.set(`shape:creation-${creation.id}`, `shape:creation-${id}`);
            for (const run of creation.runs) ids.set(run.id, randomUUID());
          }
          for (const item of [...source.collections, ...(source.workflowGraph?.nodes ?? []), ...(source.workflowGraph?.edges ?? [])]) {
            if (item.id) ids.set(item.id, randomUUID());
          }
          const remappedCoverAssetId = source.coverAssetId
            ? (assetIdMap.get(source.coverAssetId) ?? null)
            : null;
          const project = await transaction.project.create({
            data: {
              coverAssetId: remappedCoverAssetId,
              idempotencyKey,
              requestFingerprint: fingerprint,
              name: projectCopyName(source.name),
              wsId: source.wsId,
              workflowAgentVersion: source.workflowAgentVersion,
            },
          });
          ids.set(source.id, project.id);
          const copiedMedia = await copyProjectCanvasMedia(transaction, source.id, project.id, source.workflowGraph?.nodes ?? []);
          if (source.designAssets.length > 0) {
            await transaction.designAsset.createMany({
              data: source.designAssets.map((asset) => {
                const id = requiredMappedId(assetIdMap, asset.id);
                return {
                  archivedAt: asset.archivedAt,
                  generationTaskId: null,
                  sourceFileId: asset.sourceFileId,
                  height: asset.height,
                  id,
                  operation: asset.operation,
                  parentAssetId: asset.parentAssetId
                    ? (assetIdMap.get(asset.parentAssetId) ?? null)
                    : null,
                  projectId: project.id,
                  restoredFromAssetId: asset.restoredFromAssetId
                    ? (assetIdMap.get(asset.restoredFromAssetId) ?? null)
                    : null,
                  rootAssetId: assetIdMap.get(asset.rootAssetId) ?? id,
                  seed: asset.seed,
                  thumbnailUrl: asset.thumbnailUrl,
                  url: asset.url,
                  width: asset.width,
                };
              }),
            });
          }
          for (const sourceCollection of source.collections) {
            const collectionId = requiredMappedId(ids, sourceCollection.id);
            await transaction.collection.create({
              data: {
                heroAssetId: requiredMappedId(
                  assetIdMap,
                  sourceCollection.heroAssetId,
                ),
                id: collectionId,
                name: sourceCollection.name,
                projectId: project.id,
                sourceGarmentTypeCode: sourceCollection.sourceGarmentTypeCode,
                sourceGarmentTypeLabel: sourceCollection.sourceGarmentTypeLabel,
              },
            });
            if (sourceCollection.dna) {
              const dna = sourceCollection.dna;
              await transaction.collectionDna.create({
                data: {
                  collectionId,
                  extractionStatus: dna.extractionStatus,
                  // Preserve the designer's edits without inheriting another project's extraction attempt.
                  extractionPhase: dna.extractionPhase === "manual" ? "manual" : null,
                  fabrics: dna.fabrics,
                  fabricsLocked: dna.fabricsLocked,
                  moodWords: dna.moodWords,
                  moodWordsLocked: dna.moodWordsLocked,
                  palette: dna.palette as Prisma.InputJsonValue,
                  paletteLocked: dna.paletteLocked,
                  referenceFileIds: dna.referenceFileIds,
                  signatureDetails: dna.signatureDetails,
                  silhouettes: dna.silhouettes,
                  silhouettesLocked: dna.silhouettesLocked,
                },
              });
            }
            if (sourceCollection.looks.length > 0) {
              await transaction.collectionLook.createMany({
                data: sourceCollection.looks.map((look) => ({
                  // A copy has its own assets and no job for the source analysis.
                  analysisStatus: !look.isHero && look.designAssetId !== sourceCollection.heroAssetId &&
                    (look.analysisStatus === "PENDING" || look.analysisStatus === "RUNNING") ? "FAILED" : look.analysisStatus,
                  collectionId,
                  designAssetId: requiredMappedId(
                    assetIdMap,
                    look.designAssetId,
                  ),
                  isHero: look.isHero,
                  garmentTypeCode: look.garmentTypeCode,
                  garmentTypeLabel: look.garmentTypeLabel,
                  ordinal: look.ordinal,
                  similarityScore: look.similarityScore,
                  slotKey: look.slotKey,
                  variationAxis: look.variationAxis,
                  warningIgnored: look.warningIgnored,
                })),
              });
            }
            if (sourceCollection.similarities.length > 0) {
              await transaction.collectionLookSimilarity.createMany({
                data: sourceCollection.similarities.map((similarity) => {
                  const pair: [string, string] = [
                    requiredMappedId(assetIdMap, similarity.leftAssetId),
                    requiredMappedId(assetIdMap, similarity.rightAssetId),
                  ];
                  const [leftAssetId, rightAssetId] = pair.sort();
                  return { collectionId, leftAssetId, rightAssetId, score: similarity.score };
                }),
              });
            }
          }
          const collectionIds = new Map(source.collections.map(collection => [collection.id, requiredMappedId(ids, collection.id)]));
          if (collectionIds.size) {
            await copyCurrentPlanningSlots(transaction, source.id, project.id, userId, collectionIds, assetIdMap);
          }
          const completedRunIds = new Set<string>();
          if (source.workflowGraph) {
            const sourceGraph = source.workflowGraph;
            const completedNodeIds = new Set<string>();
            for (const node of sourceGraph.nodes) {
              if (node.status !== "completed") continue;
              completedNodeIds.add(node.id);
              if (node.kind === "asset" && node.payload && typeof node.payload === "object" && !Array.isArray(node.payload)) {
                const runId = node.payload.canvasCreationRunId;
                if (typeof runId === "string") completedRunIds.add(runId);
              }
            }
            const nodesWithCompletedOutputs = new Set(sourceGraph.edges
              .filter(edge => completedNodeIds.has(edge.targetNodeId))
              .map(edge => edge.sourceNodeId));
            await transaction.workflowGraph.create({ data: { projectId: project.id } });
            const nodes = sourceGraph.nodes.map((node) => ({
              id: requiredMappedId(ids, node.id), projectId: project.id, kind: node.kind, title: node.title,
              type: node.type,
              payload: remapCopiedNodePayload(node, ids, project.id, copiedMedia),
              status: node.status === "completed" && (node.kind === "asset" || nodesWithCompletedOutputs.has(node.id)) ? "completed" : "ready",
              x: node.x, y: node.y,
            }));
            const edges = source.workflowGraph.edges.map((edge) => ({ id: requiredMappedId(ids, edge.id), projectId: project.id,
              sourceNodeId: requiredMappedId(ids, edge.sourceNodeId), targetNodeId: requiredMappedId(ids, edge.targetNodeId), sourcePort: edge.sourcePort, targetPort: edge.targetPort }));
            if (nodes.length) await transaction.workflowNode.createMany({ data: nodes });
            if (edges.length) await transaction.workflowEdge.createMany({ data: edges });
            await ensureWorkflowNodeVersions(transaction, project.id, 0, nodes, edges);
            await transaction.workflowNodeVersion.updateMany({ where: { projectId: project.id, baseline: true }, data: { origin: "project_copy" } });
          }
          // Copy durable drafts and finished results, without replaying source tasks or conversations.
          for (const creation of creations) {
            const creationId = requiredMappedId(ids, creation.id);
            const resource = creation.resource;
            const collectionId = resource && typeof resource === "object" && !Array.isArray(resource)
              && resource.kind === "collection" && typeof resource.id === "string" ? collectionIds.get(resource.id) : undefined;
            await transaction.canvasCreation.create({ data: {
              id: creationId, projectId: project.id, createdById: userId, title: creation.title,
              module: creation.module, draft: remapStructuredValue(creation.draft, ids, true) as Prisma.InputJsonValue,
              resource: collectionId ? { kind: "collection", id: collectionId } : Prisma.DbNull,
              position: creation.position === null ? Prisma.DbNull : creation.position as Prisma.InputJsonValue,
              currentResultNodeId: creation.currentResultNodeId ? ids.get(creation.currentResultNodeId) ?? null : null,
              removedAt: creation.removedAt, createdAt: creation.createdAt,
            } });
            const completed = creation.runs.filter(run => completedRunIds.has(run.id));
            if (completed.length) await transaction.canvasCreationRun.createMany({ data: completed.map(run => ({
              id: requiredMappedId(ids, run.id), projectId: project.id, creationId, actorId: userId,
              mutationId: randomUUID(), requestHash: run.requestHash, draftRevision: 0,
              draftSnapshot: remapStructuredValue(run.draftSnapshot, ids, true) as Prisma.InputJsonValue,
              command: {}, toolNodeId: run.toolNodeId ? ids.get(run.toolNodeId) ?? null : null,
              state: "manual", createdAt: run.createdAt,
            })) });
          }
          await transaction.canvasDocument.create({
            data: {
              projectId: project.id,
              snapshot: source.canvasDocument
                ? remapStructuredValue(source.canvasDocument.snapshot, ids, true) as Prisma.InputJsonValue
                : {},
              formatVersion: source.canvasDocument?.formatVersion ?? 1,
              initializedFrom: "project_copy",
            },
          });
          const bindings = source.canvasBindings.filter((binding) => ids.has(binding.nodeId)).map((binding) => ({
            projectId: project.id,
            shapeId: ids.get(binding.shapeId) ?? binding.shapeId,
            nodeId: requiredMappedId(ids, binding.nodeId),
            removedAt: binding.removedAt,
          }));
          if (bindings.length) await transaction.canvasObjectBinding.createMany({ data: bindings });
          if (source.designContext) {
            await transaction.projectDesignContext.create({
              data: { projectId: project.id, state: projectCopyContext(source.designContext.state) },
            });
          }
          return transaction.project.findUniqueOrThrow({
            where: { id: project.id },
            include: projectSummary,
          });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
      return this.projectResponse(duplicated);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2002" || error.code === "P2034")
      ) {
        const scope = await this.copyScope(userId, projectId);
        const concurrent = await this.database.project.findFirst({
          include: projectReceipt,
          where: { idempotencyKey, wsId: scope.wsId },
        });
        if (concurrent && (!scope.deletedAt || concurrent.requestFingerprint != null)) {
          return this.projectResponse(confirmProjectReplay(concurrent, "duplicate", fingerprint));
        }
      }
      throw error;
    }
  }

  private async copyScope(userId: string, projectId: string, transaction?: Pick<ProjectsDatabase, "project">) {
    const database = transaction ?? this.database;
    const scope = await database.project.findUnique({
      where: { id: projectId, workspace: { ownerId: userId } },
      select: { wsId: true, deletedAt: true },
    });
    if (scope) return scope;
    // Preserve the normal 403/404 distinction, including for a deleted project.
    await this.access.require(userId, projectId, transaction);
    throw new NotFoundException({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
  }

  async remove(userId: string, projectId: string): Promise<void> {
    const project = await this.assertOwnership(userId, projectId, true);

    if (project.deletedAt) {
      return;
    }

    await this.database.$transaction(async (tx) => {
      const deletedAt = new Date();
      // Updating the project row serializes deletion with generation admission's
      // project share lock. Once deleted, no new task can be admitted.
      const deleted = await tx.project.updateMany({
        where: { id: projectId, deletedAt: null, workspace: { ownerId: userId } },
        data: { deletedAt },
      });
      if (!deleted.count) {
        await this.assertOwnership(userId, projectId, true, tx);
        return;
      }
      const canceled = await tx.generationTask.updateManyAndReturn({
        where: { projectId, status: { in: ["QUEUED", "RUNNING"] } },
        data: {
          canceledAt: deletedAt,
          completedAt: deletedAt,
          errorCode: null,
          errorMessage: null,
          status: "CANCELED",
        },
        select: { id: true },
      });
      for (const task of canceled) {
        await appendGenerationTerminalOutbox(tx, { taskId: task.id, status: "CANCELED" });
      }

      // Keep the same lock order as the Runway worker: project, command, run.
      const activeRuns = { projectId, status: { in: ["QUEUED", "RUNNING", "WAITING_INPUT"] } };
      await tx.runwayCommand.updateMany({
        where: { run: activeRuns, status: { in: ["QUEUED", "RUNNING"] } },
        data: { status: "CANCELED", completedAt: deletedAt, leaseOwner: null, leaseUntil: null, errorCode: "PROJECT_DELETED" },
      });
      const canceledRuns = await tx.runwayRun.updateManyAndReturn({
        where: activeRuns,
        data: {
          cancelRequestedAt: deletedAt,
          eventSequence: { increment: 1 },
          finishedAt: deletedAt,
          pendingInput: Prisma.DbNull,
          status: "CANCELED",
          version: { increment: 1 },
        },
        select: { id: true, stage: true, eventSequence: true },
      });
      if (canceledRuns.length > 0) {
        await tx.runwayEvent.createMany({
          data: canceledRuns.map((run) => ({
            runId: run.id,
            sequence: run.eventSequence,
            type: "state",
            data: { status: "CANCELED", stage: run.stage, pendingInput: null, reason: "PROJECT_DELETED" },
          })),
        });
      }
    });
  }

  private async assertOwnership(
    userId: string,
    projectId: string,
    allowDeleted = false,
    transaction?: Pick<ProjectsDatabase, "project">,
  ) {
    const database = transaction ?? this.database;
    const project = await database.project.findUnique({
      where: { id: projectId },
      include: {
        ...projectSummary,
        workspace: {
          select: { ownerId: true },
        },
      },
    });

    if (!project) {
      throw new NotFoundException({
        code: "PROJECT_NOT_FOUND",
        message: "项目不存在",
      });
    }

    if (!(allowDeleted && project.deletedAt && project.workspace.ownerId === userId)) {
      if (transaction) await this.access.require(userId, projectId, transaction);
      else await this.access.require(userId, projectId);
    }

    if (project.deletedAt && !allowDeleted) {
      throw new NotFoundException({
        code: "PROJECT_NOT_FOUND",
        message: "项目不存在",
      });
    }

    return project;
  }
}

async function copyCurrentPlanningSlots(
  transaction: Prisma.TransactionClient,
  sourceId: string,
  projectId: string,
  userId: string,
  collections: ReadonlyMap<string, string>,
  assets: ReadonlyMap<string, string>,
) {
  const rows = await transaction.$queryRaw<{ revision: number; payload: Prisma.JsonValue; createdAt: Date }[]>`
    SELECT DISTINCT ON (document_id) revision, payload, created_at AS "createdAt"
    FROM studio_documents
    WHERE project_id = ${sourceId} AND type = 'COLLECTION_SLOT'
    ORDER BY document_id, revision DESC
  `;
  // The summary uses documentId to break ties between slots saved in the same millisecond.
  const documentIds = rows.map(() => randomUUID()).sort();
  const data = rows.flatMap(({ revision, payload, createdAt }, index): Prisma.StudioDocumentCreateManyInput[] => {
    const parsed = studioSlotSchema.safeParse(payload);
    if (!parsed.success) return [];
    const { collectionId: originalCollectionId, assetId: originalAssetId, status, ...slot } = parsed.data;
    const collectionId = collections.get(originalCollectionId);
    if (!collectionId) return [];
    const assetId = originalAssetId ? assets.get(originalAssetId) : undefined;
    return [{
      documentId: documentIds[index] ?? randomUUID(), projectId, ownerId: userId, createdById: userId, collectionId, type: "COLLECTION_SLOT",
      revision, createdAt,
      payload: { ...slot, collectionId, status: status === "DONE" && !assetId ? "REVIEW" : status, ...(assetId ? { assetId } : {}) },
    }];
  });
  if (data.length) await transaction.studioDocument.createMany({ data });
}

function requiredMappedId(
  idMap: ReadonlyMap<string, string>,
  sourceId: string,
): string {
  const mapped = idMap.get(sourceId);
  if (!mapped) {
    throw new Error(`项目复制缺少资产映射: ${sourceId}`);
  }
  return mapped;
}

function remapStructuredValue(
  value: unknown,
  idMap: ReadonlyMap<string, string>,
  stripRuntime = false,
): unknown {
  if (typeof value === "string") {
    if (idMap.has(value)) return idMap.get(value);
    return value.replace(/(\/api\/(?:design-assets|projects|collections|board-elements)\/)([^/?#]+)/gu, (match, prefix: string, id: string) => {
      let decoded: string;
      try {
        decoded = decodeURIComponent(id);
      } catch {
        return match;
      }
      const mapped = idMap.get(decoded);
      return mapped ? `${prefix}${encodeURIComponent(mapped)}` : match;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapStructuredValue(item, idMap, stripRuntime));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => !stripRuntime || !["generationTaskId", "attemptId", "executionId", "proposalId", "conversationId", "nodeVersionId", "forkedFromNodeVersionId", "error", "errorCode", "errorMessage"].includes(key)).map(([key, item]) => [
        idMap.get(key) ?? key,
        typeof item === "string" && ["text", "prompt", "negativePrompt", "summary", "description", "sourceQuote", "rationale"].includes(key) ? item : remapStructuredValue(item, idMap, stripRuntime),
      ]),
    );
  }
  return value;
}

function remapCopiedNodePayload(
  node: { type: string; payload: Prisma.JsonValue },
  ids: ReadonlyMap<string, string>,
  projectId: string,
  copiedMedia: ReadonlySet<string>,
): Prisma.InputJsonValue {
  const payload = remapStructuredValue(node.payload, ids, true) as Prisma.InputJsonValue;
  if (node.type !== "media" || !payload || typeof payload !== "object" || Array.isArray(payload) || !("mediaId" in payload)) {
    return payload;
  }
  const { mediaId } = payload;
  if (typeof mediaId !== "string" || "fileAssetId" in payload || !copiedMedia.has(mediaId)) return payload;
  const result = { ...payload, copied: true, mediaUrl: canvasMediaUrl(projectId, mediaId) };
  return Object.fromEntries(Object.entries(result).filter(([key]) => key !== "runId" && key !== "showId"));
}
