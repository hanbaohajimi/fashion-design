import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

test("示例画布的文字卡直接显示设计师的正文", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`/${PROJECT}`);
  const card = page.locator('.tl-shape[data-shape-id="shape:canvas-brief"]');
  await expect(card.getByRole("textbox", { name: "文本内容" })).toHaveValue("宽松廓形，藏蓝配色，适合日常通勤");
  await expect(card.getByText("通勤外套参考", { exact: true })).toHaveCount(0);
  await expect(page.getByText("设计约束", { exact: true })).toHaveCount(0);
  await mkdir("output/playwright/canvas-text", { recursive: true });
  await page.screenshot({ path: "output/playwright/canvas-text/body-only.png", animations: "disabled" });
});

test("旧约束绑定不会生成文字卡，缺少正文与用户自填同名正文分别保真", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  const base = { kind: "asset", x: 0, y: 0, status: "ready", createdAt: NOW, updatedAt: NOW };
  const nodes = [
    { ...base, id: "retired", type: "constraint", title: "设计约束", payload: { brief: { summary: "旧分析记录" } } },
    { ...base, id: "blank", type: "legacy", title: "旧素材名称", payload: {} },
    { ...base, id: "authored", type: "reference_text", title: "我的笔记", payload: { text: "设计约束" } },
  ];
  const document = {
    projectId: PROJECT, revision: 1, formatVersion: 1, snapshot: {}, initializedFrom: "workflow", canEdit: false,
    bindings: nodes.map(node => ({ shapeId: `shape:canvas-${node.id}`, nodeId: node.id, removed: false })),
  };
  await page.route(`**/api/projects/${PROJECT}/workflow/sync`, route => route.fulfill({
    json: { projectId: PROJECT, revision: 1, layoutRevision: 0, nodes, edges: [], proposals: [] },
  }));
  for (const path of ["canvas", "canvas/initialize"]) {
    await page.route(`**/api/projects/${PROJECT}/${path}`, route => route.fulfill({ json: document }));
  }
  await page.goto(`/${PROJECT}`);
  const assertCards = async () => {
    const field = (id: string) => page.locator(`.tl-shape[data-shape-id="shape:canvas-${id}"]`).getByRole("textbox", { name: "文本内容" });
    await expect(field("authored")).toHaveValue("设计约束");
    await expect(field("blank")).toHaveValue("");
    await expect(field("blank")).toHaveAttribute("readonly");
    await expect(field("blank")).not.toHaveAttribute("placeholder");
    await expect(page.locator('.tl-shape[data-shape-id="shape:canvas-retired"]')).toHaveCount(0);
  };
  await assertCards();
  await page.reload();
  await assertCards();
});

for (const width of [1440, 390]) test(`${width}px 便签退役与画布管理入口`, async ({ page }) => {
  const state = await prepareZhiya(page, { count: 2, realClock: true, viewport: { width, height: width < 700 ? 844 : 900 } });
  state.setCanvasSnapshot({ legacyRecords: [{ id: "shape:retired-note", typeName: "shape", type: "fashion-note", x: 0, y: 0, props: { w: 260, h: 210, text: "不应恢复的旧便签", role: "note", tone: "#ff0000" } }] });
  await useCanvasPhotograph(page); await loadZhiya(page);
  await expect(page.getByRole("button", { name: "添加灵感便签", exact: true })).toHaveCount(0);
  await expect(page.getByText("不应恢复的旧便签", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "画布对象", exact: true })).toHaveCount(0);
  const functions = page.getByRole("button", { name: "全部功能模块", exact: true });
  await openCanvasFunction(page, "画布对象");
  await mkdir("output/add-nodes", { recursive: true });
  await page.screenshot({ path: `output/add-nodes/management-${width}.png`, animations: "disabled" });
  const objects = page.getByRole("region", { name: "画布对象", exact: true }); await expect(objects).toBeVisible();
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  await expect(functions).toBeFocused();
  await page.reload();
  await expect(page.getByText("不应恢复的旧便签", { exact: true })).toHaveCount(0);
  expect(state.errors).toEqual([]);
});
