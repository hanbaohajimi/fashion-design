import { describe, expect, it } from "vitest";

import { buildFabricUploadFormData, validateFabricUpload } from "./fabric-api";
import { canManageFabric, fabricFilterHref, filterFabricsByTag, readFabricFilters } from "./fabric-filters";
import type { Fabric } from "./fabric-types";

function fabric(id: string, tags: readonly string[]): Fabric {
  return {
    canManage: true,
    createdAt: "2026-08-02T08:00:00.000Z",
    id,
    mainFileId: `file-${id}`,
    mainImageUrl: `/api/fabrics/${id}/image`,
    scope: "user",
    tags,
    updatedAt: "2026-08-02T08:00:00.000Z",
  };
}

function imageFile(): File {
  return new File(["image"], "fabric.png", { type: "image/png" });
}

describe("filterFabricsByTag", () => {
  it("按标签进行不区分大小写的包含匹配", () => {
    const fabrics = [
      fabric("1", ["轻薄", "Summer"]),
      fabric("2", ["厚重", "Winter"]),
    ];

    expect(filterFabricsByTag(fabrics, "sum")).toEqual([fabrics[0]]);
    expect(filterFabricsByTag(fabrics, "轻")).toEqual([fabrics[0]]);
  });
});

describe("面料检索地址", () => {
  it("规格可独立移除，保留画布来源、关键词与有效的零克重下限", () => {
    const old = new URL("https://example.test/fabrics?from=board&boardId=project&search=A17&fiber=棉#samples");
    const next = new URL(fabricFilterHref(old, { specs: { minWeightGsm: 0, maxWeightGsm: 235.5 }, scope: "user" }), old);
    expect(readFabricFilters(next.searchParams)).toEqual({ search: "A17", scope: "user", specs: { minWeightGsm: 0, maxWeightGsm: 235.5 } });
    expect(next.searchParams.get("boardId")).toBe("project");
    expect(next.hash).toBe("#samples");
  });
  it("外部地址中的非法规格不阻断本次检索", () => {
    const params = new URLSearchParams({ category: " 梭织 ", fiber: "麻".repeat(61), scope: "other", minWeightGsm: "300", maxWeightGsm: "100" });
    expect(readFabricFilters(params)).toEqual({ search: "", scope: "all", specs: { category: "梭织" } });
    params.set("minWeightGsm", "-1");
    params.set("maxWeightGsm", "Infinity");
    expect(readFabricFilters(params).specs).toEqual({ category: "梭织" });
  });
});

describe("canManageFabric", () => {
  it("只向用户自己的面料显示管理与删除入口", () => {
    const userFabric = fabric("user-fabric", ["轻薄"]);
    const presetFabric: Fabric = {
      ...userFabric,
      canManage: false,
      scope: "preset",
    };
    const adminPreset: Fabric = { ...presetFabric, canManage: true };

    expect(canManageFabric(userFabric)).toBe(true);
    expect(canManageFabric(presetFabric)).toBe(false);
    expect(canManageFabric(adminPreset)).toBe(true);
  });
});

describe("fabric upload", () => {
  it("只提交图片和去重后的标签", () => {
    const formData = buildFabricUploadFormData({
      file: imageFile(),
      tags: [" 轻薄 ", "垂坠", "轻薄"],
    });

    expect(formData.get("mainImage")).toBeInstanceOf(File);
    expect(formData.get("tags")).toBe('["轻薄","垂坠"]');
    expect([...formData.keys()].sort()).toEqual(["mainImage", "tags"]);
  });

  it("要求图片和至少一个标签", () => {
    expect(validateFabricUpload({ file: null, tags: ["轻薄"] })).toContain(
      "图片",
    );
    expect(validateFabricUpload({ file: imageFile(), tags: [] })).toContain(
      "标签",
    );
  });

  it("序列化带来源的档案且拒绝无依据的规格", () => {
    const details = { name: "精纺羊毛", weightGsm: 210, provenance: { weightGsm: { source: "supplier" as const, note: "规格表2026A" } } };
    const form = buildFabricUploadFormData({ file: imageFile(), tags: ["秋冬"], details });
    expect(JSON.parse(form.get("details") as string)).toEqual(details);
    expect(validateFabricUpload({ file: imageFile(), tags: ["秋冬"], details: { weightGsm: 210 } })).toContain("来源");
  });

});
