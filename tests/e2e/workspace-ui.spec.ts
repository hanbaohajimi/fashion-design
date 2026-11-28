import { expect, test } from "@playwright/test";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { studioFixture } from "../../apps/web/src/modules/studio/studio-test-fixtures";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";

const studioUrl = `**/api/projects/${PROJECT}/studio`;
const planningUrl = `/${PROJECT}/studio?tab=planning`;

test.beforeEach(async ({ page }) => {
  const data = workspaceFixture();
  await seedVisualApp(page);
  await page.route(studioUrl, (route) => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
});

test("只读系列可查看设计方向", async ({ page }) => {
  const data = workspaceFixture();
  await page.route(studioUrl, (route) => route.fulfill({
    json: {
      ...data,
      capabilities: { edit: false },
    },
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(planningUrl);
  await expect(page.getByRole("textbox", { name: /面料关键词/ })).toBeDisabled();
  await expect(page.locator('button[type="submit"]:enabled')).toHaveCount(0);
});

test("空系列工作台保留系列选择和工作区目录", async ({ page }) => {
  const empty = studioFixture({ assets: [] });
  await page.route(studioUrl, (route) => route.fulfill({ json: empty }));
  await seedCollectionWorkbench(page, PROJECT, empty);
  await page.setViewportSize({ width: 683, height: 384 });
  await page.goto(planningUrl);
  await expect(page.getByRole("heading", { name: "建立系列", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回系列列表", exact: true }).click();
  await expect(page.getByRole("heading", { name: "选择系列", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "工作区导航", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("工作室读取失败后可重试进入系列工作台", async ({ page }) => {
  let shouldFail = true;
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(studioUrl, async (route) => {
    await gate;
    if (!shouldFail) return route.fallback();
    await route.fulfill({ status: 503, json: { message: "工作室暂时无法读取" } });
  });
  try {
    await page.goto(planningUrl);
    await expect(page.getByLabel("正在加载工作室资料", { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByRole("heading", { name: "工作室暂时无法打开" })).toBeVisible();
  shouldFail = false;
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.getByRole("tab", { name: "设计方向", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/tab=planning/u);
});
