import { test, expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { seedVisualApp, settleImages, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { contrastFailures } from "./review-accessibility";
import { openCanvasFunction } from "./canvas-function-navigation";
import { prepareZhiya } from "./zhiya-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";

async function openNavigation(page: Page) {
  const rail = page.getByRole("complementary", { name: "工作区目录" });
  const reopen = page.getByRole("button", { name: "展开工作区目录", exact: true });
  await expect(rail.or(reopen).first()).toBeVisible();
  if (await reopen.isVisible()) await reopen.click();
  await expect(rail).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    route.fulfill({ json: workspaceFixture() }),
  );
});

test("目录只展示全局页面，从全部功能打开面料库并返回来源画布", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/projects");
  await openNavigation(page);
  await expect(page.getByRole("navigation", { name: "工作区导航" }).getByRole("link"))
    .toHaveText(["首页", "项目", "资产库", "发现"]);

  await page.goto(`/${PROJECT}`);
  await openCanvasFunction(page, "面料库");
  const picker = page.getByRole("dialog", { name: "选择面料", exact: true });
  await expect(picker.getByRole("button", { name: "棉布 哑光 通勤", exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(`/${PROJECT}`);
  await picker.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(page.getByRole("button", { name: "全部功能模块", exact: true })).toBeFocused();

  await openCanvasFunction(page, "面料库");
  await picker.getByRole("button", { name: "完整面料库", exact: true }).click();
  await expect(page).toHaveURL(`/fabrics?from=board&boardId=${PROJECT}`);
  await expect(page.getByRole("heading", { name: "面料库", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "返回设计画布", exact: true }).click();
  await expect(page).toHaveURL(`/${PROJECT}`);
  await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
});

for (const width of [1440, 1366, 1024, 390, 375])
  test(`统一导航 ${width}：跨页外观、账户位置和当前入口保持一致`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await seedCollectionWorkbench(page, PROJECT, workspaceFixture());
    await page.setViewportSize({
      width,
      height:
        width === 1366 ? 768 : width === 375 ? 812 : width < 768 ? 844 : 900,
    });
    const pages = [
      ["home", "/"],
      ["projects", "/projects"],
      ["planning", `/${PROJECT}/studio?tab=planning`],
      ["fabrics", `/fabrics?from=board&boardId=${PROJECT}`],
    ] as const;
    let baseline: unknown;
    for (const [name, url] of pages) {
      await page.goto(url);
      if (name === "fabrics")
        await expect(
          page
            .getByRole("img", { name: "棉布、哑光、通勤", exact: true })
            .first(),
        ).toBeVisible();
      const rail = page.getByRole("complementary", { name: "工作区目录" });
      await openNavigation(page);
      await expect(rail).toBeVisible();
      await expect(rail.locator("img")).toHaveAttribute(
        "src",
        /logo-original-transparent/,
      );
      const account = rail.getByRole("button", { name: "designer@example.com", exact: true });
      await expect(account).toBeInViewport();
      await expect(account).toHaveCSS("min-height", "44px");
      await account.click();
      await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(account).toBeFocused();
      const geometry = await rail.evaluate((element) => {
        const style = getComputedStyle(element),
          bounds = element.getBoundingClientRect();
        const account = element.querySelector('summary[aria-label="designer@example.com"]')
          ?.getBoundingClientRect();
        return {
          background: style.backgroundColor,
          color: style.color,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          accountY: account?.y,
        };
      });
      const expectedSurface = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.background = "var(--color-navigation)";
        document.body.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      expect(geometry.background).toBe(expectedSurface);
      if (baseline) expect(geometry).toEqual(baseline);
      else baseline = geometry;
      await expect(rail.locator('[aria-current="page"]:visible')).toHaveCount(name === "fabrics" ? 0 : 1);
      expect(
        await contrastFailures(page, true, "[data-archive-navigation]"),
      ).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (name === "planning") {
        await expect(page.getByRole("region", { name: "系列工作台" })).toBeVisible();
        await expect(
          page.getByRole("button", { name: "返回画布", exact: true }),
        ).toBeInViewport();
      }
      if (process.env.CAPTURE_NAVIGATION) {
        await settleImages(page);
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          (document.activeElement as HTMLElement)?.blur();
        });
        await mkdir("output/unified-navigation/screens", { recursive: true });
        await page.screenshot({
          path: `output/unified-navigation/screens/${name}-${width}.png`,
          animations: "disabled",
        });
      }
    }
  });

