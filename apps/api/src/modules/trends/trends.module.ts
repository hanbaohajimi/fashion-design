import { Module } from "@nestjs/common";
import { TrendRepository } from "./trend-repository";
import {
  TrendAdminController,
  TrendAdminGuard,
  TrendsController,
} from "./trends.controller";
import { TrendsService } from "./trends.service";

@Module({
  controllers: [TrendsController, TrendAdminController],
  providers: [TrendRepository, TrendsService, TrendAdminGuard],
  exports: [TrendsService],
})
export class TrendsModule {}
