import { expect, test } from "@playwright/test";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { contrastFailures } from "./review-accessibility";

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 720, height: 450 },
]) {
  test(`系列工作台导航、对象和表单在 ${viewport.width} 可达且没有文字对比度回退`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await seedVisualApp(page);
    const data = workspaceFixture();
    await seedCollectionWorkbench(page, PROJECT, data);
    await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
      route.fulfill({ json: data }),
    );
    for (const path of ["/", `/${PROJECT}/studio?tab=planning`]) {
      await page.goto(path);
      if (path === "/") {
        await expect(
          page.getByRole("navigation", { name: "工作区导航", exact: true }),
        ).toBeVisible();
      } else
        await expect(
          page.getByRole("button", { name: "返回画布", exact: true }),
        ).toBeVisible();
      await expect(page.locator("main h1, main h2").first()).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(await contrastFailures(page)).toEqual([]);
    }
  });
}
