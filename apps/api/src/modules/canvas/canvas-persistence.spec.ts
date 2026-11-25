import type { PrismaClient } from "@fashion/db";
import { expect, it, vi } from "vitest";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { CanvasCreationsService } from "../workflow-runtime/canvas-creations.service";
import { CanvasService } from "./canvas.service";

const permission = (archived: boolean) => ({
  id: "project", wsId: "workspace", archived, deletedAt: null, workspace: { ownerId: "owner" },
});

it.each([{ state: "有效", removedAt: null }, { state: "已移除", removedAt: new Date(0) }])(
  "读取分叉的$state 默认摆放时不会把旧素材补写到已占用的位置", async ({ removedAt }) => {
  const binding = { shapeId: "shape:canvas-original", nodeId: "fork", removedAt };
  const db = {
    $transaction: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ id: "project" }]),
    project: { findUnique: vi.fn().mockResolvedValue(permission(false)) },
    canvasDocument: { findUnique: vi.fn().mockResolvedValue({ revision: 5, snapshot: {}, formatVersion: 1, initializedFrom: "empty" }), update: vi.fn() },
    canvasObjectBinding: { findMany: vi.fn().mockResolvedValue([binding]), createMany: vi.fn(async ({ data }: { data: { shapeId: string }[] }) => {
      if (data.some(item => item.shapeId === binding.shapeId)) throw new Error("duplicate project/shape primary key");
      return { count: data.length };
    }) },
    workflowNode: { findMany: vi.fn().mockResolvedValue([{ id: "original", payload: {} }, { id: "fork", payload: { sourceNodeId: "original" } }]) },
  };
  db.$transaction.mockImplementation(callback => callback(db));
  const canvas = new CanvasService(db as unknown as PrismaClient, new ProjectAccessPolicy(db as never));
  await expect(canvas.read("owner", "project")).resolves.toMatchObject({
    revision: 5, bindings: [{ shapeId: binding.shapeId, nodeId: "fork", removed: !!removedAt }],
  });
  expect(db.canvasObjectBinding.createMany).not.toHaveBeenCalled();
});

it.each(["waiting", "editing"])("创作节点增量保存遇到项目归档会回滚修改与回执：%s", async when => {
  let archived = false, committed = false;
  const db = {
    $transaction: vi.fn(), $queryRaw: vi.fn().mockResolvedValue([{ id: "project" }]),
    project: { findUnique: vi.fn(async () => permission(archived)) },
    canvasMutation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    canvasCreation: { findFirst: vi.fn().mockResolvedValue({ id: "creation", module: "image", revision: 3 }), update: vi.fn() },
  };
  db.$transaction.mockImplementation(async callback => { await callback(db); committed = true; });
  const access = new ProjectAccessPolicy(db as never);
  const canvas = new CanvasService(db as unknown as PrismaClient, access);
  vi.spyOn(canvas, "lock").mockImplementation(async () => { if (when === "waiting") archived = true; });
  const creations = new CanvasCreationsService(canvas, {} as never, {} as never, access);
  vi.spyOn(creations, "read").mockResolvedValue({} as never);
  await expect(creations.update("owner", "project", "creation", {
    mutationId: crypto.randomUUID(), expectedRevision: 3, title: "新的创作标题",
  }, async () => { if (when === "editing") archived = true; })).rejects.toMatchObject({ status: 403 });
  expect(committed).toBe(false);
});
