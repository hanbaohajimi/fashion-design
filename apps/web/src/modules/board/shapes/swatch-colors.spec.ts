import { expect, it } from "vitest";
import { computeSwatchHeight, computeSwatchWidth, createSwatchColor, getSwatchColors, normalizeSwatchHex, projectSwatchColors, swatchGrid } from "./swatch-colors";

it("一至十二色均容纳在自然尺寸内，老宽卡复用其横向空间", () => {
  for (let count = 1; count <= 12; count++) {
    const layout = swatchGrid(count, computeSwatchWidth(count), computeSwatchHeight(count));
    expect(layout.columns).toBe(Math.min(count, 4));
    expect(layout.rows).toBe(Math.ceil(count / 4));
    expect(layout.scale).toBe(1);
  }
  expect(computeSwatchWidth(12)).toBeLessThan(550);
  expect(swatchGrid(12, 1080, 180)).toMatchObject({ columns: 12, rows: 1 });
});

it("素材刷新和重新排序保留每个相同条目的身份，变更或替换的颜色不会沿用旧编辑目标", () => {
  const oat = createSwatchColor("#abc", "燕麦");
  const duplicate = createSwatchColor("#abc", "燕麦");
  const navy = createSwatchColor("#123", "藏蓝");
  const previous = [oat, navy, duplicate];
  const next = projectSwatchColors([
    { hex: "#112233", name: "藏蓝" }, { hex: "#AABBCC", name: "燕麦" }, { hex: "#aabbcc", name: "燕麦" },
  ], previous);
  expect(next.map(item => item.id)).toEqual([navy.id, oat.id, duplicate.id]);
  const changed = projectSwatchColors([{ hex: "#aaddef", name: "燕麦" }], previous);
  expect(changed.map(item => item.id)).not.toContain(oat.id);
  expect(previous).toEqual([oat, navy, duplicate]);
});

it("旧单色卡沿用颜色与名称，精确输入允许短色号并拒绝半成品", () => {
  expect(getSwatchColors({ color: "#ABC", label: "旧色" })).toEqual([{ id: "sc-legacy-0", color: "#aabbcc", label: "旧色" }]);
  expect(normalizeSwatchHex(" 246 ")).toBe("#224466");
  expect(normalizeSwatchHex("#22446")).toBeNull();
  expect(normalizeSwatchHex("#qqqqqq")).toBeNull();
});
