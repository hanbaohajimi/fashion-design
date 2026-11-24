import type { Prisma, PrismaClient } from "@fashion/db";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { requireProjectFile } from "../files/project-file-access";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import type { BindSketchReferenceInput } from "./board-elements.schemas";

export const BOARD_ELEMENTS_DB = Symbol("BOARD_ELEMENTS_DB");
type BoardElementsDatabase = Pick<PrismaClient, "boardElement" | "fileAsset" | "project">;

@Injectable()
export class BoardElementsService {
  constructor(
    @Inject(BOARD_ELEMENTS_DB) private readonly database: BoardElementsDatabase,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
  ) {}

  async bindSketchReference(
    userId: string,
    projectId: string,
    shapeId: string,
    input: BindSketchReferenceInput,
  ) {
    await this.access.require(userId, projectId);
    await requireProjectFile(this.database, this.access, userId, input.fileId, projectId);
    const meta = input.record.meta;
    const sketchMeta =
      meta && !Array.isArray(meta) && typeof meta === "object"
        ? (meta as Record<string, unknown>)
        : null;
    const props = input.record.props;
    const sketchProps =
      props && !Array.isArray(props) && typeof props === "object"
        ? (props as Record<string, unknown>)
        : null;
    if (
      input.record.id !== shapeId ||
      input.record.typeName !== "shape" ||
      input.record.type !== "fashion-image" ||
      sketchMeta?.fashionSketch !== true ||
      sketchMeta.fashionSketchImage !== true ||
      sketchMeta.sketchStatus !== "ready" ||
      sketchMeta.sketchDirty !== false ||
      sketchMeta.sketchFingerprint !== input.fingerprint ||
      sketchProps?.fileId !== input.fileId ||
      typeof sketchProps.url !== "string" ||
      sketchProps.url.length === 0
    ) {
      throw new BadRequestException({
        code: "SKETCH_RECORD_MISMATCH",
        message: "草图记录与画布元素或渲染内容不匹配",
      });
    }
    const record = input.record as Prisma.InputJsonObject;
    await this.database.boardElement.upsert({
      where: { projectId_shapeId: { projectId, shapeId } },
      create: {
        fileAssetId: input.fileId,
        projectId,
        record,
        shapeId,
        shapeType: "fashion-image",
      },
      update: {
        deletedAt: null,
        fileAssetId: input.fileId,
        record,
        shapeType: "fashion-image",
      },
    });
    return { shapeId };
  }
}
