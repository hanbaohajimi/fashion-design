import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@fashion/db";
import type { CanvasDocumentView, CanvasSave } from "@fashion/shared";
import { sanitizeCanvasRecords, stripCanvasTransientDrafts } from "@fashion/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from "@nestjs/common";
import { ProjectAccessPolicy } from "../studio/project-access.policy";

export const CANVAS_DB = Symbol("CANVAS_DB");
export const canvasObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const canvasHash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const canvasJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
const materialTypes = new Set([
  "brief",
  "reference_text",
  "reference_image",
  "swatch",
  "sketch",
  "candidate",
  "fabric",
  "legacy",
  "media",
]);

function canvasRecords(snapshot: unknown): Record<string, unknown> {
  const root = canvasObject(snapshot);
  return canvasObject(canvasObject(root.document).store ?? root.store);
}

// Project archiving uses a normal row update. Hold the shared row lock until
// initialization or binding backfill commits, so it cannot write after archive.
async function lockActiveProject(tx: Prisma.TransactionClient, projectId: string) {
  const active = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects
    WHERE id = ${projectId} AND archived = false AND deleted_at IS NULL FOR SHARE`;
  return active.length > 0;
}

@Injectable()
export class CanvasService {
  constructor(
    @Inject(CANVAS_DB) readonly database: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
  ) {}

  async initialize(
    userId: string,
    projectId: string,
  ): Promise<CanvasDocumentView> {
    const permission = await this.access.require(userId, projectId);
    if (permission.capabilities.edit && !permission.archived) {
      await this.database.$transaction(async (tx) => {
        await this.lock(tx, projectId);
        if (!await lockActiveProject(tx, projectId)) return;
        await this.writable(userId, projectId, tx);
        await tx.canvasDocument.upsert({
          where: { projectId },
          create: { projectId, snapshot: {}, initializedFrom: "empty" },
          update: {},
        });
      });
    }
    return this.read(userId, projectId);
  }

  async read(userId: string, projectId: string): Promise<CanvasDocumentView> {
    return this.database.$transaction(async (tx) => {
      const permission = await this.access.require(userId, projectId, tx);
      await this.lock(tx, projectId);
      let canEdit = permission.capabilities.edit && !permission.archived;
      let document = await tx.canvasDocument.findUnique({
        where: { projectId },
      });
      const bindings = await tx.canvasObjectBinding.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        select: { shapeId: true, nodeId: true, removedAt: true },
      });
      if (document) {
        const represented = new Set(bindings.map((binding) => binding.nodeId));
        const occupied = new Set(bindings.map(binding => binding.shapeId));
        const nodes = await tx.workflowNode.findMany({
          where: { projectId, kind: "asset", type: { in: [...materialTypes] } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, payload: true },
        });
        const additions = nodes
          .filter((node) => canvasObject(node.payload).canvasPlacement !== "manual" && !represented.has(node.id))
          .map((node) => ({
            projectId,
            shapeId: `shape:canvas-${node.id}`,
            nodeId: node.id,
          }))
          // Forking a consumed material rebinds its existing shape. Keep both that placement
          // and its removal history rather than recreating the original material over it.
          .filter(binding => !occupied.has(binding.shapeId));
        if (additions.length) {
          if (canEdit) canEdit = await lockActiveProject(tx, projectId);
          if (canEdit) {
            await tx.canvasObjectBinding.createMany({ data: additions });
            document = await tx.canvasDocument.update({
              where: { projectId },
              data: { revision: { increment: 1 } },
            });
          }
          bindings.push(...additions.map(binding => ({ ...binding, removedAt: null })));
        }
      }
      return {
        projectId,
        revision: document?.revision ?? 0,
        formatVersion: document?.formatVersion ?? 1,
        snapshot: stripCanvasTransientDrafts(canvasObject(document?.snapshot)),
        initializedFrom: document?.initializedFrom ?? "uninitialized",
        bindings: bindings.map((binding) => ({
          shapeId: binding.shapeId,
          nodeId: binding.nodeId,
          removed: Boolean(binding.removedAt),
        })),
        canEdit,
      };
    });
  }

  async save(userId: string, projectId: string, input: CanvasSave) {
    await this.writable(userId, projectId);
    await this.database.$transaction(async (tx) => {
      await this.lock(tx, projectId);
      // Saving the snapshot may update the project's last edit time. Serialize
      // that write with archiving before checking the current permission.
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR NO KEY UPDATE`;
      await this.writable(userId, projectId, tx);
      const replay = await tx.canvasMutation.findUnique({
        where: {
          projectId_mutationId: { projectId, mutationId: input.mutationId },
        },
      });
      if (replay) {
        if (replay.requestHash !== canvasHash(input))
          throw new ConflictException("请求编号已用于其他白板操作");
        return;
      }
      const document = await tx.canvasDocument.findUnique({
        where: { projectId },
      });
      if (!document || document.revision !== input.baseRevision)
        throw new ConflictException({
          code: "CANVAS_REVISION_CONFLICT",
          message: "白板已更新，本地草稿仍保留，请重新载入后再保存",
        });
      const nodeIds = [
        ...new Set(input.bindings.map((binding) => binding.nodeId)),
      ];
      const nodes = await tx.workflowNode.findMany({
        where: { projectId, id: { in: nodeIds }, kind: "asset" },
        select: { id: true, type: true },
      });
      const requestHash = canvasHash(input);
      const cleaned = sanitizeCanvasRecords(input.snapshot, nodes, input.bindings);
      const removedShapes = new Set(cleaned.removedShapeIds);
      input = { ...input, snapshot: stripCanvasTransientDrafts(cleaned.snapshot), bindings: input.bindings.filter(binding => !removedShapes.has(binding.shapeId)) };
      const foundNodeIds = new Set(nodes.map(node => node.id));
      if (input.bindings.some(binding => !foundNodeIds.has(binding.nodeId)))
        throw new BadRequestException("白板引用包含未保存或不属于本项目的素材");
      const records = canvasRecords(input.snapshot);
      const creationIdsIn = (snapshot: unknown) => {
        return [...new Set(Object.values(canvasRecords(snapshot)).flatMap((value) => {
          const record = canvasObject(value);
          const props = canvasObject(record.props);
          return record.typeName === "shape" && record.type === "fashion-creation" && typeof props.creationId === "string" ? [props.creationId] : [];
        }))];
      };
      const beforeCreations = creationIdsIn(document.snapshot);
      const currentCreations = creationIdsIn(input.snapshot);
      const validCreations = await tx.canvasCreation.findMany({ where: { projectId, id: { in: currentCreations } }, select: { id: true } });
      if (validCreations.length !== currentCreations.length) throw new BadRequestException("创作节点不存在或不属于本项目");
      // Only a removal from a previously saved layout changes target visibility.
      // A target reserved concurrently by another operation is not deleted here.
      await tx.canvasCreation.updateMany({ where: { projectId, id: { in: beforeCreations.filter((id) => !currentCreations.includes(id)) } }, data: { removedAt: new Date() } });
      await tx.canvasCreation.updateMany({ where: { projectId, id: { in: currentCreations }, removedAt: { not: null } }, data: { removedAt: null } });
      const deferred = input.bindings.filter(binding => canvasObject(records[binding.shapeId]).typeName !== "shape");
      if (deferred.length) {
        // A command or worker result can reserve a placement before the editor
        // serializes its shape. An unchanged placement can round-trip meanwhile.
        const previousRecords = canvasRecords(document.snapshot);
        const persisted = await tx.canvasObjectBinding.findMany({
          where: { projectId, removedAt: null, shapeId: { in: deferred.map(binding => binding.shapeId) } },
          select: { shapeId: true, nodeId: true },
        });
        const boundNode = new Map(persisted.map(binding => [binding.shapeId, binding.nodeId]));
        if (deferred.some(binding => canvasObject(previousRecords[binding.shapeId]).typeName === "shape" ||
          boundNode.get(binding.shapeId) !== binding.nodeId))
          throw new BadRequestException("素材绑定缺少对应的白板对象");
      }
      await tx.canvasObjectBinding.updateMany({
        where: {
          projectId,
          removedAt: null,
          shapeId: { notIn: input.bindings.map((binding) => binding.shapeId) },
        },
        data: { removedAt: new Date() },
      });
      if (input.bindings.length) {
        await tx.$executeRaw`
          INSERT INTO canvas_object_bindings (project_id, shape_id, node_id)
          SELECT ${projectId}, b."shapeId", b."nodeId"
          FROM jsonb_to_recordset(${JSON.stringify(input.bindings)}::jsonb) AS b("shapeId" text, "nodeId" text)
          ON CONFLICT (project_id, shape_id) DO UPDATE
            SET node_id = EXCLUDED.node_id, removed_at = NULL
            WHERE canvas_object_bindings.node_id <> EXCLUDED.node_id
              OR canvas_object_bindings.removed_at IS NOT NULL`;
      }
      await tx.canvasDocument.update({
        where: { projectId },
        data: {
          snapshot: canvasJson(input.snapshot),
          revision: { increment: 1 },
        },
      });
      await tx.canvasMutation.create({
        data: {
          projectId,
          mutationId: input.mutationId,
          requestHash,
          kind: "layout",
          result: { revision: input.baseRevision + 1 },
        },
      });
    });
    return this.read(userId, projectId);
  }

  async writable(
    userId: string,
    projectId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const permission = await this.access.require(userId, projectId, tx);
    if (permission.archived)
      throw new ForbiddenException("项目已归档，请先恢复项目");
  }

  async writeIncrement<T>(
    userId: string, projectId: string,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { timeout: number },
  ): Promise<T> {
    return this.database.$transaction(async tx => {
      await this.lock(tx, projectId);
      await this.writable(userId, projectId, tx);
      const result = await write(tx);
      // Graph/creation writes and their edit-time triggers acquire the project row late.
      // Use the same order and hold it through commit, including writes without a trigger.
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR NO KEY UPDATE`;
      await this.writable(userId, projectId, tx);
      return result;
    }, options);
  }

  async lock(tx: Prisma.TransactionClient, projectId: string) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${projectId}), hashtext('canvas-document'))`;
  }
}
