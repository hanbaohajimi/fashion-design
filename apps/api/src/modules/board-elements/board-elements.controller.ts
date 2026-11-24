import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Param,
  Post,
} from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../auth/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  bindSketchReferenceSchema,
  projectIdSchema,
  shapeIdSchema,
} from "./board-elements.schemas";
import { BoardElementsService } from "./board-elements.service";

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      code: "VALIDATION_ERROR",
      message: result.error.issues[0]?.message ?? "草图引用请求无效",
    });
  }
  return result.data;
}

@Controller("projects/:projectId/board-elements")
export class BoardElementsController {
  constructor(
    @Inject(BoardElementsService)
    private readonly boardElementsService: BoardElementsService,
  ) {}

  @Post(":shapeId/sketch-reference")
  bindSketchReference(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("shapeId") shapeId: string,
    @Body() body: unknown,
  ) {
    const input = parseOrThrow(bindSketchReferenceSchema, body);
    return this.boardElementsService.bindSketchReference(
      user.userId,
      parseOrThrow(projectIdSchema, projectId),
      parseOrThrow(shapeIdSchema, shapeId),
      input,
    );
  }

}
