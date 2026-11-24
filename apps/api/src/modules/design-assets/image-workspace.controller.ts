import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Put,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { imageFeedbackSchema } from "@fashion/shared";
import { CurrentUser } from "../auth/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ImageWorkspaceService } from "./image-workspace.service";

@Controller("design-assets")
export class ImageWorkspaceController {
  constructor(
    @Inject(ImageWorkspaceService)
    private readonly images: ImageWorkspaceService,
  ) {}
  @Get(":id/feedback")
  @Header("Cache-Control", "private, no-store")
  feedback(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.images.feedback(user.userId, id);
  }
  @Put(":id/feedback")
  save(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = imageFeedbackSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("标注或评论格式不正确");
    return this.images.save(user.userId, id, parsed.data);
  }
  @Get(":id/file")
  @Header("Cache-Control", "private, no-store")
  async file(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res() response: Response,
  ) {
    const file = await this.images.bytes(
      await this.images.owned(user.userId, id),
    );
    response.type(file.contentType).send(file.body);
  }
}