test("工作室经目录离开时保留草稿确认与返回画布", async ({ page }) => {
  const show = runwayShowFixture({ projectId: PROJECT, runs: [] });
  await page.route(`**/api/projects/${PROJECT}/runway/shows?**`, route =>
    route.fulfill({ json: { items: [show], nextCursor: null } }),
  );
  await page.route(`**/api/projects/${PROJECT}/runway/shows/${show.id}`, route =>
    route.fulfill({ json: show }),
  );
  await page.goto(`/${PROJECT}/studio?tab=runway`);
  const name = page.getByRole("textbox", { name: "服装秀名称", exact: true });
  await name.fill("仍在编辑的服装秀");
  const navigation = page.getByRole("navigation", {
    name: "工作区导航",
    exact: true,
  });
  await navigation.getByRole("link", { name: "项目", exact: true }).click();
  const guard = page.getByRole("dialog", { name: "保留未保存的修改" });
  await guard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(name).toHaveValue("仍在编辑的服装秀");
  await navigation.getByRole("link", { name: "项目", exact: true }).click();
  await guard.getByRole("button", { name: "丢弃并离开", exact: true }).click();
  await expect(page).toHaveURL("/projects");
  await page.goBack();
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await expect(page.locator("[data-archive-navigation]")).toHaveCount(0);
});

for (const width of [1440, 390])
  test(`从首页进入项目和系列工作台，返回画布后可回到主页 ${width}`, async ({ page }) => {
    await prepareZhiya(page, { count: 1, realClock: true, viewport: { width, height: 900 } });
    const data = workspaceFixture();
    await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
    const records = await seedCollectionWorkbench(page, PROJECT, data);
    await page.goto("/");
    await page.getByRole("link", { name: /秋冬通勤服装设计/ }).click();
    await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
    await expect(page.locator("[data-archive-navigation]")).toHaveCount(0);
    await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
    const catalog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
    await expect(catalog.getByRole("button", { name: "系列工作台", exact: true })).toBeVisible();
    await expect(catalog.getByRole("button", { name: "技术包", exact: true })).toHaveCount(0);
    await catalog.getByRole("searchbox", { name: "搜索功能" }).fill("技术包");
    await expect(catalog.getByRole("status")).toHaveText("没有找到相关功能");
    await openCanvasFunction(page, "系列工作台");
    await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
    const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "城市漫步 · 秋冬", exact: true })).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "设计方向", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByRole("textbox", { name: /面料关键词/ })).toHaveValue("哑光棉尼龙");
    await dialog.getByRole("button", { name: "返回画布", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
    expect(records.writes).toEqual([]);
    await page.getByRole("button", { name: "项目菜单", exact: true }).click();
    await page.getByRole("button", { name: "回到主页", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    const account = page
      .getByRole("complementary", { name: "工作区目录" })
      .getByRole("button", { name: "designer@example.com", exact: true });
    await openNavigation(page);
    await account.click();
    await expect(
      page.getByRole("button", { name: "退出登录", exact: true }),
    ).toBeInViewport();
    if (width < 768 && process.env.CAPTURE_NAVIGATION)
      await page.screenshot({
        path: "output/unified-navigation/screens/account-menu-390.png",
      });
    await page.keyboard.press("Escape");
    await expect(account).toBeFocused();
  });
