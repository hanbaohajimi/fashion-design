import type { Page } from "@playwright/test";
import { test, expect, seedVisualApp, settleImages, PROJECT } from "./fixtures";
import {
  contrastFailures,
  controlFontFailures,
} from "../e2e/review-accessibility";
import { workspaceFixture } from "./workspace-fixture";
import { seedCollectionWorkbench } from "../e2e/collection-workbench-fixture";

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await seedCollectionWorkbench(page, PROJECT, workspaceFixture());
});

async function expectInitialCanvas(page: Page) {
  const canvas = page.getByRole("region", { name: "设计工作流画布" });
  await expect(canvas.getByRole("button", { name: "全部功能模块" })).toBeVisible();
  await expect(canvas.getByRole("textbox", { name: "文本内容" })).toHaveValue(/藏蓝配色/u);
  const look = canvas.getByRole("group", { name: "藏蓝通勤外套" });
  await expect(look.getByRole("button", { name: "重命名作品 藏蓝通勤外套" })).toBeVisible();
  await expect(page.getByRole("button", { name: "历史对话", exact: true })).toHaveText("外套设计");
  const assistant = page.locator('dialog[data-floating="true"][open]');
  await expect(assistant).toBeVisible();
  await expect(look).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const [artwork, panel] = await Promise.all([look.boundingBox(), assistant.boundingBox()]);
    return !!artwork && !!panel && artwork.x + artwork.width <= panel.x;
  }, { message: "初次进入画布时，默认助手浮窗不应遮挡作品" }).toBe(true);
}

for (const width of [1440]) {
  test(`素材选择器 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
      route.fulfill({ json: workspaceFixture() }),
    );
    await page.goto(`/${PROJECT}/studio?tab=planning`);
    await page.getByRole("button", { name: "切换系列", exact: true }).click();
    await page.getByRole("button", { name: "新建系列", exact: true }).click();
    await page.getByRole("button", { name: "选择项目设计图", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "选择系列核心款" });
    await expect(dialog.getByRole("button", { name: /^选择图片 \d+$/u })).toHaveCount(3);
    await settleImages(page);
    await expect(page).toHaveScreenshot(`asset-picker-${width}.png`);
  });
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`workspace ${viewport.width}`, () => {
    test.use({
      viewport,
    });
    for (const tab of [
      "tasks",
      "styles",
      "experiments",
      "patterns",
      "presentation",
      "runway",
      "brand",
      "planning",
      "tech",
      "samples",
    ]) {
      test(`${tab} ${viewport.width}`, async ({ page }) => {
        await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
          route.fulfill({ json: workspaceFixture() }),
        );
        await page.goto(
          `/${PROJECT}/studio?tab=${tab}${tab === "runway" ? "&showId=show-1&runId=run-1" : ""}`,
        );
        // Retired tabs all return to the same project canvas.
        const redirected = tab !== "runway" && tab !== "planning";
        if (redirected) {
          await expect(page).toHaveURL(`/${PROJECT}`);
          await expectInitialCanvas(page);
        } else {
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          await expect(page.locator(`main[data-studio-page="${tab}"][data-guide-ready="true"]`)).toBeVisible();
          if (tab === "planning") await expect(page.getByRole("region", { name: "系列工作台" })).toBeVisible();
        }
        await settleImages(page);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(await controlFontFailures(page)).toEqual([]);
        expect(await contrastFailures(page, true)).toEqual([]);
        await expect(page).toHaveScreenshot(
          `workspace-${redirected ? "canvas" : tab}-${viewport.width}.png`,
          { fullPage: true },
        );
      });
    }
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
]) {
  test.describe(`${viewport.width}`, () => {
    test.use({
      viewport,
    });
    for (const screen of [
      "login",
      "projects",
      "fabrics",
      "invalid-link",
    ]) {
      test(`${screen} ${viewport.width}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(
          screen === "projects"
            ? "/projects"
            : screen === "invalid-link"
              ? "/auth/confirm"
              : `/${screen}`,
        );
        await expect(page.locator("main")).toBeVisible();
        if (screen === "projects")
          await expect(page.locator("article")).toHaveCount(2);
        if (screen === "projects") {
          if (viewport.width < 768) await page.getByRole("button", { name: "展开工作区目录" }).click();
          await expect(page.getByRole("navigation", { name: "工作区导航" }).getByRole("link"))
            .toHaveText(["首页", "项目", "资产库", "发现"]);
          if (viewport.width < 768) await page.getByRole("button", { name: "收起工作区目录" }).click();
        }
        if (screen === "fabrics")
          await expect(
            page
              .getByRole("img", { name: "棉布、哑光、通勤", exact: true })
              .first(),
          ).toBeVisible();
        if (screen === "invalid-link")
          await expect(page.getByRole("link", { name: /登录/u })).toBeVisible();
        await settleImages(page);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(await controlFontFailures(page)).toEqual([]);
        expect(await contrastFailures(page)).toEqual([]);
        if (viewport.width < 768)
          expect(
            await page
              .locator(
                'main button,main input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),main select,main summary',
              )
              .evaluateAll((elements) => {
                const minimum = parseFloat(
                  getComputedStyle(document.documentElement).getPropertyValue(
                    "--control-height-touch",
                  ),
                );
                return elements
                  .filter((element) =>
                    element.checkVisibility({ checkVisibilityCSS: true }),
                  )
                  .map((element) => ({
                    text:
                      element.getAttribute("aria-label") ??
                      element.textContent?.trim().slice(0, 30),
                    height: element.getBoundingClientRect().height,
                    width: element.getBoundingClientRect().width,
                  }))
                  .filter(
                    (item) =>
                      item.height + 0.1 < minimum || item.width + 0.1 < minimum,
                  );
              }),
          ).toEqual([]);
        await expect(page).toHaveScreenshot(`${screen}-${viewport.width}.png`, {
          fullPage: screen !== "fabrics",
        });
        if (screen === "fabrics") {
          const card = page.getByRole("article").first();
          await card.getByRole("button", { name: /查看面料规格：/u }).click();
          await expect(card.getByRole("button", { name: /完整档案：/u })).toBeVisible();
          expect(await controlFontFailures(page)).toEqual([]);
          expect(await contrastFailures(page)).toEqual([]);
          await expect(page).toHaveScreenshot(`fabrics-back-${viewport.width}.png`);
        }
      });
    }
  });
}

