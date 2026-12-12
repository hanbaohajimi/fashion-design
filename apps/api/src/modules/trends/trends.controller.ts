import {
  BadRequestException,
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { trendYearSchema, type PublishedTrendReport } from "@fashion/shared";
import { CurrentUser } from "../auth/current-user.decorator";
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from "../auth/auth.types";
import { TrendsService } from "./trends.service";
import { validateImport } from "./trend-validation";

const yearParam = z
  .string()
  .regex(/^\d{4}$/u)
  .transform(Number)
  .pipe(trendYearSchema);
const versionParam = z
  .string()
  .regex(/^[1-9]\d*$/u)
  .transform(Number)
  .pipe(z.int32().positive());
const changeRequest = z.strictObject({
  expectedVersion: z.int32().positive().nullable(),
});

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success)
    throw new BadRequestException("请检查报告年份、版本和当前版本号。");
  return result.data;
}

function respond(response: Response, report: PublishedTrendReport) {
  response
    .set("Cache-Control", "private, no-cache")
    .vary("Cookie")
    .set("ETag", `"${report.year}-${report.version}-${report.sha256}"`)
    .json(report);
}

@Controller("trends/reports")
export class TrendsController {
  constructor(@Inject(TrendsService) private readonly trends: TrendsService) {}

  @Get("current")
  async current(@Res() response: Response) {
    respond(response, await this.trends.read());
  }

  @Get(":year")
  async read(@Param("year") year: string, @Res() response: Response) {
    respond(response, await this.trends.read(parse(yearParam, year)));
  }
}

@Injectable()
export class TrendAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const user = context.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    const allowed = (process.env.TREND_REPORT_ADMIN_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (!user || !allowed.includes(user.userId))
      throw new ForbiddenException("仅报告管理员可以执行此操作。");
    return true;
  }
}

@UseGuards(TrendAdminGuard)
@Controller("trends/reports")
export class TrendAdminController {
  constructor(@Inject(TrendsService) private readonly trends: TrendsService) {}

  @Post("validate")
  @HttpCode(200)
  validate(@Body() input: unknown) {
    return validateImport(input).checks;
  }

  @Post("import")
  @HttpCode(200)
  importDraft(@Body() input: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.trends.importDraft(input, user.userId);
  }

  @Get(":year/versions")
  @Header("Cache-Control", "private, no-store")
  versions(@Param("year") year: string) {
    return this.trends.list(parse(yearParam, year));
  }

  @Get(":year/versions/:version")
  @Header("Cache-Control", "private, no-store")
  preview(@Param("year") year: string, @Param("version") version: string) {
    return this.trends.preview(
      parse(yearParam, year),
      parse(versionParam, version),
    );
  }

  @Post(":year/versions/:version/:action")
  @HttpCode(200)
  change(
    @Param("year") year: string,
    @Param("version") version: string,
    @Param("action") action: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.trends.change(parse(z.enum(["publish", "rollback"]), action), {
      year: parse(yearParam, year),
      version: parse(versionParam, version),
      expectedVersion: parse(changeRequest, body).expectedVersion,
      authorId: user.userId,
    });
  }
}
