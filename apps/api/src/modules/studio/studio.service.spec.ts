import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import {
  studioDocumentInputSchema,
} from "@fashion/shared";
import { describe, expect, it, vi } from "vitest";
import {
  ProjectAccessPolicy,
} from "./project-access.policy";
import { StudioService } from "./studio.service";

const position = {
  type: "COLLECTION_SLOT",
  requestKey: "save-position-1",
  payload: { name: "短夹克", category: "外套", collectionId: "collection-a", status: "DONE", assetId: "asset-a" },
};
function fixture() {
  const documents: { documentId: string; id: string; revision: number; createdAt: Date }[] = [];
  const mutations = new Map<string, { fingerprint: string; result: object }>();
  const database = {
    $transaction: vi.fn(),
    studioMutation: {
      findUnique: vi
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { projectId_userId_requestKey: { requestKey: string } };
          }) =>
            Promise.resolve(
              mutations.get(where.projectId_userId_requestKey.requestKey) ??
                null,
            ),
        ),
      create: vi
        .fn()
        .mockImplementation(
          ({
            data,
          }: {
            data: { requestKey: string; fingerprint: string; result: object };
          }) => {
            mutations.set(data.requestKey, data);
            return Promise.resolve(data);
          },
        ),
    },
    studioDocument: {
      findFirst: vi.fn().mockImplementation(() => Promise.resolve(documents.at(-1) ?? null)),
      create: vi.fn(({ data }: { data: { documentId: string; revision: number } }) => {
        const row = { ...data, id: `revision-${data.revision}`, createdAt: new Date("2026-10-21") };
        documents.push(row);
        return Promise.resolve(row);
      }),
      findMany: vi.fn().mockImplementation(() => Promise.resolve([...documents].reverse())),
    },
    collection: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue({ id: "collection-a" }) },
    designAsset: {
      count: vi
        .fn()
        .mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(where.id.in.filter((id) => id === "asset-a").length),
        ),
      findMany: vi
        .fn()
        .mockResolvedValue([
          { id: "asset-a", url: "s3://assets/a.png", thumbnailUrl: null },
        ]),
    },
  };
  database.$transaction.mockImplementation(
    (action: (db: typeof database) => Promise<unknown>) => action(database),
  );
  const access = {
    require: vi.fn().mockResolvedValue({
      projectId: "project-a",
      workspaceId: "ws-a",
      ownerId: "owner-a",
      capabilities: { edit: true },
    }),
  };
  const service = new StudioService(database as never, access as never);
  return { service, database, access };
}

describe("series planning image references", () => {
  it("saves an exact project image and reuses the original result when retried", async () => {
    const { service, database } = fixture();
    const saved = await service.saveDocument("owner-a", "project-a", position);
    const repeated = await service.saveDocument("owner-a", "project-a", position);
    expect(repeated.id).toBe(saved.id);
    expect(saved.currentRevision.payload).toMatchObject({ assetId: "asset-a", status: "DONE" });
    expect(database.studioDocument.create).toHaveBeenCalledTimes(1);
    await expect(service.saveDocument("owner-a", "project-a", {
      ...position,
      payload: { ...position.payload, name: "新名称" },
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects missing or foreign images for a completed position", async () => {
    const { service, database } = fixture();
    await expect(service.saveDocument("owner-a", "project-a", {
      ...position,
      payload: { ...position.payload, assetId: undefined },
    })).rejects.toThrow("需要关联设计图片");
    await expect(service.saveDocument("owner-a", "project-a", {
      ...position,
      payload: { ...position.payload, assetId: "foreign-asset" },
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(database.studioDocument.create).not.toHaveBeenCalled();
  });

  it("checks project access before saving", async () => {
    const { service, access, database } = fixture();
    access.require.mockRejectedValue(new ForbiddenException());
    await expect(service.saveDocument("viewer", "project-a", position)).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.studioDocument.create).not.toHaveBeenCalled();
  });
});

describe("studio image references", () => {
  it("keeps private and external image references usable after opening a long editing session", async () => {
    const { service, database } = fixture();
    database.designAsset.findMany.mockResolvedValue([
      {
        id: "private/image",
        url: "s3://assets/private.png",
        thumbnailUrl: "s3://assets/thumb.png",
      },
      {
        id: "external image",
        url: "https://assets.example/look.png",
        thumbnailUrl: null,
      },
    ]);
    const first = await service.summary("owner-a", "project-a");
    const later = await service.summary("owner-a", "project-a");
    expect(first.assets).toEqual([
      {
        id: "private/image",
        url: "/api/design-assets/private%2Fimage/content",
        thumbnailUrl: "/api/design-assets/private%2Fimage/thumbnail",
      },
      {
        id: "external image",
        url: "/api/design-assets/external%20image/content",
        thumbnailUrl: null,
      },
    ]);
    expect(later.assets).toEqual(first.assets);
  });
  it("denies a revoked member before returning any image references", async () => {
    const { service, database, access } = fixture();
    access.require.mockRejectedValue(new ForbiddenException());
    await expect(
      service.summary("former-member", "project-a"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.designAsset.findMany).not.toHaveBeenCalled();
  });
});

describe("technical specs and sample feedback validation", () => {
  it("rejects sample problems anchored to an image outside the round", () => {
    expect(
      studioDocumentInputSchema.safeParse({
        type: "SAMPLE_ROUND",
        requestKey: "sample-key-1",
        payload: {
          name: "首轮",
          techPackRevisionId: "pack-1",
          round: 1,
          photoAssetIds: ["photo-a"],
          issues: [
            {
              id: "issue-1",
              assetId: "photo-b",
              x: 0.3,
              y: 0.4,
              category: "FIT",
              text: "领口过大",
            },
          ],
        },
      }).success,
    ).toBe(false);
  });
  it("requires resolution evidence before a sample issue is fixed or verified", () => {
    expect(
      studioDocumentInputSchema.safeParse({
        type: "SAMPLE_ROUND",
        requestKey: "sample-key-1",
        payload: {
          name: "首轮",
          techPackRevisionId: "pack-1",
          round: 1,
          photoAssetIds: ["photo-a"],
          issues: [
            {
              id: "issue-1",
              assetId: "photo-a",
              x: 0.3,
              y: 0.4,
              category: "FIT",
              text: "领口过大",
              status: "VERIFIED",
            },
          ],
        },
      }).success,
    ).toBe(false);
  });
  it("requires CAS version for updates and rejects arbitrary JSON fields", () => {
    expect(
      studioDocumentInputSchema.safeParse({
        type: "BRAND_PROFILE",
        requestKey: "brand-key-1",
        documentId: "brand-a",
        payload: { name: "Atelier" },
      }).success,
    ).toBe(false);
    expect(
      studioDocumentInputSchema.safeParse({
        type: "BRAND_PROFILE",
        requestKey: "brand-key-1",
        payload: { name: "Atelier", injectedPermission: "OWNER" },
      }).success,
    ).toBe(false);
  });
});

describe("private project access and retired documents", () => {
  it("requires project ownership", async () => {
    const database = {
      project: {
        findUnique: vi.fn().mockResolvedValue({
          id: "project-a", wsId: "ws-a", deletedAt: null, workspace: { ownerId: "owner-a" },
        }),
      },
    };
    const policy = new ProjectAccessPolicy(database as never);
    await expect(policy.require("former-member", "project-a")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(policy.require("owner-a", "project-a")).resolves.toMatchObject({
      capabilities: { edit: true },
    });
  });
});
