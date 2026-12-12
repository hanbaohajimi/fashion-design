import { prisma } from "@fashion/db";
import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OriginGuard } from "../../security/origin.guard";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { TrendsModule } from "./trends.module";
import { TrendsService } from "./trends.service";
import { bundledReport } from "./trend-validation";

// Version history is append-only. Run only on an explicitly provisioned,
// migrated, empty test database, never against the developer's workspace.
describe.runIf(process.env.TREND_REPORT_TEST === "1")(
  "趋势报告 HTTP 与 PostgreSQL",
  () => {
    let app: INestApplication;
    const root = "/trends/reports";
    const origin = "http://localhost:3000";
    const editor = "fashion_access_token=editor";
    const reader = "fashion_access_token=reader";
    const http = () => request(app.getHttpServer());
    const post = (path: string, body: object, cookie = editor) =>
      http()
        .post(root + path)
        .set("Cookie", cookie)
        .set("Origin", origin)
        .send(body);
    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL ?? "");
      if (
        !url.pathname.endsWith("_test") ||
        !["localhost", "127.0.0.1"].includes(url.hostname) ||
        (await prisma.trendReportVersion.count())
      ) {
        throw new Error("请使用已迁移且没有报告的独立本地 _test 库。");
      }
      vi.stubEnv("TREND_REPORT_ADMIN_USER_IDS", "editor, editor2");
      vi.stubEnv("APP_ORIGIN", origin);
      const testing = await Test.createTestingModule({
        imports: [TrendsModule],
        providers: [
          { provide: APP_GUARD, useClass: OriginGuard },
          { provide: APP_GUARD, useClass: AuthGuard },
          {
            provide: AuthService,
            useValue: { authenticate: async (userId: string) => ({ userId }) },
          },
        ],
      }).compile();
      app = testing.createNestApplication();
      app.use(cookieParser());
      await app.init();
      const trends = app.get(TrendsService);
      await Promise.all([trends.installBundled(), trends.installBundled()]);
    });
    afterAll(async () => {
      await app?.close();
      vi.unstubAllEnvs();
      await prisma.$disconnect();
    });
    it("登录后读取完整快照，支持条件请求，草稿与写操作仅限管理员", async () => {
      await http()
        .get(root + "/current")
        .expect(401);
      await http()
        .get(root + "/bad")
        .set("Cookie", reader)
        .expect(400);
      const result = await http()
        .get(root + "/current")
        .set("Cookie", reader)
        .expect(200);
      expect(result.body).toEqual({
        year: 2026,
        version: 1,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        content: bundledReport(),
      });
      const etag = result.headers.etag;
      if (!etag) throw new Error("已发布报告缺少 ETag");
      await http()
        .get(root + "/2026")
        .set("Cookie", reader)
        .set("If-None-Match", etag)
        .expect(304);
      await http()
        .get(root + "/2026/versions")
        .set("Cookie", reader)
        .expect(403);
      await http()
        .get(root + "/2026/versions/1")
        .set("Cookie", reader)
        .expect(403);
      await post("/import", {}, reader).expect(403);
      await http()
        .post(root + "/import")
        .set("Cookie", editor)
        .send({})
        .expect(403);
      const content = bundledReport();
      await post("/validate", { content }).expect(200);
      content.macro.url = "file:///not-a-source";
      await post("/import", { content }).expect(400);
      expect(await prisma.trendReportVersion.count()).toBe(1);
      expect(await prisma.trendReportChange.count()).toBe(1);
    });
    it("并发去重、预览、发布冲突、可追溯回退及重启幂等", async () => {
      const content = { ...bundledReport(), title: "修订版本一" };
      const imports = await Promise.all([
        post("/import", { content }),
        post("/import", { content }),
      ]);
      expect(imports.map((r) => r.body.created).sort()).toEqual([false, true]);
      expect(imports.map((r) => r.body.version)).toEqual([2, 2]);
      await post("/import", {
        content: { ...content, title: "修订版本二" },
      }).expect(200);
      const preview = await http()
        .get(root + "/2026/versions/2")
        .set("Cookie", editor)
        .expect(200);
      expect(preview.body.content.title).toEqual(content.title);
      expect(
        (
          await http()
            .get(root + "/current")
            .set("Cookie", reader)
        ).body.version,
      ).toBe(1);
      await post("/2026/versions/2/rollback", { expectedVersion: 1 }).expect(
        409,
      );
      await post("/2026/versions/2/publish", {}).expect(400);
      const releases = await Promise.all([
        post("/2026/versions/2/publish", { expectedVersion: 1 }),
        post(
          "/2026/versions/3/publish",
          { expectedVersion: 1 },
          "fashion_access_token=editor2",
        ),
      ]);
      expect(releases.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = releases.find((r) => r.status === 200)?.body.version;
      await app.get(TrendsService).installBundled();
      const current = await http()
        .get(root + "/current")
        .set("Cookie", reader)
        .expect(200);
      expect(current.body.version).toBe(winner);
      await post("/2026/versions/1/rollback", {
        expectedVersion: winner,
      }).expect(200);
      const history = await http()
        .get(root + "/2026/versions")
        .set("Cookie", editor)
        .expect(200);
      expect(history.body.currentVersion).toBe(1);
      expect(history.body.history).toMatchObject([
        { action: "rollback", fromVersion: winner, toVersion: 1 },
        { action: "publish", toVersion: winner },
        { action: "publish", toVersion: 1 },
      ]);
      expect(history.body.versions[0]).not.toHaveProperty("content");
      expect(
        (
          await http()
            .get(root + "/current")
            .set("Cookie", reader)
        ).body.content,
      ).toEqual(bundledReport());
      await expect(
        prisma.trendReportVersion.update({
          where: { year_version: { year: 2026, version: 1 } },
          data: { note: "alter" },
        }),
      ).rejects.toThrow(/append-only/);
    });
    it("新年度的草稿不影响当前报告，发布后旧年度仍可按年读取", async () => {
      const content = bundledReport();
      content.year = 2027;
      content.title = "2027 年报告测试";
      for (const event of content.CHASE) {
        event.d = String(Number(event.d.slice(0, 4)) + 1) + event.d.slice(4);
      }
      const draft = await post("/import", { content }).expect(200);
      expect(draft.body.version).toBe(1);
      await http()
        .get(root + "/2027")
        .set("Cookie", reader)
        .expect(404);
      expect(
        (
          await http()
            .get(root + "/current")
            .set("Cookie", reader)
        ).body.year,
      ).toBe(2026);
      await post("/2027/versions/1/publish", { expectedVersion: null }).expect(
        200,
      );
      expect(
        (
          await http()
            .get(root + "/current")
            .set("Cookie", reader)
        ).body.year,
      ).toBe(2027);
      expect(
        (
          await http()
            .get(root + "/2026")
            .set("Cookie", reader)
        ).body.content,
      ).toEqual(bundledReport());
    });
  },
);
