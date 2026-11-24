import "../../apps/api/node_modules/reflect-metadata";
import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { INestApplicationContext } from "../../apps/api/node_modules/@nestjs/common";
import { NestFactory } from "../../apps/api/node_modules/@nestjs/core";
import { WorkflowRuntimeModule } from "../../apps/api/src/modules/workflow-runtime/workflow-runtime.module";
import { S3ThumbnailStorage } from "../../apps/worker/src/storage";
import { prisma } from "../../packages/db/dist/src/client.js";

interface VerificationProject {
  app: INestApplicationContext;
  storage: S3ThumbnailStorage;
  userId: string;
  projectId: string;
}

export async function withVerificationProject(
  title: string,
  verify: (project: VerificationProject) => Promise<void>,
): Promise<void> {
  // The separately started worker owns generation and background processing.
  process.env.NODE_ENV = "test";
  let app: INestApplicationContext | undefined;
  let userId: string | undefined;
  let projectId: string | undefined;
  const storage = new S3ThumbnailStorage();
  try {
    app = await NestFactory.createApplicationContext(WorkflowRuntimeModule, {
      logger: ["error", "warn"],
      abortOnError: false,
    });
    const user = await prisma.user.create({
      data: {
        email: `workflow-verification-${randomUUID()}@example.test`,
        ownedWorkspaces: {
          create: { name: "工作流验收", projects: { create: { name: title } } },
        },
      },
      include: { ownedWorkspaces: { include: { projects: true } } },
    });
    userId = user.id;
    projectId = user.ownedWorkspaces[0]?.projects[0]?.id;
    if (!projectId) throw new Error("未能创建验收项目");
    await verify({ app, storage, userId, projectId });
  } finally {
    try {
      if (userId && projectId) {
        const [assets, files] = await Promise.all([
          prisma.designAsset.findMany({
            where: { projectId },
            select: { url: true, thumbnailUrl: true },
          }),
          prisma.fileAsset.findMany({
            where: { ownerId: userId },
            select: { objectKey: true, thumbnail1024Key: true, thumbnail256Key: true },
          }),
        ]);
        const keys = new Set<string>();
        for (const asset of assets) {
          for (const url of [asset.url, asset.thumbnailUrl]) {
            if (url?.startsWith("s3://")) keys.add(url.slice(5));
          }
        }
        for (const file of files) {
          keys.add(file.objectKey);
          if (file.thumbnail1024Key) keys.add(file.thumbnail1024Key);
          if (file.thumbnail256Key) keys.add(file.thumbnail256Key);
        }
        await prisma.imageVisualSummary.deleteMany({ where: { sourceKey: { in: [...keys] } } });
        await prisma.workflowAttempt.deleteMany({ where: { projectId } });
        await Promise.all([...keys].map(key => storage.delete(key)));
      }
      if (userId) await prisma.user.delete({ where: { id: userId } });
    } finally {
      try {
        await app?.close();
      } finally {
        await prisma.$disconnect();
      }
    }
  }
}
