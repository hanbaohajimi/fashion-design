import { Prisma, prisma, type User } from "@fashion/db";
import type { PasswordLinkPurpose } from "@fashion/shared";
import { Inject, Injectable } from "@nestjs/common";
import type { User as SupabaseUser } from "@supabase/supabase-js";

import {
  DEFAULT_PROJECT_NAME,
  DEFAULT_WORKSPACE_NAME,
} from "./auth.constants";
import { AuthFlowError } from "./auth.errors";
import type {
  AuthSession,
  AuthenticatedUser,
  VerifiedIdentity,
} from "./auth.types";
import { SupabaseAuthGateway } from "./supabase-auth.gateway";

@Injectable()
export class AuthService {
  constructor(
    @Inject(SupabaseAuthGateway)
    private readonly supabase: SupabaseAuthGateway,
  ) {}

  async sendPasswordLink(action: "register" | "recover", email: string): Promise<void> {
    const redirectTo = `${this.getAppOrigin()}/auth/confirm`;
    if (action === "register") {
      await this.supabase.sendRegistrationLink(email, redirectTo);
      return;
    }
    await this.supabase.sendRecoveryLink(email, redirectTo);
  }

  async setPasswordFromLink(purpose: PasswordLinkPurpose, tokenHash: string, password: string): Promise<void> {
    const user = await this.supabase.setPasswordFromLink(purpose, tokenHash, password);
    // Only the verified email flow can attach a provider identity to a legacy row.
    await this.syncLocalUser(this.toIdentity(user), { allowLegacyLink: true });
  }

  async signInWithPassword(email: string, password: string): Promise<AuthSession> {
    const session = await this.supabase.signInWithPassword(email, password);
    return { ...session, user: await this.syncLocalUser(this.toIdentity(session.user)) };
  }

  async refreshSession(refreshToken: string): Promise<AuthSession> {
    const session = await this.supabase.refreshSession(refreshToken);
    const user = await this.syncLocalUser(this.toIdentity(session.user));

    return {
      ...session,
      user,
    };
  }

  async revokeSession(accessToken?: string, refreshToken?: string): Promise<void> {
    await this.supabase.revokeSession(accessToken, refreshToken);
  }

  async authenticate(accessToken: string): Promise<AuthenticatedUser> {
    const identity = this.toIdentity(
      await this.supabase.verifyAccessToken(accessToken),
    );
    const user = await this.syncLocalUser(identity);

    return {
      authUserId: identity.authUserId,
      email: user.email,
      userId: user.id,
    };
  }

  async getUser(userId: string): Promise<User> {
    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user || user.deletedAt) {
      throw new AuthFlowError(
        "ACCOUNT_DELETED",
        "该账户已被删除，无法继续访问。",
      );
    }

