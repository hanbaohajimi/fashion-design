import { describe, expect, it } from "vitest";

import {
  collectionRetrySchema,
  createCollectionLookSchema,
  createCollectionSchema,
  garmentTypeSchema,
  updateCollectionSchema,
  updateDnaSchema,
} from "./collections.schemas";

describe("collections schemas", () => {
  it("重试请求必须提供服务端返回的 ISO 时间，不能指定任务标识或状态", () => {
    const expectedUpdatedAt = "2026-11-25T12:30:34.581Z";
    expect(collectionRetrySchema.parse({ expectedUpdatedAt })).toEqual({ expectedUpdatedAt });
    for (const input of [{}, { expectedUpdatedAt: "2026-11-25" }, { expectedUpdatedAt, analysisAttemptId: "old" }]) {
      expect(collectionRetrySchema.safeParse(input).success).toBe(false);
    }
  });

  it("创建名称可省略或去除首尾空白，改名必须带原名，原有类别更新仍兼容", () => {
    expect(createCollectionSchema.parse({ heroAssetId: "hero" })).toEqual({ heroAssetId: "hero" });
    expect(createCollectionSchema.parse({ heroAssetId: "hero", name: "  春分  " }).name).toBe("春分");
    expect(updateCollectionSchema.parse({ name: "  春分  ", expectedName: " 原名 " })).toEqual({ name: "春分", expectedName: " 原名 " });
    expect(updateCollectionSchema.safeParse({ sourceGarmentType: null }).success).toBe(true);
    for (const value of [{}, { name: "春分" }, { expectedName: "旧名" }, { name: " ", expectedName: "旧名" },
      { name: "织".repeat(81), expectedName: "旧名" }]) expect(updateCollectionSchema.safeParse(value).success).toBe(false);
  });
  it("接受标准类型和自定义类型", () => {
    expect(
      garmentTypeSchema.safeParse({ code: "dress", label: "连衣裙" }).success,
    ).toBe(true);
    expect(
      garmentTypeSchema.safeParse({ code: "custom", label: "披挂式上装" })
        .success,
    ).toBe(true);
  });

  it("拒绝空白、超长和未知服装类型", () => {
    expect(
      garmentTypeSchema.safeParse({ code: "custom", label: "   " }).success,
    ).toBe(false);
    expect(
      garmentTypeSchema.safeParse({ code: "custom", label: "x".repeat(65) })
        .success,
    ).toBe(false);
    expect(
      garmentTypeSchema.safeParse({ code: "cape", label: "斗篷" }).success,
    ).toBe(false);
  });

  it("服装类型变化要求 garmentType 和 slotKey", () => {
    expect(
      createCollectionLookSchema.safeParse({ variationAxis: "garmentType" })
        .success,
    ).toBe(false);
    expect(
      createCollectionLookSchema.safeParse({
        garmentType: { code: "pants", label: "长裤" },
        slotKey: "slot-02",
        variationAxis: "garmentType",
      }).success,
    ).toBe(true);
  });

  it("旧的单 Look 请求保持兼容并允许保存标志性细节", () => {
    expect(
      createCollectionLookSchema.safeParse({ variationAxis: "detail" }).success,
    ).toBe(true);
    expect(
      updateDnaSchema.safeParse({
        signatureDetails: ["模块化口袋", "弧形分割线", "金属扣件"],
      }).success,
    ).toBe(true);
  });
});
