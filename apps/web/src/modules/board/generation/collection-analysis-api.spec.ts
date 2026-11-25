import { afterEach, expect, it, vi } from "vitest";
import { retryCollectionLookAnalysis } from "./collection-api";

const version = "2026-11-25T01:00:00.000Z";
const pending = {
  assetId: "look/1", isHero: false, analysisStatus: "pending", analysisUpdatedAt: "2026-11-25T01:00:00.001Z",
  similarityScore: 0, url: "/look.png",
};

afterEach(() => vi.unstubAllGlobals());

it("向原款分析接口传递冻结的版本并跟随请求取消", async () => {
  const http = vi.fn<typeof fetch>().mockResolvedValue(Response.json(pending, { status: 202 }));
  vi.stubGlobal("fetch", http);
  const controller = new AbortController();
  const result = await retryCollectionLookAnalysis("series/1", "look/1", version, controller.signal);
  expect(result).toEqual(pending);
  expect(http).toHaveBeenCalledTimes(1);
  const [url, init] = http.mock.calls[0] ?? [];
  expect(url).toBe("/api/collections/series%2F1/looks/look%2F1/similarity/retry");
  expect(init).toMatchObject({ method: "POST", credentials: "include", body: JSON.stringify({ expectedUpdatedAt: version }) });
  controller.abort();
  expect(init?.signal?.aborted).toBe(true);
});

it.each([
  { assetId: "another-look" }, { isHero: true }, { analysisStatus: "invalid" },
  { analysisUpdatedAt: "2026-11-25T00:59:59.999Z" }, { similarityScore: "0.5" },
])("身份、版本或分析字段无效时要求重新核对 %#", async change => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...pending, ...change }, { status: 202 })));
  await expect(retryCollectionLookAnalysis("series", "look/1", version, new AbortController().signal))
    .rejects.toMatchObject({ code: "INVALID_LOOK_ANALYSIS_RECEIPT" });
});
