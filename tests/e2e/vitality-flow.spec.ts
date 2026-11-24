import { test, expect } from "@playwright/test";

import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
test("首页项目可往返系列工作台，窄屏和减弱动态均可使用", async ({
  page,
}) => {
  await seedVisualApp(page);
  const data = workspaceFixture();
  await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) => route.fulfill({ json: data }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "最近项目" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "最近项目" }).getByRole("link", { name: /秋冬通勤服装设计/ }),
  ).toHaveCount(1);
  await page.screenshot({
    path: "output/playwright/vitality-projects-desktop.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: /秋冬通勤服装设计/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  await expect(page.getByRole("tab", { name: "款式规划", exact: true })).toBeVisible();
  await page.screenshot({
    path: "output/playwright/vitality-studio-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}import { test, expect } from "@playwright/test";

import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
test("首页项目可往返系列工作台，窄屏和减弱动态均可使用", async ({
  page,
}) => {
  await seedVisualApp(page);
  const data = workspaceFixture();
  await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) => route.fulfill({ json: data }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "最近项目" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "最近项目" }).getByRole("link", { name: /秋冬通勤服装设计/ }),
  ).toHaveCount(1);
  await page.screenshot({
    path: "output/playwright/vitality-projects-desktop.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: /秋冬通勤服装设计/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
));
  await page.goto("/");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "最近项目", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /秋冬通勤服装设计/ }),
  ).toHaveAttribute("href", `/${PROJECT}`);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(
    page.getByRole("link", { name: /秋冬通勤服装设计/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "output/playwright/vitality-projects-mobile.png",
    fullPage: true,
  });
  for (const path of ["/fabrics", "/login"]) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `output/playwright/vitality-${path.slice(1)}-mobile.png`,
      fullPage: true,
    });
  }
});
