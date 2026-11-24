import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { chooseValue, valueControl } from "./choice-control";

const artifacts = "output/choice-governance/screenshots";

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mkdir(artifacts, { recursive: true });
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) => {
    const data = workspaceFixture();
    const brand = data.brandProfiles[0];
    if (!brand) throw new Error("测试资料缺少品牌");
    data.brandProfiles = Array.from({ length: 12 }, (_, index) => ({
      ...brand,
      id: `brand-${index + 1}`,
      currentRevision: {
        ...brand.currentRevision,
        id: `brand-revision-${index + 1}`,
        payload: {
          ...brand.currentRevision.payload,
          name: `品牌资料 ${index + 1}`,
        },
      },
    }));
    return route.fulfill({ json: data });
  });
});

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

async function boundsOf(control: Locator) {
  const bounds = await control.boundingBox();
  if (!bounds) throw new Error("测试控件不可见");
  return bounds;
}

test("桌面短选项平铺，任务类型回显但不提交，弹层最多264px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") writes.push(request.url());
  });
  await page.goto(`/${PROJECT}/studio?tab=tasks`);
  const task = valueControl(page, "任务类型");
  await task.click();
  await expect(page.getByRole("listbox", { name: "任务类型" })).toBeVisible();
  const popup = page.locator('[data-popup-kind="anchored"]');
  expect((await boundsOf(popup)).height).toBeLessThanOrEqual(264);
  await page.screenshot({ path: `${artifacts}/desktop-task-select.png` });
  await page.getByRole("option", { name: /服装细节改款/ }).click();
  await expect(task).toContainText("服装细节改款");
  expect(writes).toEqual([]);
  await noOverflow(page);
});

test("长列表搜索中文、空结果和取消不修改当前品牌", async ({ page }) => {
  await page.goto(`/${PROJECT}/studio?tab=tasks`);
  await page.locator("summary").filter({ hasText: "品牌关联" }).click();
  const brand = valueControl(page, "采用品牌资料");
  await brand.click();
  const search = page.getByRole("combobox", { name: "搜索采用品牌资料" });
  await expect(search).toBeFocused();
  await search.fill("品牌资料 12");
  await expect(page.getByRole("option")).toHaveCount(1);
  const popup = page.locator('[data-popup-kind="anchored"]');
  expect((await boundsOf(popup)).height).toBeLessThanOrEqual(264);
  await page.screenshot({ path: `${artifacts}/desktop-brand-search.png` });
  await search.fill("不存在的品牌");
  await expect(
    page.getByRole("status").filter({ hasText: "没有匹配的已加载选项" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(brand).toBeFocused();
  await expect(brand).toContainText("本次不关联品牌");
  await chooseValue(brand, "brand-12");
  await expect(brand).toContainText("品牌资料 12");
});

test("手机上方往下展开，底部使用Sheet且缩小视口不改变形态", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${PROJECT}/studio?tab=tasks`);
  const task = valueControl(page, "任务类型");
  await expect(task).toBeVisible();
  await task.scrollIntoViewIfNeeded();
  await task.click();
  const topPopup = page.locator('[data-popup-kind="anchored"]');
  await expect(topPopup).toBeVisible();
  expect((await boundsOf(topPopup)).height).toBeLessThanOrEqual(264);
  const triggerBox = await boundsOf(task);
  expect((await boundsOf(topPopup)).y).toBeGreaterThanOrEqual(
    triggerBox.y + triggerBox.height,
  );
  await page.screenshot({ path: `${artifacts}/phone-top-select.png` });
  await page.keyboard.press("Escape");
  await page.locator("summary").filter({ hasText: "品牌关联" }).click();
  const brand = valueControl(page, "采用品牌资料");
  await brand.scrollIntoViewIfNeeded();
  await brand.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    window.scrollBy(0, bounds.bottom - innerHeight + 100);
  });
  await brand.click();
  const sheet = page.getByRole("dialog", { name: "采用品牌资料", exact: true });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-popup-kind="sheet"]')).toBeVisible();
  await page
    .getByRole("combobox", { name: "搜索采用品牌资料" })
    .fill("品牌资料 12");
  await page.setViewportSize({ width: 390, height: 500 });
  await expect(sheet.locator('[data-popup-kind="sheet"]')).toBeVisible();
  const bounds = await boundsOf(sheet);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
  await page.screenshot({
    path: `${artifacts}/phone-bottom-sheet-keyboard.png`,
  });
  await page.keyboard.press("Escape");
  await expect(brand).toBeFocused();
  await expect(brand).toContainText("本次不关联品牌");
  await noOverflow(page);
});
