import { expect, it } from "vitest";
import { mergeCollectionDna, rememberUnconfirmedDna } from "./collection-dna-merge";
import type { CollectionDna, PaletteColor } from "./collection-types";

const color = (hex: string, name = hex.toLowerCase()): PaletteColor => ({ hex, name });
const a = color("#102030"), b = color("#213141"), c = color("#324252"), d = color("#435363"),
  e = color("#546474"), f = color("#657585"), g = color("#768696");
const base: CollectionDna = { extractionStatus: "ready", updatedAt: "2026-10-01", locks: {
  palette: false, fabrics: false, moodWords: false, silhouettes: false,
}, palette: [a], fabrics: ["棉"], moodWords: [], silhouettes: [], referenceFileIds: [], signatureDetails: [] };
const withPalette = (...palette: PaletteColor[]) => ({ ...base, palette });

it("不同维度自动合并，更新时间与提取状态取自最新已保存记录", () => {
  const local = { ...base, palette: [a, b], referenceFileIds: ["file-local"] };
  const server = { ...base, updatedAt: "2026-11-01", extractionStatus: "failed" as const, moodWords: ["克制"], signatureDetails: ["压线"] };
  const result = mergeCollectionDna(base, local, server);
  expect(result).toEqual({ conflicts: [], value: { ...server, palette: [a, b], referenceFileIds: ["file-local"] } });
  expect(base.palette).toEqual([a]);
});

it("锁定状态与对应字段共同选择，未知冲突不覆盖本页", () => {
  const local = { ...base, locks: { ...base.locks, fabrics: true, palette: true } };
  const server = { ...base, palette: [a, c], fabrics: ["羊毛"] };
  const pending = mergeCollectionDna(base, local, server);
  expect(pending.conflicts).toEqual(["palette", "fabrics"]);
  expect(pending.value.locks).toEqual(local.locks);
  const resolved = mergeCollectionDna(base, local, server, { palette: "server", fabrics: "local" });
  expect(resolved.conflicts).toEqual([]);
  expect(resolved.value.palette).toEqual([a, c]);
  expect(resolved.value.fabrics).toEqual(["棉"]);
  expect(resolved.value.locks).toEqual({ ...base.locks, fabrics: true });
});

it("只追加的色板按共同色值对齐，保留两边相对次序，也保留原来重复的色卡", () => {
  const start = withPalette(a, a);
  const local = withPalette(a, a, b, c, e, f);
  const server = withPalette(a, a, d, c, g, f);
  const result = mergeCollectionDna(start, local, server);
  expect(result.conflicts).toEqual([]);
  expect(result.value.palette).toEqual([a, a, d, b, c, g, e, f]);
  expect(local.palette).toEqual([a, a, b, c, e, f]);
});

it.each([
  [withPalette(a, b, c), withPalette(a, c, b)],
  [withPalette(a, color(b.hex, "薄雾")), withPalette(a, color(b.hex, "海盐"))],
  [withPalette(a, b, b), withPalette(a, b, c)],
  [withPalette(color(a.hex, "改名"), b), withPalette(a, c)],
])("顺序或身份不明确时整组核对", (local, server) => {
  expect(mergeCollectionDna(base, local, server).conflicts).toEqual(["palette"]);
});

it("采用的六位 HEX 大小写等价，同色同名追加只保留一次", () => {
  const blue = color("#abcdef", "雾蓝");
  const result = mergeCollectionDna(base, withPalette(a, blue, c), withPalette(a, color("#ABCDEF", "雾蓝"), b));
  expect(result.conflicts).toEqual([]);
  expect(result.value.palette).toEqual([a, color("#ABCDEF", "雾蓝"), b, c]);
});

it("两边单独均有效，合并超十二色时不截断任一端", () => {
  const initial = withPalette(...Array.from({ length: 11 }, () => a));
  const local = withPalette(...initial.palette, b);
  const server = withPalette(...initial.palette, c);
  expect(mergeCollectionDna(initial, local, server).conflicts).toEqual(["palette"]);
  expect(mergeCollectionDna(initial, local, server, { palette: "server" }).value.palette).toEqual(server.palette);
});

it("上次回执丢失，本页撤回后不会复活已受理的旧字段", () => {
  const sent = { ...base, signatureDetails: ["样衣滚边"], locks: { ...base.locks, fabrics: true } };
  const server = { ...sent, silhouettes: ["箱型"], updatedAt: "2026-11-01" };
  const result = mergeCollectionDna(base, base, server, {}, sent);
  expect(result.conflicts).toEqual([]);
  expect(result.value).toEqual({ ...base, silhouettes: ["箱型"], updatedAt: server.updatedAt });
  expect(mergeCollectionDna(base, base, { ...server, signatureDetails: ["其他人的明线"] }, {}, sent).conflicts)
    .toEqual(["signatureDetails"]);
});

it("外窗在丢失回执的色板上继续追加后，不能借自动合并重新加入本页已撤回的颜色", () => {
  const result = mergeCollectionDna(base, withPalette(a, c), withPalette(a, b, d), {}, withPalette(a, b));
  expect(result.conflicts).toEqual(["palette"]);
  expect(result.value.palette).toEqual([a, c]);
});

it("羊毛已受理但丢回执，撤回到基线的重试未送达，再读到羊毛仍保留本页的棉", () => {
  const sent = { ...base, fabrics: ["羊毛"], locks: { ...base.locks, fabrics: true } };
  const first = rememberUnconfirmedDna(base, undefined, sent);
  const retry = { ...base, moodWords: ["温暖"] };
  const remembered = rememberUnconfirmedDna(base, first, retry);
  expect(remembered.fabrics).toEqual(["羊毛"]);
  expect(remembered.locks.fabrics).toBe(true);
  expect(remembered.moodWords).toEqual(["温暖"]);
  const server = { ...sent, signatureDetails: ["外窗新增明线"] };
  expect(mergeCollectionDna(base, retry, server, {}, remembered)).toEqual({
    value: { ...retry, signatureDetails: ["外窗新增明线"] }, conflicts: [],
  });
});

it("同字段经过不同未确认尝试，较早的回执和外窗改动有歧义时请求核对", () => {
  const wool = { ...base, fabrics: ["羊毛"] };
  const linen = { ...base, fabrics: ["亚麻"] };
  const latest = rememberUnconfirmedDna(base, wool, linen);
  expect(latest.fabrics).toEqual(["亚麻"]);
  expect(mergeCollectionDna(base, base, wool, {}, latest).conflicts).toEqual(["fabrics"]);
});
