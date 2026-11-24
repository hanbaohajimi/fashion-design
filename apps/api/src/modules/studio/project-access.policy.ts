import type { Prisma, PrismaClient } from "@fashion/db";
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

export const STUDIO_DB = Symbol("STUDIO_DB");
export type StudioDatabase = Pick<
  PrismaClient,
  | "$transaction"
  | "project"
  | "studioDocument"
  | "studioMutation"
  | "designAsset"
  | "collection"
  | "user"
>;
export type ProjectAccessDatabase = Pick<PrismaClient, "project">;
@Injectable()
export class ProjectAccessPolicy {
  constructor(@Inject(STUDIO_DB) private readonly database: ProjectAccessDatabase) {}
  readableWhere(userId: string): Prisma.ProjectWhereInput {
    return {
      deletedAt: null,
      workspace: { ownerId: userId },
    };
  }
  async require(
    userId: string,
    projectId: string,
    transaction?: ProjectAccessDatabase,
  ) {
    const database = transaction ?? this.database;
    const project = await database.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        wsId: true,
        deletedAt: true,
        archived: true,
        workspace: { select: { ownerId: true } },
      },
    });
    if (!project || project.deletedAt)
      throw new NotFoundException({
        code: "PROJECT_NOT_FOUND",
        message: "项目不存在",
      });
    if (project.workspace.ownerId !== userId) {
      throw new ForbiddenException({
        code: "PROJECT_FORBIDDEN",
        message: "无权访问该项目",
      });
    }
    return {
      projectId,
      workspaceId: project.wsId,
      ownerId: project.workspace.ownerId,
      capabilities: { edit: true },
      archived: project.archived,
    };
  }
}
