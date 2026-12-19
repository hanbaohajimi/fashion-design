import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadReport, reportDocument } from "./report-document";

const template = readFileSync(
  resolve(__dirname, "../../../public/trends/report.html"),
  "utf8",
);
const content = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../../../api/assets/trends/2026.json"),
    "utf8",
  ),
);
const report = { year: 2026, version: 1, sha256: "e".repeat(64), content };

afterEach(() => { vi.unstubAllGlobals(); });

it("整页只替换一次数据块，保留字符串中的替换标记及团队原版内容", () => {
  const sample = { ...content, title: '2026 "A" $& $1 研究报告' };
  const { html, title } = reportDocument(template, {
    ...report,
    content: sample,
  });
  const json = html.match(/id="report-data">([^<]+)<\/script>/u)?.[1];
  expect(title).toBe(sample.title);
  expect(JSON.parse(json ?? "null")).toEqual(sample);
  expect(html).not.toContain("__TREND_REPORT_JSON__");
});

it("拒绝错误年份、不完整模板、缺失信源与可执行内容", () => {
  expect(() => reportDocument("无数据占位符", report)).toThrow();
  expect(() => reportDocument("<p>__TREND_REPORT_JSON__</p>", report)).toThrow();
  expect(() => reportDocument(template + "__TREND_REPORT_JSON__", report)).toThrow();
  expect(() => reportDocument(template, { ...report, year: 2027 })).toThrow();
  expect(() =>
    reportDocument(template, {
      ...report,
      content: { ...content, sources: [] },
    }),
  ).toThrow();
  expect(() =>
    reportDocument(template, {
      ...report,
      content: { ...content, title: "</script><script>bad()</script>" },
    }),
  ).toThrow();
});

it.each(["报告", "模板"])("%s 先出错时立即提示并取消另一请求，随后可以重新加载", async (failed) => {
  let otherSignal: AbortSignal | undefined;
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    const api = _url.startsWith("/api/");
    if (api === (failed === "报告")) {
      return Promise.resolve(Response.json({ message: "报告服务暂不可用" }, { status: 503 }));
    }
    otherSignal = init.signal ?? undefined;
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const read = loadReport(controller.signal).catch((error: Error) => error.message);
  try {
    await vi.waitFor(() => expect(otherSignal?.aborted).toBe(true));
    expect(await read).toBe(failed === "报告" ? "报告服务暂不可用" : "暂时无法读取趋势报告，请稍后重试。");
    fetch.mockImplementation(async url => url.startsWith("/api/") ? Response.json(report) : new Response(template));
    await expect(loadReport(controller.signal)).resolves.toMatchObject({ title: content.title });
  } finally {
    controller.abort();
  }
});

it("退出发现页后忽略已到达但尚未读取完成的报告", async () => {
  const controller = new AbortController();
  const body = Promise.withResolvers<unknown>();
  const json = vi.fn(() => body.promise);
  vi.stubGlobal("fetch", async (url: string) => url.startsWith("/api/") ? { ok: true, json } : new Response(template));
  const read = loadReport(controller.signal);
  await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
  controller.abort();
  body.resolve(report);
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
});
