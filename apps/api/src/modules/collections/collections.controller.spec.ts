import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { RATE_LIMIT_STORE } from "../../security/rate-limit.guard";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { CollectionsController } from "./collections.controller";
import { CollectionsService } from "./collections.service";

it("相似度重试通过认证后校验版本，返回 202 和可用于下一次请求的时间戳", async () => {
  const date = new Date("2026-11-25T02:30:00.123Z");
  const retryLookSimilarity = vi.fn().mockResolvedValue({ assetId: "look", analysisStatus: "pending", analysisUpdatedAt: date });
  const module = await Test.createTestingModule({
    controllers: [CollectionsController],
    providers: [
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: AuthService, useValue: { authenticate: vi.fn().mockResolvedValue({ userId: "owner" }) } },
      { provide: CollectionsService, useValue: { retryLookSimilarity } },
      { provide: RATE_LIMIT_STORE, useValue: { consume: vi.fn() } },
    ],
  }).compile();
  const app = module.createNestApplication();
  try {
    app.use(cookieParser());
    await app.init();
    const retry = () => request(app.getHttpServer()).post("/collections/series/looks/look/similarity/retry");
    const cookie = "fashion_access_token=test";
    const version = date.toISOString();
    await retry().send({ expectedUpdatedAt: version }).expect(401);
    const invalid = await retry().set("Cookie", cookie).send({ expectedUpdatedAt: "invalid" }).expect(400);
    expect(invalid.body.code).toBe("INVALID_SIMILARITY_RETRY");
    expect(retryLookSimilarity).not.toHaveBeenCalled();
    await retry().set("Cookie", cookie).send({ expectedUpdatedAt: version }).expect(202, {
      assetId: "look", analysisStatus: "pending", analysisUpdatedAt: version,
    });
    expect(retryLookSimilarity.mock.calls).toEqual([["owner", "series", "look", version]]);
  } finally {
    await app.close();
  }
});
