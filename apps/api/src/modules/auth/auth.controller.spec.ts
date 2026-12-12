import type { User } from "@fashion/db";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { AppModule } from "../../app.module";
import { AuthService } from "./auth.service";
import { AuthFlowError } from "./auth.errors";
import { AUDIT_DB } from "../../security/audit.interceptor";
import { RATE_LIMIT_STORE } from "../../security/rate-limit.guard";

const user: User = {
  id: "cm1234567890123456789012",
  authId: "supabase-user-id",
  avatar: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  deletedAt: null,
  email: "designer@example.com",
  name: "Designer",
};

describe("authentication HTTP contract", () => {
  let app: INestApplication;
  const authService = {
    assertAllowedOrigin: vi.fn(),
    authenticate: vi.fn(),
    getUser: vi.fn(),
    getInitialProjectId: vi.fn(),
    claimLoginGuide: vi.fn(),
    refreshSession: vi.fn(),
    revokeSession: vi.fn(),
    sendPasswordLink: vi.fn(),
    setPasswordFromLink: vi.fn(),
    signInWithPassword: vi.fn(),
  };

  beforeAll(async () => {
    process.env.APP_ORIGIN = "http://localhost:3000";
    process.env.SESSION_COOKIE_SECURE = "false";

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AuthService)
      .useValue(authService)
      .overrideProvider(RATE_LIMIT_STORE)
      .useValue({
        consume: vi.fn().mockResolvedValue({
          count: 1,
          retryAfterSeconds: 60,
        }),
      })
      .overrideProvider(AUDIT_DB)
      .useValue({
        auditLog: { create: vi.fn().mockResolvedValue({}) },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    authService.assertAllowedOrigin.mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 401 for GET /me without a session", async () => {
    const response = await request(app.getHttpServer()).get("/me").expect(401);

    expect(response.body).toMatchObject({
      code: "INVALID_TOKEN",
    });
  });

  it("returns the local user after authentication", async () => {
    authService.authenticate.mockResolvedValue({
      authUserId: "supabase-user-id",
      email: user.email,
      userId: user.id,
    });
    authService.getUser.mockResolvedValue(user);

    const response = await request(app.getHttpServer())
      .get("/me")
      .set("Cookie", "fashion_access_token=valid-token")
      .expect(200);

    expect(response.body).toEqual({
      user: { ...user, createdAt: user.createdAt.toISOString() },
    });
  });

  it("signs in with a password and writes both tokens as HttpOnly cookies", async () => {
    authService.signInWithPassword.mockResolvedValue({
      accessToken: "access-token-value",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      refreshToken: "refresh-token-value",
      user,
    });
    authService.getInitialProjectId.mockResolvedValue("project-first");

    const response = await request(app.getHttpServer())
      .post("/auth/login")
      .set("Origin", "http://localhost:3000")
      .send({
        action: "password",
        email: " Designer@Example.com ",
        password: " 示例密码-13 ",
      })
      .expect(200);

    const cookies = response.headers["set-cookie"] as unknown as string[];
    expect(cookies).toHaveLength(2);
    expect(cookies.join("\n")).toContain("fashion_access_token=");
    expect(cookies.join("\n")).toContain("fashion_refresh_token=");
    expect(cookies.every((cookie) => cookie.includes("HttpOnly"))).toBe(true);
    expect(cookies.every((cookie) => cookie.includes("SameSite=Lax"))).toBe(
      true,
    );
    expect(response.body).not.toHaveProperty("accessToken");
    expect(response.body).not.toHaveProperty("refreshToken");
    expect(response.body.projectId).toBe("project-first");
    expect(response.body).not.toHaveProperty("showFeatureGuide");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(authService.signInWithPassword).toHaveBeenCalledWith(user.email, " 示例密码-13 ");
    expect(authService.sendPasswordLink).not.toHaveBeenCalled();
  });

  it("only offers the requested guide on the first successful password login", async () => {
    const session = { accessToken: "access", refreshToken: "refresh", user };
    authService.signInWithPassword.mockResolvedValue(session);
    authService.refreshSession.mockResolvedValue(session);
    authService.claimLoginGuide.mockResolvedValueOnce(true).mockResolvedValue(false);
    const login = () => request(app.getHttpServer()).post("/auth/login").set("Origin", "http://localhost:3000");
    const refresh = await login().set("Cookie", "fashion_refresh_token=refresh").send({ action: "refresh" }).expect(200);
    expect(refresh.body).not.toHaveProperty("showFeatureGuide");
    expect(authService.claimLoginGuide).not.toHaveBeenCalled();
    const input = { action: "password", email: user.email, password: "example-password" };
    const first = await login().send(input).expect(200);
    expect(first.body.showFeatureGuide).toBe(true);
    expect(authService.claimLoginGuide).toHaveBeenCalledWith(user.id);
    const next = await login().send(input).expect(200);
    expect(next.body).not.toHaveProperty("showFeatureGuide");
  });

  it("responds to invalid credentials without issuing cookies", async () => {
    authService.signInWithPassword.mockRejectedValueOnce(
      new AuthFlowError("INVALID_CREDENTIALS", "邮箱或密码不正确。"),
    );
    const response = await request(app.getHttpServer()).post("/auth/login")
      .set("Origin", "http://localhost:3000")
      .send({ action: "password", email: user.email, password: "wrong-password" })
      .expect(401);
    expect(response.body).toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(authService.claimLoginGuide).not.toHaveBeenCalled();
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it.each(["register", "recover"] as const)("requests a %s email without establishing a session", async (action) => {
    const response = await request(app.getHttpServer()).post("/auth/login")
      .set("Origin", "http://localhost:3000")
      .send({ action, email: user.email })
      .expect(200);
    expect(authService.sendPasswordLink).toHaveBeenCalledWith(action, user.email);
    expect(response.body).toEqual({ ok: true });
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("validates the password before consuming a link and returns no session after setup", async () => {
    const post = () => request(app.getHttpServer()).post("/auth/login").set("Origin", "http://localhost:3000");
    const link = { action: "set-password", purpose: "recovery", tokenHash: "b".repeat(64) };
    await post().send({ ...link, password: "short" }).expect(400);
    await post().send({ ...link, password: "服".repeat(25) }).expect(400);
    await post().send({ action: "verify", tokenHash: link.tokenHash }).expect(400);
    expect(authService.setPasswordFromLink).not.toHaveBeenCalled();
    const response = await post().send({ ...link, password: "New-password-01" }).expect(200);
    expect(authService.setPasswordFromLink).toHaveBeenCalledWith(link.purpose, link.tokenHash, "New-password-01");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("clears both session cookies when logging out", async () => {
    const response = await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Origin", "http://localhost:3000")
      .set(
        "Cookie",
        "fashion_access_token=access-token; fashion_refresh_token=refresh-token",
      )
      .expect(204);

    expect(authService.revokeSession).toHaveBeenCalledWith("access-token", "refresh-token");
    const cookies = response.headers["set-cookie"] as unknown as string[];
    expect(cookies).toHaveLength(2);
    const accessCookie = cookies.find((cookie) =>
      cookie.startsWith("fashion_access_token="),
    );
    const refreshCookie = cookies.find((cookie) =>
      cookie.startsWith("fashion_refresh_token="),
    );
    expect(accessCookie).toContain("fashion_access_token=;");
    expect(refreshCookie).toContain("fashion_refresh_token=;");
    expect(accessCookie).toContain("Max-Age=0");
    expect(refreshCookie).toContain("Max-Age=0");
    expect(accessCookie).toContain("Path=/");
    expect(refreshCookie).toContain("Path=/");
    expect(accessCookie).toContain("HttpOnly");
    expect(refreshCookie).toContain("HttpOnly");
    expect(cookies.every((cookie) => cookie.includes("SameSite=Lax"))).toBe(
      true,
    );
    expect(authService.assertAllowedOrigin).toHaveBeenCalledWith(
      "http://localhost:3000",
    );
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });
});
