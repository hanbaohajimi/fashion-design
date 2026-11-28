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
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { DesignAssetsService } from "./design-assets.service";
import { acceptsPngDisplay } from "../files/heif-display";

const PRIVATE_NO_STORE = "private, no-store";
const importFileSchema = z.object({
  fileId: z.string().min(1).max(100),
  projectId: z.string().min(1).max(100),
});

@Controller("design-assets")
export class DesignAssetsController {
  constructor(
    @Inject(DesignAssetsService)
    private readonly assets: DesignAssetsService,
  ) {}

  @Post("import")
  async importFile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    const parsed = importFileSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_ASSET_IMPORT",
        message: "设计资产导入参数不合法",
      });
    }
    return this.assets.importFile(
      user.userId,
      parsed.data.projectId,
      parsed.data.fileId,
    );
  }

  @Get(":id/versions")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async versions(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") assetId: string,
    @Query("cursor") cursor?: string,
    @Query("limit") rawLimit?: string,
  ) {
    const parsed = z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .safeParse(rawLimit ?? 10);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_VERSION_PAGE",
        message: "版本分页参数不合法",
      });
    }
    return this.assets.versions(user.userId, assetId, cursor, parsed.data);
  }

  @Get(":id/path")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async path(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") assetId: string,
    @Query("scope") scope?: string,
  ) {
    if (scope === "versions") return this.assets.designProcess(user.userId, assetId);
    return this.assets.path(user.userId, assetId);
  }

  @Get(":id/content")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async content(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") assetId: string,
    @Query("inline") inline: string | undefined,
    @Res() response: Response,
    @Headers("accept") accept?: string,
  ): Promise<void> {
    response.vary("Accept");
    await this.deliverImage(user.userId, assetId, "content", inline === "1", response, acceptsPngDisplay(accept));
  }

  @Get(":id/thumbnail")
  @Header("Cache-Control", PRIVATE_NO_STORE)
  async thumbnail(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") assetId: string,
    @Query("inline") inline: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    await this.deliverImage(user.userId, assetId, "thumbnail", inline === "1", response);
  }

  private async deliverImage(userId: string, assetId: string, variant: "content" | "thumbnail", inline: boolean, response: Response, display = false) {
    response.setHeader("Cache-Control", PRIVATE_NO_STORE);
    const image = inline
      ? await this.assets.inlineImage(userId, assetId, variant, display)
      : display ? await this.assets.displayImage(userId, assetId) : await this.assets.downloadUrl(userId, assetId, variant);
    if (typeof image === "string") response.redirect(307, image);
    else response.set("X-Content-Type-Options", "nosniff").type(image.contentType).send(image.body);
  }

  @Post(":id/restore")
  async restore(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") targetAssetId: string,
    @Body() body: unknown,
  ) {
    const parsed = z
      .object({ currentAssetId: z.string().min(1).max(128), clientRequestId: z.string().trim().min(1).max(128).optional() })
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_RESTORE_REQUEST",
        message: "恢复参数不合法",
      });
    }
    return this.assets.restore(
      user.userId,
      targetAssetId,
      parsed.data.currentAssetId,
      parsed.data.clientRequestId,
    );
  }
}
