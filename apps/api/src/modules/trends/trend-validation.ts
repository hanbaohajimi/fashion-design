import { trendReportSchema, type TrendReportContent } from "@fashion/shared";
import { BadRequestException } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const input = z.strictObject({
  content: trendReportSchema,
  note: z.string().trim().max(500).optional(),
});
const seasonKeys = ["spring", "summer", "autumn", "winter"];
const aliases = new Map([
  ["度假场景", "度假"],
  ["雕塑肩", "雕塑肩线"],
]);
const details = {
  sheer: ["det-shoulder", "det-waist", "det-layer"],
  utility: ["det-collar", "det-pocket", "det-belt"],
  coat: ["det-shoulder", "det-belt", "det-hem"],
  corset: ["det-bodice", "det-waist", "det-lace"],
};

export function reportImages(report: TrendReportContent) {
  return new Set([
    ...report.platforms.map((p) => p.logo),
    ...report.SEASONS.flatMap((s) => s.look.hover.map((image) => image.src)),
    ...report.SEASON_NOTES.map((s) => s.img),
    ...report.CHASE.map((item) => item.img),
    ...[...report.WALL, ...report.MOSAIC].map((image) => image.src),
  ]);
}

export function bundledReport(): TrendReportContent {
  const raw = readFileSync(
    resolve(__dirname, "../../../assets/trends/2026.json"),
    "utf8",
  );
  return trendReportSchema.parse(JSON.parse(raw));
}

// Only the reviewed local assets shipped with this template can be referenced.
// Validation never fetches editor-supplied URLs.
let available: Set<string> | undefined;

function invalid(field: string, message: string): never {
  throw new BadRequestException({
    code: "TREND_REPORT_INVALID",
    field,
    message,
  });
}

function unique(field: string, values: string[]) {
  if (new Set(values).size !== values.length)
    invalid(field, "存在重复条目，请合并后再导入。");
}

export function validateImport(value: unknown) {
  const parsed = input.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    invalid(issue?.path.join(".") ?? "", issue?.message ?? "报告格式不正确。");
  }
  const { content: r, note } = parsed.data;
  const terms = new Set(r.TERMS.map((t) => t.t));
  unique(
    "TERMS",
    r.TERMS.map((t) => t.t),
  );
  unique(
    "EXCERPTS",
    r.EXCERPTS.map((e) => e.id),
  );
  unique(
    "sources",
    r.sources.map((s) => {
      const loc = new URL(s.url);
      loc.hash = "";
      return loc.href;
    }),
  );
  unique(
    "platforms",
    r.platforms.map((p) => p.title),
  );
  unique(
    "RANK",
    r.RANK.map((c) => c.t),
  );
  for (const [i, section] of r.RANK.entries()) {
    unique(
      `RANK.${i}`,
      section.items.map(([label]) => label),
    );
    if (
      section.items.some(
        ([, v], j) => j > 0 && v > (section.items[j - 1]?.[1] ?? 100),
      )
    )
      invalid(`RANK.${i}`, "榜单热度应按降序排列。");
  }
  for (const [i, season] of r.SEASONS.entries()) {
    const companion = r.SEASON_NOTES[i];
    if (
      season.key !== seasonKeys[i] ||
      companion?.cn !== season.cn ||
      companion.season !== season.season ||
      companion.en !== season.en ||
      companion.range !== season.range ||
      !r.TERMS.some((t) => t.s === i)
    )
      invalid(`SEASONS.${i}`, "请按春夏秋冬顺序提供对应的造型、手记与趋势词。");
    const points = season.look.hot.map((h) => h.t);
    if (!details[season.look.kind].every((key) => points.includes(key)))
      invalid(`SEASONS.${i}.look.hot`, "造型热点与模板不符。");
    for (const name of season.chips) {
      if (!terms.has(aliases.get(name) ?? name))
        invalid(`SEASONS.${i}.chips`, `未收录的趋势词「${name}」。`);
    }
  }
  for (const [i, event] of r.CHASE.entries()) {
    const expected =
      i === 0 ? `${r.year - 1}.12` : `${r.year}.${String(i).padStart(2, "0")}`;
    if (event.d !== expected)
      invalid(`CHASE.${i}.d`, `对应月份应为 ${expected}。`);
  }
  unique(
    "TAGS.cn",
    r.TAGS.cn.map(([label]) => label),
  );
  unique(
    "TAGS.global",
    r.TAGS.global.map(([label]) => label),
  );
  if (
    r.TAGS.global.length !== r.TAGS.cn.length ||
    r.TAGS.cn.some(([, n], i) => n !== r.TAGS.global[i]?.[1])
  )
    invalid("TAGS", "中英文热词必须逐项匹配，热度相同。");
  const tags = new Set(r.EXCERPTS.flatMap((e) => e.tags));
  for (const label of [...tags, ...Object.keys(r.COLOR_DEFS)])
    if (!terms.has(label))
      invalid("EXCERPTS/COLOR_DEFS", `引文或色板关联了未知词条「${label}」。`);
  available ??= reportImages(bundledReport());
  const images = reportImages(r);
  for (const name of images)
    if (!available.has(name))
      invalid("images", `报告素材库中没有「${name}」。`);

  const links = new Set([
    r.cover.url,
    r.macro.url,
    ...[
      ...r.headlines,
      ...r.sources,
      ...r.platforms,
      ...r.CHASE,
      ...r.EXCERPTS,
    ].map((i) => i.url),
    ...r.SEASONS.flatMap((s) => [s.creditUrl, s.look.url, s.quote.u]),
    ...r.SEASON_NOTES.flatMap((s) => s.paras.map((p) => p.url)),
  ]);
  const uncovered = [...terms].filter(
    (term) => !tags.has(term) && !r.EXCERPTS.some((e) => e.zh.includes(term)),
  );
  return {
    content: r,
    note: note || null,
    checks: {
      year: r.year,
      sourceCount: links.size,
      imageCount: images.size,
      httpSources: [...links].filter((v) => v.startsWith("http:")),
      keywordsWithoutExcerpt: uncovered,
    },
  };
}
