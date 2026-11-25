import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";

import { CurrentUser } from "../auth/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { signUploadSchema } from "./files.schemas";
import { FilesService } from "./files.service";
import { acceptsPngDisplay } from "./heif-display";
import { RateLimit, RateLimitGuard } from "../../security/rate-limit.guard";

const fileIdSchema = z.string().min(1).max(100);
const PRIVATE_NO_STORE = "private, no-store";

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      code: "VALIDATION_ERROR",
      message: result.error.issues[0]?.message ?? "文件请求无效",
    });
  }
  return result.data;
}

@Controller("files")
export class FilesController {
  constructor(
    @Inject(FilesService) private readonly filesService: FilesService,
  ) {}

  @Post("sign-upload")
  @UseGuards(RateLimitGuard)
  @RateLimit({ keyBy: "user", name: "file-sign-upload", limit: 20, windowSeconds: 60, limitEnv: "FILE_UPLOAD_RATE_LIMIT" })
  @Header("Cache-Control", PRIVATE_NO_STORE)
  signUpload(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.filesService.signUpload(
      user.userId,
      parseOrThrow(signUploadSchema, body),
    );
  }

  @Post(":id/complete")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") fileId: string,
  ) {
    return this.filesService.complete(
      user.userId,
      parseOrThrow(fileIdSchema, fileId),
    );
  }

  @Get(":id")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  get(@CurrentUser() user: AuthenticatedUser, @Param("id") fileId: string) {
    return this.filesService.get(
      user.userId,
      parseOrThrow(fileIdSchema, fileId),
    );
  }

  @Get(":id/thumbnail/:size")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async thumbnail(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") fileId: string,
    @Param("size") rawSize: string,
    @Query("inline") inline: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const size = parseOrThrow(z.enum(["256", "1024"]), rawSize);
    const id = parseOrThrow(fileIdSchema, fileId);
    response.setHeader("Cache-Control", PRIVATE_NO_STORE);
    if (inline === "1") {
      const image = await this.filesService.inlineImage(user.userId, id, size);
      response.set("X-Content-Type-Options", "nosniff").type(image.contentType).send(image.body);
      return;
    }
    response.redirect(
      307,
      await this.filesService.thumbnailUrl(user.userId, id, size),
    );
  }

  @Get(":id/content")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async content(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") fileId: string,
    @Query("inline") inline: string | undefined,
    @Res() response: Response,
    @Headers("accept") accept?: string,
  ) {
    const id = parseOrThrow(fileIdSchema, fileId);
    response.setHeader("Cache-Control", PRIVATE_NO_STORE);
    response.vary("Accept");
    const display = acceptsPngDisplay(accept);
    const image = inline === "1" ? await this.filesService.inlineImage(user.userId, id, undefined, display)
      : display ? await this.filesService.displayContent(user.userId, id) : await this.filesService.contentUrl(user.userId, id);
    if (typeof image === "string") response.redirect(307, image);
    else response.set("X-Content-Type-Options", "nosniff").type(image.contentType).send(image.body);
  }
}
