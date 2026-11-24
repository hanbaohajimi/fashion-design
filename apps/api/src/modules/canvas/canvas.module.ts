import { prisma } from "@fashion/db";
import { Module } from "@nestjs/common";
import { ProjectAccessModule } from "../studio/project-access.module";
import { CanvasController } from "./canvas.controller";
import { CANVAS_DB, CanvasService } from "./canvas.service";
@Module({
  imports: [ProjectAccessModule],
  controllers: [CanvasController],
  providers: [CanvasService, { provide: CANVAS_DB, useValue: prisma }],
  exports: [CanvasService],
})
export class CanvasModule {}
