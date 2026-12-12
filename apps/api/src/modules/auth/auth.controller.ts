import type { User } from "@fashion/db";
import { authRequestSchema } from "@fashion/shared";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";

import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_FALLBACK_MAX_AGE_MS,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_MAX_AGE_MS,
} from "./auth.constants";
import { AuthFlowError } from "./auth.errors";
import { AuthService } from "./auth.service";
import type { AuthSession, AuthenticatedUser } from "./auth.types";
import { CurrentUser } from "./current-user.decorator";
import { Public } from "./public.decorator";
import { RateLimit, RateLimitGuard } from "../../security/rate-limit.guard";

const AUTH_CACHE_CONTROL = "private, no-store";

@Controller()
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
  ) {}

  @Public()
  @Post("auth/login")
  @HttpCode(200)
  @Header("Cache-Control", AUTH_CACHE_CONTROL)
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyBy: "login",
    limit: 5,
    name: "auth-login",
    windowSeconds: 60,
  })
  async login(
    @Body() body: unknown,
    @Headers("origin") origin: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ ok: true; projectId?: string; user?: User; showFeatureGuide?: true }> {
    try {
      this.authService.assertAllowedOrigin(origin);
      const parsed = authRequestSchema.safeParse(body);

      if (!parsed.success) {
        throw new BadRequestException({
          code: "INVALID_REQUEST",
          message: "登录请求格式不正确。",
        });
      }

      const input = parsed.data;
      if (input.action === "register" || input.action === "recover") {
        await this.authService.sendPasswordLink(input.action, input.email);
        return { ok: true };
      }
      if (input.action === "set-password") {
        await this.authService.setPasswordFromLink(input.purpose, input.tokenHash, input.password);
        return { ok: true };
      }

      const session =
        input.action === "password"
          ? await this.authService.signInWithPassword(input.email, input.password)
          : await this.refreshFromCookie(request);

      const projectId = await this.authService.getInitialProjectId(
        session.user.id,
      );
      const showFeatureGuide = input.action === "password"
        && await this.authService.claimLoginGuide(session.user.id);
      this.setSessionCookies(response, session);
      return {
        ok: true,
        user: session.user,
        ...(projectId ? { projectId } : {}),
        ...(showFeatureGuide ? { showFeatureGuide: true } : {}),
      };
    } catch (error) {
      if (error instanceof AuthFlowError) {
        const body = { code: error.code, message: error.message };
        switch (error.code) {
          case "INVALID_CREDENTIALS":
          case "INVALID_TOKEN":
          case "TOKEN_EXPIRED":
            throw new UnauthorizedException(body);
          case "AUTH_CONFIGURATION_ERROR":
          case "AUTH_UNAVAILABLE":
            throw new ServiceUnavailableException(body);
          case "AUTH_RATE_LIMITED":
            throw new HttpException(body, 429);
          default:
            throw new BadRequestException(body);
        }
      }

      throw error;
    }
  }

  @Public()
  @Post("auth/logout")
  @HttpCode(204)
  @Header("Cache-Control", AUTH_CACHE_CONTROL)
  async logout(
    @Headers("origin") origin: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.authService.assertAllowedOrigin(origin);
    await this.authService.revokeSession(
      request.cookies?.[ACCESS_TOKEN_COOKIE] as string | undefined,
      request.cookies?.[REFRESH_TOKEN_COOKIE] as string | undefined,
    );
    const commonOptions = this.getSessionCookieOptions();

    response.cookie(ACCESS_TOKEN_COOKIE, "", {
      ...commonOptions,
      maxAge: 0,
    });
    response.cookie(REFRESH_TOKEN_COOKIE, "", {
      ...commonOptions,
      maxAge: 0,
    });
  }

  @Get("me")
  @Header("Cache-Control", AUTH_CACHE_CONTROL)
  async getMe(@CurrentUser() authenticatedUser: AuthenticatedUser): Promise<{ user: User }> {
    return { user: await this.authService.getUser(authenticatedUser.userId) };
  }

  private async refreshFromCookie(request: Request): Promise<AuthSession> {
    const refreshToken = request.cookies?.[REFRESH_TOKEN_COOKIE] as
      string | undefined;

    if (!refreshToken) {
      throw new AuthFlowError("INVALID_TOKEN", "刷新凭证不存在，请重新登录。");
    }

    return this.authService.refreshSession(refreshToken);
  }

  private setSessionCookies(response: Response, session: AuthSession): void {
    const commonOptions = this.getSessionCookieOptions();
    const accessMaxAge = session.expiresAt
      ? Math.max(session.expiresAt * 1000 - Date.now(), 1000)
      : ACCESS_TOKEN_FALLBACK_MAX_AGE_MS;

    response.cookie(ACCESS_TOKEN_COOKIE, session.accessToken, {
      ...commonOptions,
      maxAge: accessMaxAge,
    });
    response.cookie(REFRESH_TOKEN_COOKIE, session.refreshToken, {
      ...commonOptions,
      maxAge: REFRESH_TOKEN_MAX_AGE_MS,
    });
  }

  private getSessionCookieOptions(): {
    readonly httpOnly: true;
    readonly path: "/";
    readonly sameSite: "lax";
    readonly secure: boolean;
  } {
    return {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure:
        process.env.SESSION_COOKIE_SECURE === "true" ||
        process.env.NODE_ENV === "production",
    };
  }
}
