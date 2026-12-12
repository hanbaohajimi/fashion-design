import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { reportDocument } from "./report-document";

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
