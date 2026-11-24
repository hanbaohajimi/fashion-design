import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { DesignAssetsService } from "../design-assets/design-assets.service";
import { ProjectsService } from "../projects/projects.service";

const project = {
  id: "project-a",
  wsId: "ws-a",
  name: "团队系列",
  archived: false,
  deletedAt: null,
  coverAssetId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  workspace: { ownerId: "owner-a" },
};
function policy() {
  return {
    require: vi
      .fn()
      .mockImplementation((user: string) =>
        user === "owner-a"
          ? Promise.resolve({})
          : Promise.reject(new ForbiddenException("无权访问该项目")),
      ),
  };
}
describe("legacy project and asset entry points use workspace policy", () => {
  it("lists projects and statistics by workspace ownership", async () => {
    const database = {
      project: {
        findMany: vi.fn().mockResolvedValue([project]),
        count: vi.fn().mockResolvedValue(1),
      },
      designAsset: { count: vi.fn().mockResolvedValue(1) },
    };
    await new ProjectsService(database as never).list("viewer-a", {
      archived: "active",
      limit: 50,
      page: 1,
      search: "",
    });
    expect(database.project.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { workspace: { ownerId: "viewer-a" } },
    });
    expect(database.project.count.mock.calls[0]?.[0]).toMatchObject({
      where: { workspace: { ownerId: "viewer-a" } },
    });
  });
  it("allows the owner to read project details and rejects a former viewer", async () => {
    const database = {
      project: {
        findUnique: vi.fn().mockResolvedValue(project),
        update: vi.fn(),
      },
    };
    const access = policy();
    const service = new ProjectsService(database as never, access as never);
    await expect(service.get("owner-a", "project-a")).resolves.toMatchObject({
      id: "project-a",
    });
    await expect(service.get("viewer-a", "project-a")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.update("viewer-a", "project-a", { name: "非法更改" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.project.update).not.toHaveBeenCalled();
    expect(access.require).toHaveBeenCalledWith(
      "viewer-a",
      "project-a",
    );
  });
  it("requires project ownership for deletion", async () => {
    const database = {
      project: {
        findUnique: vi.fn().mockResolvedValue(project),
        update: vi.fn(),
      },
    };
    const access = policy();
    await expect(
      new ProjectsService(database as never, access as never).remove(
        "editor-a",
        "project-a",
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(access.require).toHaveBeenCalledWith(
      "editor-a",
      "project-a",
    );
  });
  it("only signs the private image for its project owner", async () => {
    const asset = {
      id: "asset-a",
      projectId: "project-a",
      rootAssetId: "asset-a",
      parentAssetId: null,
      url: "s3://private/a.png",
      thumbnailUrl: "s3://private/a.webp",
      project: { deletedAt: null, workspace: { ownerId: "owner-a" } },
    };
    const database = {
      designAsset: {
        findUnique: vi.fn().mockResolvedValue(asset),
        create: vi.fn(),
      },
    };
    const storage = {
      createDownloadUrl: vi
        .fn()
        .mockResolvedValue("https://private.example/signed"),
    };
    const access = policy();
    const service = new DesignAssetsService(
      database as never,
      storage as never,
      access as never,
    );
    await expect(
      service.downloadUrl("owner-a", "asset-a", "content"),
    ).resolves.toBe("https://private.example/signed");
    await expect(
      service.downloadUrl("owner-a", "asset-a", "thumbnail"),
    ).resolves.toBe("https://private.example/signed");
    await expect(service.downloadUrl("viewer-a", "asset-a", "content")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.restore("viewer-a", "asset-a", "asset-a"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.designAsset.create).not.toHaveBeenCalled();
  });
  it("checks project ownership before each signed download", async () => {
    const database = {
      designAsset: {
        findUnique: vi.fn().mockResolvedValue({
          id: "asset-a",
          projectId: "project-a",
          url: "s3://private/a.png",
          project: { deletedAt: null, workspace: { ownerId: "owner-a" } },
        }),
      },
    };
    const storage = { createDownloadUrl: vi.fn() };
    const access = {
      require: vi.fn().mockRejectedValue(new ForbiddenException("无权访问该项目")),
    };
    await expect(
      new DesignAssetsService(
        database as never,
        storage as never,
        access as never,
      ).downloadUrl("removed-a", "asset-a", "content"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });
});
