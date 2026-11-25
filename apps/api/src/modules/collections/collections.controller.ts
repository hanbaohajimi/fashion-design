import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import type { ZodType } from "zod";
import { z } from "zod";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import {
  collectionRetrySchema,
  createCollectionLookSchema,
  createCollectionSchema,
  forceKeepCollectionLookSchema,
  updateCollectionSchema,
  updateDnaSchema,
} from "./collections.schemas";
import { CollectionsService } from "./collections.service";
import { RateLimit, RateLimitGuard } from "../../security/rate-limit.guard";

@Controller("collections")
export class CollectionsController {
  constructor(
    @Inject(CollectionsService)
    private readonly collections: CollectionsService,
  ) {}

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown, @Headers("prefer") prefer?: string) {
    const input = this.parse(
      createCollectionSchema,
      body,
      "INVALID_COLLECTION_REQUEST",
      "建系列参数不合法",
    );
    return this.collections.createFromHero(
      user.userId,
      input.heroAssetId,
      input.sourceGarmentType,
      input.name,
      input.projectId,
      input.deferExtraction === true || (prefer ?? "").split(",").some(value => value.trim().toLowerCase() === "respond-async"),
    );
  }

  @Get("by-hero/:heroAssetId")
  async byHero(
    @CurrentUser() user: AuthenticatedUser,
    @Param("heroAssetId") heroAssetId: string,
    @Query("view") view?: string,
    @Query("projectId") projectId?: string,
  ) {
    if (view === "identity") {
      const id = this.parse(z.string().min(1).max(128), projectId, "INVALID_PROJECT_ID", "请选择当前项目");
      return this.collections.heroIdentity(user.userId, id, heroAssetId);
    }
    return this.collections.getByHero(user.userId, heroAssetId);
  }

  @Get()
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string | undefined,
    @Query("view") view?: string,
    @Query("q") q?: string,
    @Query("limit") limit?: string,
    @Query("cursor") cursor?: string,
  ) {
    const parsed = z.string().min(1).max(128).safeParse(projectId);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_PROJECT_ID",
        message: "缺少有效的 projectId",
      });
    }
    return view === "directory" ? this.collections.directory(user.userId, parsed.data, { q, limit, cursor })
      : this.collections.list(user.userId, parsed.data);
  }

  @Get(":id")
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
  ) {
    return this.collections.get(user.userId, collectionId);
  }

  @Patch(":id")
  async update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Body() body: unknown,
  ) {
    const input = this.parse(
      updateCollectionSchema,
      body,
      "INVALID_COLLECTION_UPDATE",
      "系列更新参数不合法",
    );
    return this.collections.update(user.userId, collectionId, input);
  }

  @Get(":id/consistency")
  async consistency(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Query("view") view?: string,
  ) {
    if (view === "looks") return this.collections.getLookSummary(user.userId, collectionId);
    return this.collections.getConsistency(user.userId, collectionId);
  }

  @Post(":id/looks")
  @HttpCode(202)
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyBy: "user",
    limit: 20,
    name: "generation-create",
    windowSeconds: 60 * 60,
  })
  async createLook(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<{ task_id: string }> {
    const input = this.parse(
      createCollectionLookSchema,
      body,
      "INVALID_COLLECTION_LOOK_REQUEST",
      "系列 Look 生成参数不合法",
    );
    const parsedKey = z
      .string()
      .trim()
      .min(8)
      .max(200)
      .safeParse(idempotencyKey);
    if (!parsedKey.success) {
      throw new BadRequestException({
        code: "INVALID_IDEMPOTENCY_KEY",
        message: "缺少有效的 Idempotency-Key 请求头",
      });
    }
    const result = await this.collections.createLook(
      user.userId,
      collectionId,
      input,
      parsedKey.data,
    );
    return { task_id: result.taskId };
  }

  @Patch(":id/looks/:assetId/keep")
  async forceKeep(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Param("assetId") assetId: string,
    @Body() body: unknown,
  ) {
    this.parse(
      forceKeepCollectionLookSchema,
      body,
      "INVALID_FORCE_KEEP_REQUEST",
      "强制保留参数不合法",
    );
    return this.collections.forceKeep(user.userId, collectionId, assetId);
  }

  @Post(":id/looks/:assetId/similarity/retry")
  @HttpCode(202)
  async retryLookSimilarity(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Param("assetId") assetId: string,
    @Body() body: unknown,
  ) {
    const input = this.parse(collectionRetrySchema, body, "INVALID_SIMILARITY_RETRY", "请核对款式相似度分析的当前版本");
    return this.collections.retryLookSimilarity(user.userId, collectionId, assetId, input.expectedUpdatedAt);
  }

  @Patch(":id/dna")
  async updateDna(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") collectionId: string,
    @Body() body: unknown,
  ) {
    const input = this.parse(
      updateDnaSchema,
      body,
      "INVALID_DNA_UPDATE",
      "DNA 更新参数不合法",
    );
    return this.collections.updateDna(user.userId, collectionId, input);
  }

  @Post(":id/dna/extraction")
  @HttpCode(202)
  async retryExtraction(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const input = this.parse(collectionRetrySchema, body, "INVALID_DNA_EXTRACTION_RETRY", "请核对系列 DNA 的当前版本");
    return this.collections.retryExtraction(user.userId, id, input.expectedUpdatedAt);
  }

  private parse<T>(
    schema: ZodType<T>,
    value: unknown,
    code: string,
    message: string,
  ): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException({ code, message });
    }
    return parsed.data;
  }
}
