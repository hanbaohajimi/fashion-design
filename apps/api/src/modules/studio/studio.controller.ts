import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { StudioService } from "./studio.service";

@Controller("projects/:projectId/studio")
export class StudioController {
  constructor(@Inject(StudioService) private readonly studio: StudioService) {}
  @Get()
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
  ) {
    return this.studio.summary(user.userId, projectId);
  }
  @Post("documents")
  saveDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Body() body: unknown,
  ) {
    return this.studio.saveDocument(user.userId, projectId, body);
  }

}