test("project empty and failure states", async ({ page }) => {
  await page.route("**/api/projects?*", (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, hasMore: false } }),
  );
  await page.goto("/projects");
  await expect(
    page.getByRole("heading", { name: "还没有项目" }),
  ).toBeVisible();
  await expect(page.locator('main button[data-variant="primary"]')).toHaveText([
    "创建第一个项目",
  ]);
  await expect(page.getByRole("button", { name: "新建项目", exact: true })).toBeEnabled();
  await expect(page).toHaveScreenshot("projects-empty.png");
  await page.route("**/api/projects?*", (route) =>
    route.fulfill({
      status: 503,
      json: { message: "项目暂时无法读取，请重试" },
    }),
  );
  await page.reload();
  await expect(
    page.getByText("项目暂时无法读取，请重试", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveScreenshot("projects-error.png");
});

test("项目管理保留命名创建链接与对话框", async ({ page }) => {
  await page.goto("/projects?new=1");
  await expect(page).toHaveURL(/\/projects\?new=1$/u);
  await expect(
    page.getByRole("dialog", { name: "给新系列一个名字" }),
  ).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "给新系列一个名字" }),
  ).toBeHidden();
  await expect(page).toHaveURL(/\/projects$/u);
});


for (const tab of ["设计方向", "系列扩展"]) {
  test(`系列工作台只读视图 · ${tab}`, async ({ page }) => {
    await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
      route.fulfill({ json: { ...workspaceFixture(), capabilities: { edit: false }, role: "VIEWER" } }),
    );
    await page.goto(`/${PROJECT}/studio?tab=planning`);
    await expect(page.getByText("只读", { exact: true }).first()).toBeVisible();
    const target = page.getByRole("tab", { name: tab, exact: true });
    await target.click();
    await expect(target).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "城市漫步 · 秋冬", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "重命名系列" })).toHaveCount(0);
    await expect(page.locator('main button[data-variant="primary"]:enabled')).toHaveCount(0);
    await settleImages(page);
    expect(await contrastFailures(page, true)).toEqual([]);
    await expect(page).toHaveScreenshot(`workspace-${tab === "设计方向" ? "direction" : "looks"}-readonly.png`, {
      fullPage: true,
    });
  });
}

test("系列保存失败保留可重试的完整草稿", async ({ page }) => {
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: workspaceFixture() }));
  await page.route("**/api/collections/collection-1/dna", route =>
    route.fulfill({ status: 503, json: { message: "设计方向暂时无法保存，请重试" } }),
  );
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const field = page.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
  await field.fill("哑光棉尼龙，细斜纹");
  await expect(page.getByRole("button", { name: "重试保存", exact: true })).toBeEnabled();
  await expect(field).toHaveValue("哑光棉尼龙，细斜纹");
  await expect(page.getByRole("img", { name: "系列核心款", exact: true })).toBeVisible();
  await field.blur();
  await settleImages(page);
  expect(await contrastFailures(page, true)).toEqual([]);
  await expect(page).toHaveScreenshot("workspace-dna-save-failure.png", { fullPage: true });
});

test("核心款预览失败保留编辑区，刷新资料可恢复原图", async ({ page }) => {
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: workspaceFixture() }));
  let offline = true;
  await page.route("**/visual-garment.svg", route =>
    offline ? route.fulfill({ status: 503, body: "" }) : route.fallback(),
  );
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const reference = page.getByRole("region", { name: "系列参考" });
  const preview = reference.getByRole("img", { name: "系列核心款", exact: true });
  await expect(preview).toHaveText("图片暂时无法加载");
  await expect(reference.getByRole("button", { name: "重试预览" })).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" })).toBeEditable();
  await settleImages(page);
  expect(await contrastFailures(page, true)).toEqual([]);
  await expect(page).toHaveScreenshot("workspace-hero-image-failure.png", { fullPage: true });
  offline = false;
  await page.getByRole("button", { name: "刷新资料" }).click();
  await expect(preview).toBeVisible();
  await expect(preview).toHaveJSProperty("naturalWidth", 600);
  await expect(reference.getByRole("button", { name: "重试预览" })).toHaveCount(0);
});

test.describe("studio desktop", () => {
  test.use({
    viewport: { width: 1440, height: 900 },
  });
  test("assistant actions remain reachable", async ({
    page,
  }) => {
    await page.goto(`/${PROJECT}`);
    await expectInitialCanvas(page);
    await settleImages(page);
    const send = page.getByRole("button", { name: "发送需求", exact: true });
    await expect(send).toBeInViewport({ ratio: 1 });
    for (const target of [
      send,
      page.getByRole("button", { name: "收起设计助手" }),
      page.getByRole("button", { name: "历史对话", exact: true }),
    ]) {
      await expect(target).toBeInViewport({ ratio: 1 });
    }
    await expect(page).toHaveScreenshot("studio-assistant-desktop.png");
    await page.getByRole("button", { name: "历史对话", exact: true }).click();
    await expect(page.getByRole("group", { name: "历史对话选项" })).toBeVisible();
    await expect(page).toHaveScreenshot("studio-menu-desktop.png");
  });
});
