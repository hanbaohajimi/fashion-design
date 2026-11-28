import { expect, it } from "vitest";
import { imageAnnotationSchema, type ImageAnnotation } from "@fashion/shared";
import { eraseImageMarkup } from "./erase-image-markup";

const size = { width: 600, height: 800 };
const stroke: ImageAnnotation = {
  id: "seam", kind: "pen", width: 4, color: "#dc2828", text: "",
  points: [{ x: .1, y: .5 }, { x: .9, y: .5 }],
};

it("连续擦动记录笔刷轨迹，原标注点和相邻图形可继续编辑", () => {
  const shape: ImageAnnotation = { ...stroke, id: "rectangle", kind: "rectangle" };
  const touched = new Set<string>();
  const down = { x: .5, y: .47 };
  const middle = { x: .5, y: .5 };
  const up = { x: .5, y: .51 };
  const first = eraseImageMarkup([stroke, shape], size, down, middle, 10, touched);
  const result = eraseImageMarkup(first, size, middle, up, 10, touched);
  const [pen, untouched] = result;
  expect(pen?.points).toBe(stroke.points);
  expect(pen?.erasures).toHaveLength(1);
  expect(pen?.erasures?.[0]?.width).toBe(20);
  expect(pen?.erasures?.[0]?.points).toHaveLength(3);
  expect(pen?.erasures?.[0]?.points.at(-1)?.y).toBeCloseTo(.01);
  expect(untouched).toBe(shape);
  expect(imageAnnotationSchema.array().parse(result)).toHaveLength(2);
});

it("一次点擦能移除孤立笔点，擦过空白返回同一份标注", () => {
  const point = { x: 0, y: .5 };
  const dot = { ...stroke, points: [point] };
  const marks = [dot];
  expect(eraseImageMarkup(marks, size, { x: 0, y: .48 }, { x: 0, y: .48 }, 8, new Set())).toBe(marks);
  expect(eraseImageMarkup(marks, size, point, point, 8, new Set())).toEqual([]);
});

it("擦到线条边缘时在同一笔迹上记录遮罩，即使标注数已经达到上限", () => {
  const line = { ...stroke, width: 24, kind: "line" as const };
  const other = Array.from({ length: 99 }, (_, index): ImageAnnotation => ({
    ...stroke, id: `rectangle-${index}`, kind: "rectangle",
  }));
  const marks = [line, ...other];
  const point = { x: .5, y: .48 };
  const result = eraseImageMarkup(marks, size, point, point, 8, new Set());
  expect(result).toHaveLength(100);
  expect(result[0]).toMatchObject({
    points: line.points, erasures: [{ width: 16, lineDirection: { x: .8, y: 0 } }],
  });
  expect(result.slice(1)).toEqual(other);
});
