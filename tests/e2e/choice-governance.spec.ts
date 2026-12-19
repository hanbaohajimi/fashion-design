import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { openSurface } from "./desktop-agent-surfaces";
import { seedFittingRoom } from "./fitting-room-fixture";

const artifacts = "output/choice-governance/screenshots";

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mkdir(artifacts, { recursive: true });
});

async function paletteChoices(page: Page) {
  const data = workspaceFixture();
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await openSurface(page, "planning", `/${PROJECT}/studio?tab=planning`);
  await page.getByRole("button", { name: "探索配色", exact: true }).click();
  const panel = page.getByRole("region", { name: "配色探索" });
  return {
    panel, writes,
    amount: panel.getByRole("button", { name: "追加数量", exact: true }),
  };
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function boundsOf(control: Locator) {
  const bounds = await control.boundingBox();
  if (!bounds) throw new Error("测试控件不可见");
  return bounds;
}

test("旧任务入口回到画布，配色短选项平铺，追加数量回显但不提交，弹层最多264px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSurface(page, "tasks", `/${PROJECT}/studio?tab=tasks`);
  const submissions: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST") submissions.push(request.url());
  });
  const { amount, panel, writes } = await paletteChoices(page);
  const strategy = panel.getByRole("radiogroup", { name: "配色策略" });
  await expect(strategy.getByRole("radio")).toHaveCount(3);
  await strategy.getByRole("radio", { name: "互补色" }).click();
  await expect(strategy.getByRole("radio", { name: "互补色" })).toBeChecked();
  await amount.click();
  const list = page.getByRole("listbox", { name: "追加数量" });
  await expect(list).toBeVisible();
  const popup = page.locator('[data-popup-kind="anchored"]');
  expect((await boundsOf(popup)).height).toBeLessThanOrEqual(264);
  await page.screenshot({ path: `${artifacts}/desktop-palette-select.png` });
  await list.getByRole("option", { name: "2 色", exact: true }).click();
  await expect(amount).toHaveText("2 色");
  await expect(panel.getByRole("list", { name: "建议颜色" }).getByRole("listitem")).toHaveCount(2);
  expect(submissions).toEqual([]);
  expect(writes).toEqual([]);
  await noOverflow(page);
});

async function projectChoices(page: Page) {
  await seedFittingRoom(page);
  const projects = Array.from({ length: 12 }, (_, index) => ({
    id: index === 0 ? PROJECT : `collection-${index + 1}`,
    name: `羊绒系列 ${index + 1}`, archived: false, assetCount: 0, coverAssetId: null,
    coverUrl: null, createdAt: NOW, updatedAt: NOW, lastEditedAt: NOW,
  }));
  await page.route("**/api/projects?**", route => route.fulfill({ json: {
    items: projects, total: projects.length, hasMore: false, page: 1, nextCursor: null,
  } }));
  for (const project of projects) {
    await page.route(`**/api/projects/${project.id}`, route => route.fulfill({ json: project }));
  }
  await page.goto(`/fitting-room?projectId=${PROJECT}`);
  const current = page.getByRole("button", { name: "试衣间项目" });
  await expect(current).toHaveText("羊绒系列 1");
  return current;
}

test("试衣间长列表搜索中文、空结果和取消后保留当前项目", async ({ page }) => {
  const current = await projectChoices(page);
  await current.click();
  const search = page.getByRole("combobox", { name: "搜索试衣间项目" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(12);
  const popup = page.locator('[data-popup-kind="anchored"]');
  expect((await boundsOf(popup)).height).toBeLessThanOrEqual(264);
  await search.fill("羊绒系列 12");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.screenshot({ path: `${artifacts}/desktop-project-search.png` });
  await search.fill("不存在的项目");
  await expect(page.getByRole("status").filter({ hasText: "没有匹配的已加载选项" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(current).toBeFocused();
  await expect(current).toHaveText("羊绒系列 1");
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}`);
  await current.click();
  await search.fill("羊绒系列 12");
  await page.getByRole("option", { name: "羊绒系列 12" }).click();
  await expect(current).toHaveText("羊绒系列 12");
  await expect(page).toHaveURL("/fitting-room?projectId=collection-12");
});

test("窄窗口上方往下展开，底部使用抽屉且缩小视口不改变形态", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { amount, writes } = await paletteChoices(page);
  await expect(amount).toBeVisible();
  await amount.evaluate(element => element.scrollIntoView({ block: "end", behavior: "instant" }));
  const lower = await boundsOf(amount);
  expect(lower.y + lower.height / 2).toBeGreaterThanOrEqual(844 / 2);
  await amount.click();
  const sheet = page.getByRole("dialog", { name: "追加数量", exact: true });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-popup-kind="sheet"]')).toBeVisible();
  await expect(sheet.getByRole("option")).toHaveCount(5);
  await page.setViewportSize({ width: 390, height: 500 });
  await expect(sheet.locator('[data-popup-kind="sheet"]')).toBeVisible();
  const bounds = await boundsOf(sheet);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
  await page.screenshot({ path: `${artifacts}/phone-bottom-sheet-keyboard.png` });
  await page.keyboard.press("Escape");
  await expect(amount).toBeFocused();
  await expect(amount).toHaveText("3 色");
  expect(writes).toEqual([]);
  await noOverflow(page);

  await page.setViewportSize({ width: 390, height: 844 });
  const current = await projectChoices(page);
  const triggerBox = await boundsOf(current);
  expect(triggerBox.y + triggerBox.height / 2).toBeLessThan(844 / 2);
  await current.click();
  const topPopup = page.locator('[data-popup-kind="anchored"]');
  await expect(topPopup).toBeVisible();
  expect((await boundsOf(topPopup)).height).toBeLessThanOrEqual(264);
  expect((await boundsOf(topPopup)).y).toBeGreaterThanOrEqual(triggerBox.y + triggerBox.height);
  await page.screenshot({ path: `${artifacts}/phone-top-select.png` });
  await page.keyboard.press("Escape");
  await expect(current).toBeFocused();

  // The same trigger opens a sheet when there is no longer room below.
  await page.setViewportSize({ width: 390, height: 300 });
  await current.click();
  const projects = page.getByRole("dialog", { name: "试衣间项目", exact: true });
  await projects.getByRole("combobox", { name: "搜索试衣间项目" }).fill("羊绒系列 12");
  await page.setViewportSize({ width: 390, height: 260 });
  await expect(projects.locator('[data-popup-kind="sheet"]')).toBeVisible();
  await expect(projects.getByRole("option")).toHaveCount(1);
  const resized = await boundsOf(projects);
  expect(resized.y).toBeGreaterThanOrEqual(0);
  expect(resized.y + resized.height).toBeLessThanOrEqual(260);
  await page.keyboard.press("Escape");
  await expect(current).toBeFocused();
  await expect(current).toHaveText("羊绒系列 1");
  await noOverflow(page);
});