    return user;
  }

  async getInitialProjectId(userId: string): Promise<string | undefined> {
    const project = await prisma.project.findFirst({
      where: {
        deletedAt: null,
        workspace: { ownerId: userId },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    return project?.id;
  }

  async claimLoginGuide(userId: string): Promise<boolean> {
    const result = await prisma.loginGuideRequest.deleteMany({ where: { userId } });
    return result.count > 0;
  }

  assertAllowedOrigin(origin: string | undefined): void {
    const allowedOrigin = this.getAppOrigin();

    if (
      !origin ||
      (origin !== allowedOrigin &&
        !this.isDevelopmentLoopbackAlias(origin, allowedOrigin))
    ) {
      throw new AuthFlowError(
        "INVALID_ORIGIN",
        "请求来源无效，请刷新页面后重试。",
      );
    }
  }

  async syncLocalUser(
    identity: VerifiedIdentity,
    { allowLegacyLink = false }: { allowLegacyLink?: boolean } = {},
  ): Promise<User> {
    try {
      return await this.persistIdentity(identity, allowLegacyLink);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error;
      }
      // A concurrent first login may have created this account after the lookup.
      const account = await prisma.user.findUnique({ where: { authId: identity.authUserId } });
      if (account?.email === identity.email && !account.deletedAt) return account;
      throw this.identityConflict();
    }
  }

  private async persistIdentity(identity: VerifiedIdentity, allowLegacyLink: boolean): Promise<User> {
    const existingByAuthId = await prisma.user.findUnique({
      where: { authId: identity.authUserId },
    });

    if (existingByAuthId?.deletedAt) {
      throw new AuthFlowError(
        "ACCOUNT_DELETED",
        "该账户已被删除，无法继续登录。",
      );
    }

    if (existingByAuthId) {
      const data = {
        ...(existingByAuthId.email !== identity.email ? { email: identity.email } : {}),
        ...(identity.avatar && existingByAuthId.avatar !== identity.avatar ? { avatar: identity.avatar } : {}),
        ...(identity.name && existingByAuthId.name !== identity.name ? { name: identity.name } : {}),
      };
      if (Object.keys(data).length === 0) return existingByAuthId;
      return prisma.user.update({ where: { id: existingByAuthId.id }, data });
    }

    const [existingByEmail, otherMatch] = await prisma.user.findMany({
      where: { email: { equals: identity.email, mode: "insensitive" } },
      take: 2,
    });
    if (otherMatch) throw this.identityConflict();

    if (existingByEmail?.deletedAt) {
      throw new AuthFlowError(
        "ACCOUNT_DELETED",
        "该账户已被删除，无法继续登录。",
      );
    }

    if (existingByEmail) {
      if (existingByEmail.authId === identity.authUserId) return existingByEmail;
      if (existingByEmail.authId !== null) throw this.identityConflict();
      if (!allowLegacyLink) {
        throw new AuthFlowError("INVALID_TOKEN", "请通过原邮箱完成首次设密后再登录。");
      }
      return this.linkLegacyIdentity(existingByEmail.id, identity);
    }

    return prisma.user.create({
      data: {
        authId: identity.authUserId,
        email: identity.email,
        ...(identity.avatar ? { avatar: identity.avatar } : {}),
        ...(identity.name ? { name: identity.name } : {}),
        ownedWorkspaces: {
          create: {
            name: DEFAULT_WORKSPACE_NAME,
            projects: {
              create: { name: DEFAULT_PROJECT_NAME },
            },
          },
        },
      },
    });
  }

  private async linkLegacyIdentity(userId: string, identity: VerifiedIdentity): Promise<User> {
    return prisma.$transaction(async (transaction) => {
      // Claim the unlinked account and provision its workspace together.
      const linked = await transaction.user.updateMany({
        where: { id: userId, authId: null, deletedAt: null },
        data: {
          authId: identity.authUserId,
          email: identity.email,
          ...(identity.avatar ? { avatar: identity.avatar } : {}),
          ...(identity.name ? { name: identity.name } : {}),
        },
      });
      const user = await transaction.user.findUnique({ where: { id: userId } });
      if (!user || user.deletedAt) {
        throw new AuthFlowError("ACCOUNT_DELETED", "该账户已被删除，无法继续登录。");
      }
      if (user.authId !== identity.authUserId) throw this.identityConflict();

      if (linked.count && !(await transaction.workspace.count({ where: { ownerId: userId } }))) {
        await transaction.workspace.create({
          data: {
            name: DEFAULT_WORKSPACE_NAME,
            ownerId: userId,
            projects: { create: { name: DEFAULT_PROJECT_NAME } },
          },
        });
      }
      return user;
    });
  }

  private identityConflict(): AuthFlowError {
    return new AuthFlowError("INVALID_TOKEN", "该邮箱已绑定其他登录身份，请使用原身份登录。");
  }

  private getAppOrigin(): string {
    const appOrigin = process.env.APP_ORIGIN;

    if (!appOrigin) {
      throw new AuthFlowError(
        "AUTH_CONFIGURATION_ERROR",
        "APP_ORIGIN 未配置，认证回调无法安全运行。",
      );
    }

    return appOrigin.replace(/\/$/u, "");
  }

  private isDevelopmentLoopbackAlias(
    candidateOrigin: string,
    allowedOrigin: string,
  ): boolean {
    if (process.env.NODE_ENV === "production") {
      return false;
    }

    try {
      const candidate = new URL(candidateOrigin);
      const allowed = new URL(allowedOrigin);
      const normalizeHost = (hostname: string): string =>
        hostname.toLowerCase().replace(/^\[|\]$/gu, "");
      const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1"]);
      const candidateHost = normalizeHost(candidate.hostname);
      const allowedHost = normalizeHost(allowed.hostname);

      return (
        loopbackHosts.has(candidateHost) &&
        loopbackHosts.has(allowedHost) &&
        candidate.protocol === allowed.protocol &&
        candidate.port === allowed.port
      );
    } catch {
      return false;
    }
  }

  private toIdentity(user: SupabaseUser): VerifiedIdentity {
    if (!user.email) {
      throw new AuthFlowError(
        "INVALID_TOKEN",
        "登录凭证缺少邮箱信息，请重新登录。",
      );
    }

    const name = this.readMetadataString(user.user_metadata, [
      "name",
      "full_name",
    ]);
    const avatar = this.readMetadataString(user.user_metadata, [
      "avatar_url",
      "picture",
    ]);

    return {
      authUserId: user.id,
      email: user.email.toLowerCase(),
      ...(name ? { name } : {}),
      ...(avatar ? { avatar } : {}),
    };
  }

  private readMetadataString(
    metadata: Record<string, unknown>,
    keys: readonly string[],
  ): string | undefined {
    for (const key of keys) {
      const value = metadata[key];

      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 500);
      }
    }

    return undefined;
  }
}
