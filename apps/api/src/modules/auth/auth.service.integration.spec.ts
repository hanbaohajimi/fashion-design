import { prisma } from "@fashion/db";
import { afterAll, describe, expect, it, vi } from "vitest";

import { AuthFlowError } from "./auth.errors";
import { AuthService } from "./auth.service";
import { SupabaseAuthGateway } from "./supabase-auth.gateway";

const gateway = {} as SupabaseAuthGateway;
const authService = new AuthService(gateway);

describe("AuthService local user synchronization", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("creates one local user and one default workspace on first login", async () => {
    const suffix = crypto.randomUUID();
    const authUserId = `auth-${suffix}`;
    const email = `auth-${suffix}@example.com`;

    const user = await authService.syncLocalUser({
      authUserId,
      email,
      name: "Pattern Designer",
    });

    try {
      const stored = await prisma.user.findUnique({
        where: { authId: authUserId },
        include: { ownedWorkspaces: { include: { projects: true } } },
      });

      expect(stored).toMatchObject({
        authId: authUserId,
        email,
        name: "Pattern Designer",
      });
      expect(stored?.ownedWorkspaces).toHaveLength(1);
      expect(stored?.ownedWorkspaces[0]?.name).toBe("我的工作区");
      expect(stored?.ownedWorkspaces[0]?.projects).toHaveLength(1);
      expect(stored?.ownedWorkspaces[0]?.projects[0]?.name).toBe(
        "我的第一个设计项目",
      );

      const secondSync = await authService.syncLocalUser({
        authUserId,
        email,
        name: "Pattern Designer",
      });
      const workspaceCount = await prisma.workspace.count({
        where: { ownerId: user.id },
      });

      expect(secondSync.id).toBe(user.id);
      expect(workspaceCount).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("rejects a valid external identity when the local user is soft-deleted", async () => {
    const suffix = crypto.randomUUID();
    const localUser = await prisma.user.create({
      data: {
        authId: `deleted-auth-${suffix}`,
        deletedAt: new Date(),
        email: `deleted-${suffix}@example.com`,
      },
    });

    try {
      await expect(
        authService.syncLocalUser({
          authUserId: localUser.authId ?? "",
          email: localUser.email,
        }),
      ).rejects.toEqual(
        new AuthFlowError("ACCOUNT_DELETED", "该账户已被删除，无法继续登录。"),
      );
    } finally {
      await prisma.user.delete({ where: { id: localUser.id } });
    }
  });

  it("keeps the original external binding when another identity has the same email", async () => {
    const suffix = crypto.randomUUID();
    const user = await prisma.user.create({
      data: { authId: `original-${suffix}`, email: `binding-${suffix}@example.com` },
    });
    try {
      await expect(authService.syncLocalUser({ authUserId: `other-${suffix}`, email: user.email }))
        .rejects.toMatchObject({ code: "INVALID_TOKEN" });
      expect(await prisma.user.findUnique({ where: { id: user.id } })).toMatchObject({ authId: user.authId });
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it.each([true, false])("设密后继续使用旧账号和原项目（已有绑定 %s）", async (linked) => {
    const id = crypto.randomUUID();
    const identity = {
      id, email: `setup-${id}@example.com`, user_metadata: {},
      email_confirmed_at: new Date().toISOString(),
    };
    const owner = await prisma.user.create({
      data: {
        authId: linked ? id : null,
        email: linked ? identity.email : identity.email.toUpperCase(),
        ownedWorkspaces: { create: {
          name: "原工作区",
          projects: { create: { name: "原项目" } },
        } },
      },
      include: { ownedWorkspaces: { include: { projects: true } } },
    });
    const gateway = {
      setPasswordFromLink: vi.fn().mockResolvedValue(identity),
      signInWithPassword: vi.fn().mockResolvedValue({
        user: identity, accessToken: "test-access", refreshToken: "test-refresh",
      }),
    };
    const service = new AuthService(gateway as unknown as SupabaseAuthGateway);
    try {
      if (!linked) {
        await expect(service.signInWithPassword(identity.email, "Test-password")).rejects.toMatchObject({
          code: "INVALID_TOKEN",
        });
        expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).authId).toBeNull();
      }
      await service.setPasswordFromLink(linked ? "recovery" : "signup", "a".repeat(64), "Test-password");
      const session = await service.signInWithPassword(identity.email, "Test-password");

      expect(session.user.id).toBe(owner.id);
      expect(session.user.authId).toBe(id);
      expect(session.user.email).toBe(identity.email);
      expect(await service.getInitialProjectId(owner.id)).toBe(owner.ownedWorkspaces[0]?.projects[0]?.id);
      expect(await prisma.workspace.count({ where: { ownerId: owner.id } })).toBe(1);
      expect(await prisma.project.count({ where: { workspace: { ownerId: owner.id } } })).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: owner.id } });
    }
  });

  it.each([true, false])("concurrent verified identities share one workspace (legacy account: %s)", async (legacy) => {
    const suffix = crypto.randomUUID();
    const email = `initial-${suffix}@example.com`;
    if (legacy) await prisma.user.create({ data: { email } });
    const identity = { authUserId: `new-${suffix}`, email };
    try {
      const accounts = await Promise.all(
        Array.from({ length: 4 }, () => authService.syncLocalUser(identity, { allowLegacyLink: legacy })),
      );
      const userId = accounts[0]?.id;
      if (!userId) throw new Error("首登用户未创建");
      expect(new Set(accounts.map(account => account.id)).size).toBe(1);
      expect(await prisma.workspace.count({ where: { ownerId: userId } })).toBe(1);
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  });
});
