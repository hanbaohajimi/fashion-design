import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { BoardElementsService } from "./board-elements.service";

describe("BoardElementsService sketch references", () => {
  it("binds a rendered sketch as one finalized silhouette image", async () => {
    const record = {
      id: "shape:sketch",
      meta: {
        fashionSketch: true,
        fashionSketchImage: true,
        sketchDirty: false,
        sketchFingerprint: "a".repeat(64),
        sketchStatus: "ready",
      },
      parentId: "page:page",
      props: {
        fileId: "file-sketch",
        h: 860,




        title: "廓形草图 01",
        uploadStatus: "ready",
        url: "https://files.example/sketch.png",
        w: 640,
      },
      type: "fashion-image",
      typeName: "shape",
      x: 0,
      y: 0,
    };
    const upsert = vi.fn();
    const database = {
      boardElement: { upsert },
      fileAsset: {
        findUnique: vi.fn().mockResolvedValue({ ownerId: "user-a" }),
      },
      project: {
        findUnique: vi.fn().mockResolvedValue({
          deletedAt: null,
          workspace: { ownerId: "user-a" },
        }),
      },
    };
    const service = new BoardElementsService(database as never, new ProjectAccessPolicy(database as never));

    await expect(
      service.bindSketchReference(
        "user-a",
        "project-a",
        "shape:sketch",
        {
          fileId: "file-sketch",
          fingerprint: "a".repeat(64),
          record,
        },
      ),
    ).resolves.toMatchObject({

      shapeId: "shape:sketch",


    });
    expect(upsert).toHaveBeenCalledWith({
      where: {
        projectId_shapeId: {
          projectId: "project-a",
          shapeId: "shape:sketch",
        },
      },
      create: expect.objectContaining({
        fileAssetId: "file-sketch",
        record,


        shapeType: "fashion-image",
      }),
      update: expect.objectContaining({
        fileAssetId: "file-sketch",
        record,


        shapeType: "fashion-image",
      }),
    });
  });

  it("rejects a sketch record that does not match the route shape", async () => {
    const database = {
      boardElement: { upsert: vi.fn() },
      fileAsset: {
        findUnique: vi.fn().mockResolvedValue({ ownerId: "user-a" }),
      },
      project: {
        findUnique: vi.fn().mockResolvedValue({
          deletedAt: null,
          workspace: { ownerId: "user-a" },
        }),
      },
    };
    const service = new BoardElementsService(database as never, new ProjectAccessPolicy(database as never));

    await expect(
      service.bindSketchReference("user-a", "project-a", "shape:sketch", {
        fileId: "file-sketch",
        fingerprint: "a".repeat(64),
        record: {
          id: "shape:other",
          meta: {
            fashionSketch: true,
            sketchDirty: false,
            sketchFingerprint: "a".repeat(64),
            sketchStatus: "ready",
          },
          type: "frame",
          typeName: "shape",
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(database.boardElement.upsert).not.toHaveBeenCalled();
  });
});
