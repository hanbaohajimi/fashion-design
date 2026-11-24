import { DesignAssetOperation, prisma } from "@fashion/db";
import {
  BadRequestException,
  ForbiddenException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ProjectAccessPolicy } from "./project-access.policy";
import { StudioService } from "./studio.service";

describe("工作室真实持久化", () => {
  it("使用项目图片完成系列规划并保留历史", async () => {
    const owner = await prisma.user.create({
      data: {
        email: "studio-owner-" + randomUUID() + "@example.com",
        ownedWorkspaces: {
          create: {
            name: "Studio acceptance",
            projects: { create: [{ name: "Original" }, { name: "Reuse" }] },
          },
        },
      },
      include: { ownedWorkspaces: { include: { projects: true } } },
    });
    const workspace = owner.ownedWorkspaces[0];
    const project = workspace?.projects[0];
    const second = workspace?.projects[1];
    if (!workspace || !project || !second)
      throw new Error("missing isolated project");
    const reviewer = await prisma.user.create({
      data: { email: "studio-reviewer-" + randomUUID() + "@example.com" },
    });
    const access = new ProjectAccessPolicy(prisma);
    const studio = new StudioService(prisma, access);
    try {
      const assetId = randomUUID();
      const asset = await prisma.designAsset.create({
        data: {
          id: assetId,
          projectId: project.id,
          rootAssetId: assetId,
          operation: DesignAssetOperation.IMPORTED,
          url: "s3://studio-test/source.png",
        },
      });
      const collection = await prisma.collection.create({
        data: { projectId: project.id, heroAssetId: asset.id, name: "夹克系列" },
      });
      const slot = {
        type: "COLLECTION_SLOT",
        requestKey: randomUUID(),
        payload: { name: "核心夹克", category: "外套", collectionId: collection.id, role: "HERO" },
      };
      await expect(studio.saveDocument(reviewer.id, project.id, slot)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(studio.saveDocument(owner.id, second.id, slot)).rejects.toBeInstanceOf(BadRequestException);
      const planned = await studio.saveDocument(owner.id, project.id, slot);
      expect((await studio.saveDocument(owner.id, project.id, slot)).id).toBe(planned.id);
      const completed = await studio.saveDocument(owner.id, project.id, {
        ...slot,
        documentId: planned.id,
        expectedVersion: 1,
        requestKey: randomUUID(),
        payload: { ...slot.payload, status: "DONE", assetId: asset.id },
      });
      expect(completed.version).toBe(2);
      expect(completed.currentRevision.payload).toMatchObject({ status: "DONE", assetId: asset.id });
      expect(completed.revisions[1]?.payload).toMatchObject({ status: "PLANNED" });
    } finally {
      await prisma.exportJob.deleteMany({
        where: { projectId: { in: [project.id, second.id] } },
      });
      await prisma.studioDocument.deleteMany({
        where: { projectId: { in: [project.id, second.id] } },
      });
      await prisma.user.delete({ where: { id: owner.id } });
      await prisma.user.delete({ where: { id: reviewer.id } });
    }
  });
});
