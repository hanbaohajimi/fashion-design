import { z } from "zod";

// This contract describes the original single-page report renderer. Imports
// contain facts and local image names only, never markup or executable code.
const text = z
  .string()
  .trim()
  .min(1)
  .max(3000)
  .refine(
    (value) => !/[<>\u0000\u007f]/u.test(value),
    "请使用纯文本，不允许 HTML 标签",
  );
const label = text.pipe(z.string().max(180));
const keyword = label
  .pipe(z.string().max(40))
  .refine(
    (key) => !Object.hasOwn(Object.prototype, key) && key !== "prototype",
    "无效关键词",
  );
const color = z.string().regex(/^#[a-f\d]{6}$/iu, "色值应为六位十六进制");
const asset = z
  .string()
  .regex(
    /^(?:seasons|timeline|mosaic|looks|hover|logos)\/[a-zA-Z0-9_-]+\.(?:jpg|png|webp)$/u,
    "请使用报告素材库中的图片",
  );
const percent = z.number().min(0).max(100);
const seasonIndex = z.int().min(0).max(3);
const url = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!/^https?:\/\//u.test(value) || /[\s<>\x22'\\`\u0000]/u.test(value))
      return false;
    try {
      const loc = new URL(value);
      return (
        !loc.username &&
        !loc.password &&
        !loc.port &&
        /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/iu.test(loc.hostname) &&
        !/\.(?:local|localhost|internal|invalid)$/iu.test(loc.hostname)
      );
    } catch {
      return false;
    }
  }, "请提供不含登录信息的公开报道链接");
const source = { src: label, url };
const article = z.strictObject({ ...source, title: label });
const month = z.string().regex(/^\d{4}\.(?:0[1-9]|1[0-2])$/u);
const identity = { cn: label, en: label, range: label, season: label };
const photo = z.strictObject({ src: asset, cap: label, sub: label });
const dimension = z.enum([
  "color",
  "fabric",
  "silhouette",
  "craft",
  "style",
  "scene",
]);
const season = z.strictObject({
  ...identity,
  key: z.enum(["spring", "summer", "autumn", "winter"]),
  title: text,
  credit: label,
  creditUrl: url,
  thesis: text,
  main: color,
  soft: color,
  deep: color,
  tint: color,
  accent: color,
  chips: z.array(keyword).min(1).max(24),
  stats: z.array(z.strictObject({ v: label, t: text, d: label })).length(3),
  look: z.strictObject({
    brand: label,
    name: label,
    kind: z.enum(["sheer", "utility", "coat", "corset"]),
    url,
    hot: z
      .array(
        z.strictObject({
          x: percent,
          y: percent,
          l: label,
          t: z.string().regex(/^det-[a-z]+$/u),
        }),
      )
      .length(3),
    hover: z
      .array(z.strictObject({ src: asset, cap: label }))
      .min(1)
      .max(6),
  }),
  quote: z.strictObject({ t: text, s: label, u: url }),
  donut: z
    .array(z.tuple([color, percent]))
    .min(1)
    .max(10),
});
const tags = z
  .array(z.tuple([keyword, z.int().min(1).max(100)]))
  .min(1)
  .max(100);
export const trendYearSchema = z.int().min(2000).max(2199);
export const trendReportSchema = z.strictObject({
  year: trendYearSchema,
  title: label,
  date: z.iso.date(),
  articleCount: z.int().positive(),
  edition: label,
  cover: z.strictObject({ ...source, lines: z.tuple([label, label]) }),
  headlines: z.array(article).length(3),
  macro: z.strictObject({ ...source, value: label, text }),
  platforms: z
    .array(
      z.strictObject({
        ...source,
        logo: asset,
        title: label,
        meta: label,
        note: text,
        stats: z.array(z.tuple([label, label])).length(3),
      }),
    )
    .length(4),
  sources: z.array(article).min(1).max(200),
  SEASONS: z.array(season).length(4),
  SEASON_NOTES: z
    .array(
      z.strictObject({
        ...identity,
        img: asset,
        title: label,
        paras: z
          .array(z.strictObject({ ...source, t: text }))
          .min(1)
          .max(30),
      }),
    )
    .length(4),
  TERMS: z
    .array(
      z.strictObject({
        t: keyword,
        en: label,
        s: seasonIndex,
        dim: dimension,
        w: percent,
        n: z.int().nonnegative(),
      }),
    )
    .min(4)
    .max(240),
  WALL: z.array(photo).min(1).max(100),
  MOSAIC: z.array(photo).min(1).max(100),
  CHASE: z
    .array(
      z.strictObject({
        ...source,
        d: month,
        s: seasonIndex,
        t: label,
        img: asset,
      }),
    )
    .length(12),
  RANK: z
    .array(
      z.strictObject({
        t: label,
        sub: label,
        items: z
          .array(z.tuple([keyword, percent]))
          .min(1)
          .max(50),
      }),
    )
    .length(3),
  COLOR_DEFS: z.record(
    keyword,
    z.strictObject({
      code: label,
      src: label,
      sw: z
        .array(z.tuple([color, label]))
        .min(1)
        .max(12),
    }),
  ),
  EXCERPTS: z
    .array(
      z.strictObject({
        ...source,
        id: label,
        s: seasonIndex,
        zh: text,
        en: z.union([text, z.literal("")]),
        tags: z.array(keyword).min(1).max(50),
      }),
    )
    .min(1)
    .max(300),
  TAGS: z.strictObject({ global: tags, cn: tags }),
});
export type TrendReportContent = z.infer<typeof trendReportSchema>;

export const publishedTrendReportSchema = z
  .strictObject({
    year: trendYearSchema,
    version: z.int32().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    content: trendReportSchema,
  })
  .refine((report) => report.content.year === report.year);
export type PublishedTrendReport = z.infer<typeof publishedTrendReportSchema>;
