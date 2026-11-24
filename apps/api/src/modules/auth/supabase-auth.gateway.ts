import type { PasswordLinkPurpose } from "@fashion/shared";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import {
  createClient,
  type AuthError,
  type SupabaseClient,
  type User as SupabaseUser,
} from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";

import { AuthFlowError } from "./auth.errors";

interface SupabaseSessionResult {
  readonly accessToken: string;
  readonly expiresAt: number | undefined;
  readonly refreshToken: string;
  readonly user: SupabaseUser;
}

@Injectable()
export class SupabaseAuthGateway {
  private claimsClient?: SupabaseClient;

  async signInWithPassword(email: string, password: string): Promise<SupabaseSessionResult> {
    const { data, error } = await this.createAuthClient().auth.signInWithPassword({ email, password });
    this.assertProviderAvailable(error);
    if (error || !data.session || !data.user?.email_confirmed_at) {
      throw new AuthFlowError("INVALID_CREDENTIALS", "邮箱或密码不正确。首次使用或忘记密码时，可先设置密码。");
    }
    return this.toSessionResult(data.session, data.user);
  }

  async sendRegistrationLink(email: string, redirectTo: string): Promise<void> {
    // The mailbox owner chooses the real password after proving email ownership.
    const { data, error } = await this.createAuthClient().auth.signUp({
      email,
      password: `Aa1!${randomBytes(32).toString("base64url")}`,
      options: { emailRedirectTo: redirectTo },
    });
    this.assertProviderAvailable(error);
    if (data.session) {
      throw new AuthFlowError("AUTH_CONFIGURATION_ERROR", "账号注册暂不可用，请联系管理员。");
    }
    if (error && error.code !== "user_already_exists" && error.code !== "email_exists") {
      throw new AuthFlowError("EMAIL_SEND_FAILED", "注册邮件发送失败，请稍后重试。");
    }
  }

  async sendRecoveryLink(email: string, redirectTo: string): Promise<void> {
    const { error } = await this.createAuthClient().auth.resetPasswordForEmail(email, { redirectTo });
    this.assertProviderAvailable(error);
    if (error && error.code !== "user_not_found") {
      throw new AuthFlowError("EMAIL_SEND_FAILED", "设密邮件发送失败，请稍后重试。");
    }
  }

  async setPasswordFromLink(
    purpose: PasswordLinkPurpose,
    tokenHash: string,
    password: string,
  ): Promise<SupabaseUser> {
    // verifyOtp sets session state inside the SDK. Scope it to this request.
    const { auth } = this.createAuthClient();
    const { data, error } = await auth.verifyOtp({
      token_hash: tokenHash,
      type: purpose,
    });
    this.assertProviderAvailable(error);
    if (error || !data.session || !data.user?.email_confirmed_at) {
      throw new AuthFlowError("INVALID_TOKEN", "链接无效、已使用或已过期，请重新发送。");
    }
    const updated = await auth.updateUser({ password });
    if (updated.error?.code === "same_password") {
      throw new AuthFlowError("PASSWORD_UPDATE_FAILED", "新密码与原密码相同，请用原密码登录，或重新发送设密链接。");
    }
    if (updated.error || updated.data.user?.id !== data.user.id) {
      throw new AuthFlowError("PASSWORD_UPDATE_FAILED", "暂时无法保存密码，请重新发送设密链接。");
    }
    return updated.data.user;
  }

  private assertProviderAvailable(error: AuthError | null): void {
    if (!error) return;
    if (error.status === 429) {
      throw new AuthFlowError("AUTH_RATE_LIMITED", "请求过于频繁，请稍后重试。");
    }
    if (!error.status || error.status >= 500) {
      throw new AuthFlowError("AUTH_UNAVAILABLE", "认证服务暂时不可用，请稍后重试。");
    }
  }

  async refreshSession(refreshToken: string): Promise<SupabaseSessionResult> {
    const { data, error } = await this.createAuthClient().auth.refreshSession({
      refresh_token: refreshToken,
    });

    if (error || !data.session || !data.user) {
      throw this.mapTokenError(error?.message);
    }

    return this.toSessionResult(data.session, data.user);
  }

  async revokeSession(accessToken?: string, refreshToken?: string): Promise<void> {
    if (!accessToken && !refreshToken) return;
    const { auth } = this.createAuthClient();
    const unavailable = () => new ServiceUnavailableException("暂时无法结束登录会话，请稍后重试。");

    if (accessToken) {
      const { error } = await auth.admin.signOut(accessToken, "local");
      if (!error) return;
      if (![401, 403, 404].includes(error.status ?? 0)) throw unavailable();
    }

    if (!refreshToken) return;
    const { data, error } = await auth.refreshSession({ refresh_token: refreshToken });
    if (error) {
      if ([400, 401, 403, 404].includes(error.status ?? 0)) return;
      throw unavailable();
    }
    if (!data.session) return;
    const revoked = await auth.admin.signOut(data.session.access_token, "local");
    if (revoked.error && ![401, 403, 404].includes(revoked.error.status ?? 0)) throw unavailable();
  }

  async verifyAccessToken(accessToken: string): Promise<SupabaseUser> {
    const { auth } = this.claimsClient ??= this.createAuthClient();
    const { data, error } = await auth.getClaims(accessToken);
    const claims = data?.claims;

    if (error || !claims?.sub || typeof claims.email !== "string") {
      throw this.mapTokenError(error?.message);
    }

    const metadata =
      typeof claims.user_metadata === "object" && claims.user_metadata
        ? claims.user_metadata
        : {};

    return {
      id: claims.sub,
      app_metadata: {},
      aud: typeof claims.aud === "string" ? claims.aud : "authenticated",
      created_at: "",
      email: claims.email,
      user_metadata: metadata,
    };
  }

  private createAuthClient(): SupabaseClient {
    const url = process.env.SUPABASE_URL;
    const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;

    if (!url || !publishableKey) {
      throw new AuthFlowError(
        "AUTH_CONFIGURATION_ERROR",
        "Supabase Auth 未配置，请检查 SUPABASE_URL 和 SUPABASE_PUBLISHABLE_KEY。",
      );
    }

    return createClient(url, publishableKey, {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        persistSession: false,
      },
    });

  }

  private mapTokenError(message?: string): AuthFlowError {
    const expired = message?.toLowerCase().includes("expired") ?? false;

    return new AuthFlowError(
      expired ? "TOKEN_EXPIRED" : "INVALID_TOKEN",
      expired ? "登录已过期，请重新登录。" : "登录凭证无效，请重新登录。",
    );
  }

  private toSessionResult(
    session: {
      access_token: string;
      expires_at?: number;
      refresh_token: string;
    },
    user: SupabaseUser,
  ): SupabaseSessionResult {
    return {
      accessToken: session.access_token,
      expiresAt: session.expires_at,
      refreshToken: session.refresh_token,
      user,
    };
  }
}
