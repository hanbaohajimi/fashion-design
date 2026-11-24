import { prisma } from "@fashion/db";
import { describe, expect, it } from "vitest";
import { ImageWorkspaceService } from "./image-workspace.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import type { S3FileStorage } from "../files/storage.service";
describe("私有图片标注", () => {
  it("为所有者持久化反馈并检查修订冲突和读取权限", async () => {
    const user = await prisma.user.create({
      data: {
        email: `image-workspace-${crypto.randomUUID()}@example.com`,
        ownedWorkspaces: {
          create: {
            name: "图片测试",
            projects: { create: { name: "图片工作区" } },
          },
        },
      },
      include: { ownedWorkspaces: { include: { projects: true } } },
    });
    const project = user.ownedWorkspaces[0]?.projects[0];
    if (!project) throw new Error("项目不存在");
    const id = crypto.randomUUID();
    const images = new ImageWorkspaceService(
      prisma,
      new ProjectAccessPolicy(prisma),
      {} as S3FileStorage,
    );
    try {
      await prisma.designAsset.create({
        data: {
          id,
          projectId: project.id,
          rootAssetId: id,
          operation: "GENERATED",
          url: "s3://test/image.png",
        },
      });
      expect(await images.feedback(user.id, id)).toEqual({
        revision: 0,
        annotations: [],
        comments: [],
      });
      const comment = {
        id: "c",
        text: "保留面料",
        point: { x: 0.5, y: 0.5 },
        annotationIds: [],
      };
      const saved = await images.save(user.id, id, {
        revision: 0,
        annotations: [],
        comments: [comment],
      });
      expect(saved.revision).toBe(1);
      expect((await images.feedback(user.id, id)).comments).toEqual([comment]);
      await expect(
        images.save(user.id, id, {
          revision: 0,
          annotations: [],
          comments: [],
        }),
      ).rejects.toThrow("其他窗口");
      await expect(images.feedback("other-user", id)).rejects.toThrow("无权访问该项目");
    } finally {
      await prisma.workspace.deleteMany({ where: { ownerId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
