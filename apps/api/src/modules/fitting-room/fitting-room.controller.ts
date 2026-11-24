import {
  fittingFrontCreateSchema, fittingFrontLookupSchema, fittingImageQuerySchema,
  fittingItemAddSchema, fittingModelBindSchema, fittingModelQuerySchema, fittingModelSaveSchema,
  fittingOrbitCreateSchema, fittingProjectImageSchema,
} from "@fashion/shared";
import {
  BadRequestException, Body, Controller, Get, Header, Inject, Param, Patch, Post, Query, StreamableFile, UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { RateLimit, RateLimitGuard } from "../../security/rate-limit.guard";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { Public } from "../auth/public.decorator";
import { FittingRoomImages } from "./fitting-room-images";
import { FittingRoomService } from "./fitting-room.service";

function read<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const value = schema.safeParse(input);
  if (!value.success) throw new BadRequestException(value.error.issues.map(issue => issue.message).join("；"));
  return value.data;
}
function image(file: { bytes: Buffer; mimeType: string }) {
  return new StreamableFile(file.bytes, { type: file.mimeType, length: file.bytes.length });
}

@Controller("fitting-room")
export class FittingRoomModelController {
  constructor(
    @Inject(FittingRoomImages) private readonly images: FittingRoomImages,
    @Inject(FittingRoomService) private readonly room: FittingRoomService,
  ) {}

  @Get("models")
  @Header("Cache-Control", "private, no-store")
  models(@CurrentUser() user: AuthenticatedUser, @Query() query: unknown) {
    return this.images.models(user.userId, read(fittingModelQuerySchema, query).cursor);
  }

  @Post("models")
  save(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.images.saveModel(user.userId, read(fittingModelSaveSchema, body));
  }

  @Patch("models/:id/archive")
  archive(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    read(z.object({ requestKey: z.string().min(8).max(200) }).strict(), body);
    return this.images.archiveModel(user.userId, id);
  }

  @Get("models/default/preview")
  @Header("Cache-Control", "private, max-age=86400")
  @Header("X-Content-Type-Options", "nosniff")
  async defaultPreview() {
    return image({ bytes: await this.images.readDefault(), mimeType: "image/webp" });
  }

  @Get("models/default/figure")
  @Header("Cache-Control", "private, max-age=86400")
  @Header("X-Content-Type-Options", "nosniff")
  async defaultFigure() {
    return image({ bytes: await this.images.readDefaultFigure(), mimeType: "image/webp" });
  }

  @Get("models/:id/preview")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async preview(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Query("thumbnail") thumbnail?: string) {
    return image(await this.images.modelImage(user.userId, id, thumbnail === "1"));
  }

  @Public()
  @Get("provider-input/:id")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async providerInput(@Param("id") id: string, @Query("key") key: unknown) {
    return image(await this.room.providerInput(id, key));
  }
}

@Controller("projects/:projectId/fitting-room")
export class FittingRoomController {
  constructor(
    @Inject(FittingRoomService) private readonly room: FittingRoomService,
    @Inject(FittingRoomImages) private readonly images: FittingRoomImages,
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  summary(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string) {
    return this.room.summary(user.userId, project);
  }

  @Get("images")
  projectImages(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Query() query: unknown) {
    const { kind, usage, cursor } = read(fittingImageQuerySchema, query);
    return this.images.projectImages(user.userId, project, kind, usage, cursor);
  }

  @Get("images/:kind/:id")
  projectImage(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Param() params: { kind: string; id: string }) {
    return this.room.image(user.userId, project, read(fittingProjectImageSchema, { kind: params.kind, id: params.id }));
  }


  @Get("figures/:id")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async figure(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Param("id") id: string) {
    return image(await this.images.figure(user.userId, project, id));
  }

  @Post("items")
  addItem(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Body() body: unknown) {
    return this.room.addItem(user.userId, project, read(fittingItemAddSchema, body));
  }

  @Post("outfits")
  saveOutfit(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Body() body: unknown) {
    return this.room.saveSet(user.userId, project, body);
  }

  @Post("models/bind")
  bindModel(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Body() body: unknown) {
    return this.images.bind(user.userId, project, read(fittingModelBindSchema, body).model);
  }

  @Get("models/:id")
  model(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Param("id") id: string) {
    return this.images.boundModel(user.userId, project, id);
  }

  @Get("front")
  @Header("Cache-Control", "private, no-store")
  front(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Query() query: unknown) {
    return this.room.front(user.userId, project, read(fittingFrontLookupSchema, query));
  }

  @Post("front")
  @UseGuards(RateLimitGuard)
  @RateLimit({ keyBy: "user", name: "fitting-room-front", limit: 20, windowSeconds: 60 * 60, limitEnv: "FITTING_ROOM_FRONT_RATE_LIMIT" })
  createFront(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Body() body: unknown) {
    return this.room.createFront(user.userId, project, read(fittingFrontCreateSchema, body));
  }

  @Post("orbits")
  @UseGuards(RateLimitGuard)
  @RateLimit({ keyBy: "user", name: "fitting-room-orbit", limit: 10, windowSeconds: 60 * 60, limitEnv: "FITTING_ROOM_ORBIT_RATE_LIMIT" })
  createOrbit(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Body() body: unknown) {
    return this.room.createOrbit(user.userId, project, read(fittingOrbitCreateSchema, body));
  }

  @Get("orbits/:id/manifest")
  @Header("Cache-Control", "private, no-store")
  manifest(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Param("id") id: string) {
    return this.room.player(user.userId, project, id);
  }

  @Get("orbits/:id/frames/:frame")
  @Header("Cache-Control", "private, max-age=300")
  @Header("X-Content-Type-Options", "nosniff")
  async frames(@CurrentUser() user: AuthenticatedUser, @Param("projectId") project: string, @Param("id") id: string,
    @Param("frame") frame: string, @Query("atlas") atlas?: string, @Query("scene") scene?: string) {
    return image(await this.room.playerImage(user.userId, project, id, frame, atlas ?? (scene ? "original" : undefined)));
  }
}
