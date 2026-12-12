import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  bundledReport,
  reportImages,
  validateImport,
} from "./trend-validation";

describe("年度报告数据与来源", () => {
  it("原报告全部配图可用，区分非加密链接与缺少摘录的关键词", () => {
    const content = bundledReport();
    const { checks } = validateImport({ content });
    expect(checks.httpSources).toHaveLength(2);
    expect(checks.keywordsWithoutExcerpt).toEqual(["古着复兴"]);
    expect(content.TERMS).toHaveLength(48);
    expect(checks.imageCount).toBe(39);
    for (const name of reportImages(content)) {
      expect(
        existsSync(
          resolve(__dirname, "../../../../web/public/trends/2026", name),
        ),
        name,
      ).toBe(true);
    }
  });
  it.each([
    "javascript:alert(1)",
    "https://name:secret@example.org/private",
    "https://127.0.0.1/internal",
    "https://localhost/abc",
    "//example.org",
    "https://example.org/\u0000",
    "",
  ])("拒绝无效信源 %s", (url) => {
    const content = bundledReport();
    content.macro.url = url;
    expect(() => validateImport({ content })).toThrow(BadRequestException);
  });
  it("拒绝重复主信源、断开的词条引用、缺失素材和错配的月份", () => {
    const content = bundledReport();
    const [first, second] = content.sources;
    if (!first || !second) throw Error("missing sources");
    expect(() =>
      validateImport({
        content: {
          ...content,
          sources: [first, { ...first, url: first.url + "#copy" }],
        },
      }),
    ).toThrow(BadRequestException);
    for (const mutate of [
      (r: typeof content) => r.EXCERPTS[0]?.tags.push("未知词条"),
      (r: typeof content) =>
        r.WALL.push({ src: "looks/absent.jpg", cap: "照片", sub: "造型" }),
      (r: typeof content) => r.SEASON_NOTES.reverse(),
      (r: typeof content) => r.CHASE.reverse(),
      (r: typeof content) => r.RANK[0]?.items.reverse(),
      (r: typeof content) => r.TAGS.cn.pop(),
      (r: typeof content) => r.TERMS.push(...r.TERMS),
      (r: typeof content) => {
        r.cover.lines[0] = "<script>invalid</script>";
      },
    ]) {
      const bad = structuredClone(content);
      mutate(bad);
      expect(() => validateImport({ content: bad })).toThrow(
        BadRequestException,
      );
    }
  });
});
