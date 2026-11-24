import { prisma } from "@fashion/db";
import { Module } from "@nestjs/common";
import { SecurityModule } from "../../security/security.module";
import { FilesModule } from "../files/files.module";
import { ProjectAccessModule } from "../studio/project-access.module";
import { GenerationModule } from "../generation/generation.module";
import { FittingRoomController, FittingRoomModelController } from "./fitting-room.controller";
import { FITTING_ROOM_DB, FittingRoomImages } from "./fitting-room-images";
import { FittingRoomQueue } from "./fitting-room-queue";
import { FittingRoomOutfits } from "./fitting-room-outfits";
import { FittingRoomService } from "./fitting-room.service";

@Module({
  imports: [FilesModule, GenerationModule, ProjectAccessModule, SecurityModule],
  controllers: [FittingRoomController, FittingRoomModelController],
  providers: [{ provide: FITTING_ROOM_DB, useValue: prisma }, FittingRoomService, FittingRoomImages, FittingRoomOutfits, FittingRoomQueue],
})
export class FittingRoomModule {}
