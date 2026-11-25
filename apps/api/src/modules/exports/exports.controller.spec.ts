import { GoneException, ServiceUnavailableException, type INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { ExportsController } from "./exports.controller";
import { ExportsService } from "./exports.service";

describe("导出文件下载 HTTP 接口", () => {
  let app: INestApplication;
  const downloadUrl = vi.fn();
  const signed = "https://storage.test/export?signature=short";
  const cookie = "fashion_access_token=test";
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ExportsController],
      providers: [
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: AuthService, useValue: { authenticate: vi.fn().mockResolvedValue({ userId: "owner" }) } },
        { provide: ExportsService, useValue: { downloadUrl } },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });
  beforeEach(() => { downloadUrl.mockReset().mockResolvedValue(signed); });
  afterAll(() => app.close());

  it("新入口返回签名 JSON，旧入口保持 307 跳转，两者均不可缓存", async () => {
    await request(app.getHttpServer()).get("/exports/job/download").set("Cookie", cookie)
      .expect(200, { url: signed }).expect("Cache-Control", "private, no-store");
    await request(app.getHttpServer()).get("/exports/job/content").set("Cookie", cookie)
      .expect(307).expect("Location", signed).expect("Cache-Control", "private, no-store");
    expect(downloadUrl.mock.calls).toEqual([["owner", "job"], ["owner", "job"]]);
  });

  it("未登录请求不检查或签出文件", async () => {
    await request(app.getHttpServer()).get("/exports/job/download").expect(401);
    expect(downloadUrl).not.toHaveBeenCalled();
  });

  it("文件失效与存储中断保留各自的 HTTP 状态和错误代码", async () => {
    for (const error of [
      new GoneException({ code: "EXPORT_FILE_UNAVAILABLE" }),
      new ServiceUnavailableException({ code: "EXPORT_STORAGE_UNAVAILABLE" }),
    ]) {
      downloadUrl.mockRejectedValueOnce(error);
      const response = await request(app.getHttpServer()).get("/exports/job/download").set("Cookie", cookie).expect(error.getStatus());
      expect(response.body).toEqual(error.getResponse());
    }
  });
});
