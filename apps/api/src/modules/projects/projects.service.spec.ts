import { Prisma } from "@fashion/db";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import { ProjectsService } from "./projects.service";
import { listProjectsSchema, projectPageCursor } from "./projects.schemas";
import { studioAssetVisibility } from "../studio/studio-asset-visibility";

const now = new Date("2026-07-27T08:00:00.000Z");

function projectFixture(overrides: Record<string, unknown> = {}) {
  return {
    archived: false,
    coverAssetId: null,
    createdAt: now,
    deletedAt: null,
    id: "project-a",
    idempotencyKey: "idempotency-a",
    name: "春季系列",
    updatedAt: now,
    wsId: "workspace-a",
    ...overrides,
  };
}

describe("ProjectsService ownership and soft deletion", () => {
  it("分页边界绑定账号、筛选和每页数量，失效时不会读取项目", async () => {
    const database = { project: { findMany: vi.fn() } };
    const service = new ProjectsService(database as never);
    const initial = listProjectsSchema.parse({ archived: "active", search: "夹克", limit: 20 });
    const cursor = projectPageCursor("owner", initial, 2, { id: "edge", lastEditedAt: now });
    const cases = [
      { user: "different-owner", query: { ...initial, cursor } },
      { user: "owner", query: { ...initial, cursor, search: "西服" } },
      { user: "owner", query: { ...initial, cursor, limit: 10 } },
      { user: "owner", query: { ...initial, cursor, archived: "archived" as const } },
      { user: "owner", query: { ...initial, cursor: "not-a-cursor" } },
      { user: "owner", query: { ...initial, cursor: "" } },
    ];
    for (const { user, query } of cases) {
      await expect(service.list(user, query)).rejects.toMatchObject({ status: 400, response: { code: "INVALID_PROJECT_CURSOR" } });
    }
    expect(database.project.findMany).not.toHaveBeenCalled();
  });

  it("returns the real design asset count and falls back to the latest asset as cover", async () => {
    const database = {
      designAsset: { count: vi.fn().mockResolvedValue(3) },
      project: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([
          {
            ...projectFixture(),
            _count: { designAssets: 3 },
            designAssets: [{ id: "asset-latest" }],
          },
        ]),
      },
      workspace: {},
    };
    const service = new ProjectsService(database as never);

    await expect(
      service.list("user-a", {
        archived: "active",
        limit: 50,
        page: 1,
        search: "",
      }),
    ).resolves.toMatchObject({
      items: [
        {
          assetCount: 3,
          coverAssetId: "asset-latest",
          coverUrl: "/api/design-assets/asset-latest/thumbnail",
        },
      ],
    });
    expect(database.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          _count: { select: { designAssets: { where: studioAssetVisibility }, canvasCreations: true } },
          canvasDocument: { select: { objectCount: true } },
          designAssets: {
            where: studioAssetVisibility,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true },
            take: 1,
          },
        },
      }),
    );
  });

  it("单页只需一次查询核对指定封面，失效时回退到最新可见作品", async () => {
    const database = {
      designAsset: {
        count: vi.fn().mockResolvedValue(3),
        findMany: vi.fn().mockResolvedValue([{ id: "selected", projectId: "a" }]),
      },
      project: {
        count: vi.fn().mockResolvedValue(3),
        findMany: vi.fn().mockResolvedValue([
          projectFixture({ id: "a", coverAssetId: "selected", designAssets: [{ id: "latest-a" }] }),
          projectFixture({ id: "b", coverAssetId: "selected", designAssets: [{ id: "latest-b" }] }),
          projectFixture({ id: "c", coverAssetId: "internal", designAssets: [] }),
        ]),
      },
    };
    const result = await new ProjectsService(database as never).list("owner", listProjectsSchema.parse({}));
    expect(result.items.map(item => item.coverAssetId)).toEqual(["selected", "latest-b", null]);
    expect(database.designAsset.findMany).toHaveBeenCalledTimes(1);
    expect(database.designAsset.findMany).toHaveBeenCalledWith({
      where: { ...studioAssetVisibility, OR: [
        { id: "selected", projectId: "a" }, { id: "selected", projectId: "b" }, { id: "internal", projectId: "c" },
      ] },
      select: { id: true, projectId: true },
    });
  });

  it("returns an owned project detail for the board header", async () => {
    const database = {
      designAsset: { count: vi.fn().mockResolvedValue(0) },
      project: {
        findUnique: vi.fn().mockResolvedValue({
          ...projectFixture(),
          workspace: { ownerId: "user-a" },
        }),
      },
      workspace: {},
    };
    const service = new ProjectsService(database as never);

    await expect(service.get("user-a", "project-a")).resolves.toMatchObject({
      id: "project-a",
      name: "春季系列",
    });
  });

  it("returns 403 when user A tries to update user B's project", async () => {
    const database = {
      project: {
        findUnique: vi.fn().mockResolvedValue({
          ...projectFixture({ id: "project-b", wsId: "workspace-b" }),
          workspace: { ownerId: "user-b" },
        }),
        update: vi.fn(),
      },
      workspace: {},
    };
    const service = new ProjectsService(database as never);

    const result = service.update("user-a", "project-b", {
      name: "越权重命名",
    });

    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    await expect(result).rejects.toMatchObject({
      response: {
        code: "PROJECT_FORBIDDEN",
      },
      status: 403,
    });
    expect(database.project.update).not.toHaveBeenCalled();
  });

  it("soft-deletes a project and excludes it from later lists", async () => {
    const storedProject = projectFixture();
    let deletedAt: Date | null = null;
    const database = {
      designAsset: { count: vi.fn().mockResolvedValue(0) },
      project: {
        count: vi.fn().mockImplementation(() =>
          Promise.resolve(deletedAt ? 0 : 1),
        ),
        findMany: vi.fn().mockImplementation(() =>
          Promise.resolve(deletedAt ? [] : [{ ...storedProject, deletedAt }]),
        ),
        findUnique: vi.fn().mockImplementation(() =>
          Promise.resolve({
            ...storedProject,
            deletedAt,
            workspace: { ownerId: "user-a" },
          }),
        ),
        updateMany: vi.fn().mockImplementation(
          ({ data }: { data: { deletedAt?: Date } }) => {
            if (data.deletedAt) {
              deletedAt = data.deletedAt;
            }

            return Promise.resolve({ count: 1 });
          },
        ),
      },
      workspace: {},
      generationTask: { updateManyAndReturn: vi.fn().mockResolvedValue([]) },
      runwayCommand: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      runwayRun: { updateManyAndReturn: vi.fn().mockResolvedValue([]) },
    };
    const service = new ProjectsService({
      ...database,
      $transaction: async (run: (tx: typeof database) => Promise<unknown>) => run(database),
    } as never);
    const query = {
      archived: "active" as const,
      limit: 50,
      page: 1,
      search: "",
    };

    await expect(service.list("user-a", query)).resolves.toMatchObject({
      items: [{ id: "project-a" }],
      total: 1,
    });

    await service.remove("user-a", "project-a");

    expect(deletedAt).toBeInstanceOf(Date);
    await expect(service.list("user-a", query)).resolves.toMatchObject({
      items: [],
      total: 0,
    });
  });

  it("does not allow a soft-deleted project to be updated", async () => {
    const database = {
      project: {
        findUnique: vi.fn().mockResolvedValue({
          ...projectFixture({ deletedAt: now }),
          workspace: { ownerId: "user-a" },
        }),
        update: vi.fn(),
      },
      workspace: {},
    };
    const service = new ProjectsService(database as never);

    await expect(
      service.update("user-a", "project-a", { name: "删除后的项目" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(database.project.update).not.toHaveBeenCalled();
  });

  it.each([
    { input: { name: "秋季系列" }, deletedAt: now, ownerId: "user-a", status: 404 },
    { input: { archived: true }, deletedAt: null, ownerId: "user-b", status: 403 },
  ])("项目在写入前被删除或变更所有者时，更新应返回 $status", async ({ input, deletedAt, ownerId, status }) => {
    const project = { ...projectFixture(), workspace: { ownerId: "user-a" } };
    const findUnique = vi.fn().mockResolvedValue(project);
    const update = vi.fn().mockImplementation(async ({ where }) => {
      findUnique.mockResolvedValue({ ...project, deletedAt, workspace: { ownerId } });
      if ((where.deletedAt === null && deletedAt) || (where.workspace && where.workspace.ownerId !== ownerId)) {
        throw new Prisma.PrismaClientKnownRequestError("No matching project", {
          clientVersion: "7.9.0",
          code: "P2025",
        });
      }
      return { ...project, ...input };
    });
    const service = new ProjectsService({ project: { findUnique, update } } as never);
    await expect(service.update("user-a", "project-a", input)).rejects.toMatchObject({ status });
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: "project-a", deletedAt: null, workspace: { ownerId: "user-a" } },
    }));
  });

  it("仅归档项目时保留编辑时间，数据库异常原样传出", async () => {
    const project = { ...projectFixture(), workspace: { ownerId: "user-a" }, lastEditedAt: now };
    const update = vi.fn().mockResolvedValue({ ...project, archived: true });
    const service = new ProjectsService({
      project: { findUnique: vi.fn().mockResolvedValue(project), update },
    } as never);
    await expect(service.update("user-a", "project-a", { archived: true }))
      .resolves.toMatchObject({ archived: true, lastEditedAt: now });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { archived: true } }));
    const failure = new Error("database unavailable");
    update.mockRejectedValueOnce(failure);
    await expect(service.update("user-a", "project-a", { name: "春季外套" })).rejects.toBe(failure);
  });

  it("returns the existing project when an idempotency key is retried", async () => {
    const existing = projectFixture();
    const database = {
      project: {
        create: vi.fn(),
        findFirst: vi.fn().mockResolvedValue(existing),
      },
      workspace: {
        findFirst: vi.fn().mockResolvedValue({ id: "workspace-a" }),
      },
    };
    const service = new ProjectsService(database as never);

    const result = await service.create(
      "user-a",
      { name: "春季系列" },
      "idempotency-a",
    );

    expect(result.id).toBe("project-a");
    expect(database.project.create).not.toHaveBeenCalled();
  });

  it("duplicates design assets and remaps references in the current whiteboard", async () => {
    const source = {
      ...projectFixture(),
      canvasCreations: [{ id: "creation-source", title: "图片创作", module: "image", draft: { prompt: "保留设计", inputs: [{ creationId: "creation-source", nodeId: "ref-source", assetId: "asset-source" }] }, position: null, currentResultNodeId: "ref-source", removedAt: null, createdAt: new Date(), runs: [
        { id: "run-source", toolNodeId: "tool-source", draftSnapshot: { prompt: "保留设计" }, requestHash: "completed-hash", createdAt: new Date() },
        { id: "run-pending", toolNodeId: "running-source", draftSnapshot: {}, requestHash: "pending-hash", createdAt: new Date() },
      ] }],
      canvasBindings: [
        { shapeId: "shape:creation-creation-source", nodeId: "ref-source", removedAt: null },
        { shapeId: "shape:manual", nodeId: "ref-source", removedAt: now },
      ],
      canvasDocument: { formatVersion: 1, snapshot: { document: { store: { "shape:creation-creation-source": { id: "shape:creation-creation-source", typeName: "shape", type: "fashion-creation", props: { creationId: "creation-source" }, meta: { canvasNodeId: "ref-source" } } } } } },
      boardElements: [
        {
          deletedAt: null,
          fileAssetId: "file-a",
          record: {
            id: "shape:image",
            props: { assetId: "asset-source", role: "style_ref" },
          },
          role: "style_ref",
          roleConfidence: 1,
          roleInferenceState: "READY",
          roleLabel: "风格参考",
          roleSource: "MANUAL",
          shapeId: "shape:image",
          shapeType: "fashion-image",
        },
        {
          deletedAt: null,
          fileAssetId: null,
          record: {
            id: "shape:legacy-connector",
            props: {},
            type: "fashion-connector",
            typeName: "shape",
          },
          role: "generic",
          roleConfidence: null,
          roleInferenceState: "READY",
          roleLabel: null,
          roleSource: "DEFAULT",
          shapeId: "shape:legacy-connector",
          shapeType: "fashion-connector",
        },
      ],
      boardSnapshot: {
        snapshot: {
          document: {
            store: {
              "shape:image": {
                id: "shape:image",
                props: { assetId: "asset-source" },
                type: "fashion-image",
                typeName: "shape",
              },
              "shape:legacy-connector": {
                id: "shape:legacy-connector",
                props: {},
                type: "fashion-connector",
                typeName: "shape",
              },
            },
          },
          selectedAssetId: "asset-source",
        },
      },
      collections: [],
      workflowGraph: { nodes: [
        { id: "tool-source", kind: "tool", type: "generate_design", title: "设计", payload: { toolKey: "generate_design", toolVersion: "1", params: { referenceInputs: [{ nodeId: "ref-source" }] } }, status: "completed", x: 1, y: 2 },
        { id: "ref-source", kind: "asset", type: "candidate", title: "结果", payload: { assetId: "asset-source", canvasCreationId: "creation-source", canvasCreationRunId: "run-source", generationTaskId: "old-task", attemptId: "old-attempt", imageUrl: "/api/design-assets/asset-source/content" }, status: "completed", x: 4, y: 5 },
        { id: "running-source", kind: "tool", type: "generate_design", title: "处理中", payload: {}, status: "running", x: 7, y: 8 },
      ], edges: [{ id: "edge-source", sourceNodeId: "tool-source", targetNodeId: "ref-source", sourcePort: "out", targetPort: "source" }] },
      designContext: { state: { currentObjective: "春季通勤", objectiveOrigin: "inferred", preferences: [] } },
      designAssets: [
        {
          archivedAt: null,
          height: 1024,
          id: "asset-source",
          operation: "GENERATED",
          parentAssetId: null,
          restoredFromAssetId: null,
          rootAssetId: "asset-source",
          seed: 7n,
          thumbnailUrl: "https://cdn.example.com/thumb.png",
          url: "https://cdn.example.com/design.png",
          width: 768,
        },
      ],
      workspace: { ownerId: "user-a" },
    };
    const designAssetCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const boardElementCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const boardSnapshotCreate = vi.fn().mockResolvedValue({});
    const transaction = {
      canvasCreation: { findMany: vi.fn().mockResolvedValue(source.canvasCreations), create: vi.fn().mockResolvedValue({}) },
      canvasCreationRun: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      canvasDocument: { findUnique: vi.fn().mockResolvedValue(source.canvasDocument), create: vi.fn().mockResolvedValue({}) },
      canvasObjectBinding: { findMany: vi.fn().mockResolvedValue(source.canvasBindings), createMany: vi.fn() },
      boardElement: { createMany: boardElementCreateMany },
      boardSnapshot: { create: boardSnapshotCreate },
      collection: { findMany: vi.fn().mockResolvedValue(source.collections), createMany: vi.fn() },
      collectionDna: { createMany: vi.fn() },
      collectionLook: { createMany: vi.fn() },
      collectionLookSimilarity: { createMany: vi.fn() },
      designAsset: { findMany: vi.fn().mockResolvedValue([{ id: "asset-copy" }]), createMany: designAssetCreateMany },
      $queryRaw: vi.fn().mockResolvedValue([]),
      workflowGraph: { findUnique: vi.fn().mockResolvedValue(source.workflowGraph), create: vi.fn() },
      workflowNode: { createMany: vi.fn() },
      workflowEdge: { findMany: vi.fn().mockResolvedValue(source.workflowGraph.edges), createMany: vi.fn() },
      workflowNodeVersion: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn(async ({ data }) => ({ ...data, id: crypto.randomUUID() })), updateMany: vi.fn() },
      projectDesignContext: { findUnique: vi.fn().mockResolvedValue(source.designContext), create: vi.fn() },
      project: {
        findUnique: vi.fn().mockResolvedValue(source),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(
          projectFixture({ id: "project-copy", name: "春季系列 副本" }),
        ),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          ...projectFixture({ id: "project-copy", name: "春季系列 副本" }),
          _count: { designAssets: 1 },
          designAssets: [{ id: "asset-copy" }],
        }),
      },
    };
    const database = {
      $transaction: vi.fn(
        async (operation: (client: typeof transaction) => unknown) =>
          operation(transaction),
      ),
      project: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            ...projectFixture(),
            workspace: { ownerId: "user-a" },
          })
          .mockResolvedValueOnce(source),
      },
      workspace: {},
    };
    const service = new ProjectsService(database as never);

    await expect(
      service.duplicate("user-a", "project-a", "copy-key"),
    ).resolves.toMatchObject({ assetCount: 1, id: "project-copy" });

    const duplicatedAsset = designAssetCreateMany.mock.calls[0]?.[0].data[0];
    expect(transaction.projectDesignContext.create).toHaveBeenCalledWith({
      data: { projectId: "project-copy", state: expect.objectContaining({ currentObjective: "春季通勤", objectiveOrigin: "inferred" }) },
    });
    expect(duplicatedAsset.id).not.toBe("asset-source");
    expect(duplicatedAsset.projectId).toBe("project-copy");
    expect(duplicatedAsset.rootAssetId).toBe(duplicatedAsset.id);
    const nodes = transaction.workflowNode.createMany.mock.calls[0]?.[0].data;
    expect(nodes).toHaveLength(3);
    const copiedResult = nodes.find((node: { type: string }) => node.type === "candidate");
    expect(copiedResult.payload).toMatchObject({ assetId: duplicatedAsset.id, imageUrl: `/api/design-assets/${duplicatedAsset.id}/content` });
    expect(copiedResult.payload).not.toHaveProperty("generationTaskId");
    expect(copiedResult.payload).not.toHaveProperty("attemptId");
    const creation = transaction.canvasCreation.create.mock.calls[0]?.[0].data;
    expect(creation.id).not.toBe("creation-source");
    expect(creation).toMatchObject({ projectId: "project-copy", currentResultNodeId: copiedResult.id });
    expect(creation.draft.inputs[0]).toMatchObject({ creationId: creation.id, nodeId: copiedResult.id, assetId: duplicatedAsset.id });
    const runs = transaction.canvasCreationRun.createMany.mock.calls[0]?.[0].data;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ creationId: creation.id, state: "manual", command: {} });
    expect(copiedResult.payload).toMatchObject({ canvasCreationId: creation.id, canvasCreationRunId: runs[0].id });
    const copiedStore = transaction.canvasDocument.create.mock.calls[0]?.[0].data.snapshot.document.store;
    expect(copiedStore[`shape:creation-${creation.id}`]).toMatchObject({ id: `shape:creation-${creation.id}`, props: { creationId: creation.id } });
    expect(copiedStore).not.toHaveProperty("shape:creation-creation-source");
    expect(transaction.canvasObjectBinding.createMany).toHaveBeenCalledWith({ data: [
      { projectId: "project-copy", shapeId: `shape:creation-${creation.id}`, nodeId: copiedResult.id, removedAt: null },
      { projectId: "project-copy", shapeId: "shape:manual", nodeId: copiedResult.id, removedAt: now },
    ] });
    expect(nodes.find((node: { title: string }) => node.title === "设计").status).toBe("completed");
    expect(nodes.find((node: { title: string }) => node.title === "处理中").status).toBe("ready");
    expect(transaction.workflowNodeVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { origin: "project_copy" } }));
    expect(boardElementCreateMany).not.toHaveBeenCalled();
    expect(boardSnapshotCreate).not.toHaveBeenCalled();
    expect(transaction.canvasCreation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-a" },
      select: expect.objectContaining({ runs: expect.objectContaining({ where: { projectId: "project-a" } }) }),
    }));
    expect(transaction.collection.createMany).not.toHaveBeenCalled();
  });

  it("replays a project copy without loading its graph or canvas snapshot again", async () => {
    const source = { ...projectFixture(), workspace: { ownerId: "user-a" } };
    const transaction = {
      designAsset: { findMany: vi.fn().mockResolvedValue([]) },
      project: {
        findUnique: vi.fn().mockResolvedValue(source),
        findFirst: vi.fn().mockResolvedValue(projectFixture({ id: "existing-copy" })),
        findUniqueOrThrow: vi.fn().mockResolvedValue(projectFixture({ id: "existing-copy" })),
      },
    };
    const service = new ProjectsService({
      project: { findUnique: vi.fn().mockResolvedValue(source) },
      $transaction: (work: (tx: typeof transaction) => Promise<unknown>) => work(transaction),
    } as never);
    await expect(service.duplicate("user-a", source.id, "same-copy")).resolves.toMatchObject({ id: "existing-copy" });
    expect(transaction.project.findUnique).toHaveBeenCalledOnce();
    expect(transaction.project.findUnique).toHaveBeenCalledWith({
      where: { id: source.id, workspace: { ownerId: "user-a" } },
      select: { wsId: true, deletedAt: true },
    });
  });
});
