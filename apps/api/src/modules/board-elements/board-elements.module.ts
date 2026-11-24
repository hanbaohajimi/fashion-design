import { prisma } from "@fashion/db";
import { Module } from "@nestjs/common";
import { ProjectAccessModule } from "../studio/project-access.module";

import { BoardElementsController } from "./board-elements.controller";
import {
  BOARD_ELEMENTS_DB,
  BoardElementsService,
} from "./board-elements.service";

@Module({
  imports: [ProjectAccessModule],
  controllers: [BoardElementsController],
  providers: [
    BoardElementsService,
    { provide: BOARD_ELEMENTS_DB, useValue: prisma },
  ],
})
export class BoardElementsModule {}
