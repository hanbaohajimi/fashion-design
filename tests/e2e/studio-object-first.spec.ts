import { test, expect } from "@playwright/test";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";

test.beforeEach(async ({ page }) => {
  const data = workspaceFixture();
  await seedVisualApp(page);
  await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) => route.fulfill({ json: data }));
});

test("系列位置收起后再选同一位置保留草稿", async ({ page }) => {
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const position = page.getByRole("button", { name: /轻薄外套主推款/ });
  await position.click();
  const name = page.getByLabel("位置名称", { exact: true });
  await name.fill("尚未保存的位置");
  await page.getByRole("button", { name: "关闭位置编辑" }).click();
  await position.click();
  await expect(name).toHaveValue("尚未保存的位置");
});

test("旧工作室入口返回同一项目，并保留来源资料编号", async ({ page }) => {
  const source = "assetId=asset-a";
  for (const tab of ["styles", "experiments", "patterns", "tech", "samples", "presentation", "tasks", "team", "brand"]) {
    await page.goto(`/${PROJECT}/studio?tab=${tab}&${source}&styleRevisionId=revision-a`);
    await expect(page).toHaveURL(`/${PROJECT}?${source}`);
  }
});

for (const width of [1738, 1440, 1280, 1199, 1024, 720, 390, 320]) {
  test(`系列工作台在 ${width}px 可达且无横向溢出`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 720 ? 450 : width < 768 ? 812 : 768 });
    await page.goto(`/${PROJECT}/studio?tab=planning`);
    await expect(page.getByRole("tab", { name: "款式规划", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "工作区导航", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
