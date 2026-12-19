import { fittingRoomFixture, seedFittingRoom } from "./fitting-room-fixture";
import { mkdir } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";
import { prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { PROJECT, NOW } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import {
  openCanvasFunction,
  returnCanvasHome,
} from "./canvas-function-navigation";

const SECOND = "spring-project";
const project = (id: string) => ({
  id,
  name: id === PROJECT ? "秋冬通勤服装设计" : "春夏轻盈系列",
  archived: false,
  assetCount: 0,
  coverAssetId: null,
  coverUrl: null,
  createdAt: NOW,
  updatedAt: NOW,
});
async function setup(page: Page, width = 1440) {
  const state = await prepareZhiya(page, {
    realClock: true,
    count: 0,
    viewport: { width, height: width < 768 ? 844 : 900 },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/projects?**", (route) => {
    const second =
      new URL(route.request().url()).searchParams.get("page") === "2";
    return route.fulfill({
      json: {
        items: [project(second ? SECOND : PROJECT)],
        page: second ? 2 : 1,
        pageSize: 1,
        hasMore: !second,
        total: 2,
        stats: { activeProjects: 2, totalAssets: 0, coverRate: 0 },
      },
    });
  });
  await page.route(`**/api/projects/${SECOND}`, (route) =>
    route.fulfill({ json: project(SECOND) }),
  );
  await page.route(/\/api\/projects\/[^/]+\/studio$/, (route) =>
    route.fulfill({ json: workspaceFixture() }),
  );
  await seedFittingRoom(page);
  return state;
}

test("退役的实时试穿链接返回原项目画布", async ({ page }) => {
  await setup(page);
  for (const query of ["tab=realtime", "tab=presentation&mode=realtime"]) {
    await page.goto(`/${PROJECT}/studio?${query}`);
    await expect(page).toHaveURL(`/${PROJECT}`);
    await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
  }
});

for (const width of [1440, 390]) {
  test(`${width}px首页快捷入口依次为试衣间和服装秀`, async ({
    page,
  }) => {
    await setup(page, width);
    await page.goto("/");
    const shortcuts = page.getByRole("region", { name: "创作快捷入口" });
    await expect(shortcuts.getByRole("button")).toHaveText(["试衣间", "服装秀"]);
    await expect(
      shortcuts.getByRole("button", { name: "服装秀", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /新建项目创作/ }).first(),
    ).toBeVisible();
    const nav = page.getByRole("navigation", {
      name: "工作区导航",
      exact: true,
    });
    await expect(nav.getByRole("link")).toHaveText([
      "首页",
      "项目",
      "资产库",
      "发现",
    ]);
    await expect(
      page.getByRole("button", { name: "快速新建项目" }),
    ).toHaveCount(0);
    await expect(nav.getByRole("button")).toHaveCount(0);
    await expect(
      nav.getByRole("link", { name: "发现", exact: true }),
    ).toHaveAttribute("href", "/trends");
    await mkdir("output/navigation-reorganization", { recursive: true });
    await page.screenshot({
      path: `output/navigation-reorganization/navigation-${width}.png`,
    });
    if (width < 768) await nav.getByRole("link", { name: "首页", exact: true }).press("Escape");
    await page.screenshot({
      path: `output/navigation-reorganization/home-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });

  test(`${width}px画布标题可重命名，独立试衣间切换项目后仍返回来源画布`, async ({ page }) => {
    const state = await setup(page, width);
    let name = project(PROJECT).name;
    let attempts = 0;
    await page.route(`**/api/projects/${PROJECT}`, (route) => {
      if (route.request().method() === "PATCH") {
        attempts += 1;
        if (attempts === 1) return route.fulfill({ status: 422, json: { message: "名称暂时无法保存" } });
        name = route.request().postDataJSON().name as string;
      }
      return route.fulfill({ json: { ...project(PROJECT), name } });
    });
    await loadZhiya(page);
    const chrome = page.locator("[data-canvas-chrome]");
    await expect(page.locator("[data-canvas-chrome] > *")).toHaveCount(width < 768 ? 2 : 1);
    await expect(chrome.getByRole("button", { name: "项目菜单", exact: true })).toBeVisible();
    await expect(chrome.getByRole("button", { name: "展开设计助手", exact: true })).toHaveCount(width < 768 ? 1 : 0);
    await expect(page.locator("[data-project-tasks]")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "返回首页", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "项目菜单", exact: true }).click();
    await expect(
      page
        .getByRole("group", { name: "项目菜单选项", exact: true })
        .getByRole("button"),
    ).toHaveText(["回到主页", "全部项目", "创建新项目", "重命名项目", "删除项目"]);
    await mkdir("output/navigation-reorganization", { recursive: true });
    await page.screenshot({
      path: `output/navigation-reorganization/canvas-menu-${width}.png`,
    });
    await page.getByRole("button", { name: "重命名项目", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "重命名项目" });
    await rename.getByRole("textbox", { name: "项目名称" }).fill("我的设计项目");
    await rename.getByRole("button", { name: "保存名称" }).click();
    await expect(rename.getByRole("alert")).toContainText("名称暂时无法保存");
    await expect(rename.getByRole("textbox", { name: "项目名称" })).toHaveValue("我的设计项目");
    await rename.getByRole("button", { name: "保存名称" }).click();
    await expect(rename).toBeHidden();
    const title = page.getByRole("button", { name: "项目菜单", exact: true });
    await expect(title).toContainText("我的设计项目");
    await expect(title).toBeFocused();
    await page
      .getByRole("button", { name: "全部功能模块", exact: true })
      .click();
    const catalog = page.getByRole("dialog", {
      name: "全部功能模块",
      exact: true,
    });
    for (const name of [
      "试衣间",
      "面料库",
      "服装秀",
      "生成文件",
      "导出画布 PNG",
      "画布操作说明",
    ]) {
      await expect(
        catalog.getByRole("button", { name, exact: true }),
      ).toHaveCount(1);
    }
    await expect(catalog.getByRole("button", { name: "实时试穿", exact: true })).toHaveCount(0);
    await page.screenshot({
      path: `output/navigation-reorganization/functions-${width}.png`,
    });
    await catalog.getByRole("searchbox").fill("项目");
    await catalog
      .getByRole("button", { name: "关闭全部功能", exact: true })
      .click();
    await openCanvasFunction(page, "试衣间");
    await expect(page.getByRole("region", { name: "试衣间", exact: true })).toBeVisible();
    await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`);
    const choice = page.getByRole("button", { name: "试衣间项目", exact: true });
    await choice.click();
    await page.getByRole("option", { name: "春夏轻盈系列", exact: true }).click();
    await expect(page).toHaveURL(`/fitting-room?projectId=${SECOND}&fromProjectId=${PROJECT}`);
    await page.reload();
    await expect(choice).toContainText("春夏轻盈系列");
    await page.getByRole("button", { name: "返回画布", exact: true }).click();
    await expect(page).toHaveURL(`/${PROJECT}`);
    await expect(
      page.getByRole("button", { name: "全部功能模块", exact: true }),
    ).toBeVisible();
    await returnCanvasHome(page);
    await expect(page).toHaveURL(/\/$/);
    expect(state.errors).toEqual([]);
  });

  test(`${width}px试衣间默认最近项目、完整项目选择和刷新恢复`, async ({
    page,
  }) => {
    await setup(page, width);
    await page.addInitScript(
      ({ id, now }) =>
        localStorage.setItem(
          "fashion:creative-visit:visual-designer",
          JSON.stringify({ projectId: id, path: `/${id}`, visitedAt: now }),
        ),
      { id: SECOND, now: NOW },
    );
    await page.goto("/fitting-room");
    const selector = page.getByRole("button", {
      name: "试衣间项目",
      exact: true,
    });
    await expect(selector).toContainText("春夏轻盈系列");
    await selector.click();
    await expect(
      page.getByRole("option", { name: "秋冬通勤服装设计", exact: true }),
    ).toBeVisible();
    await mkdir("output/navigation-reorganization", { recursive: true });
    await page.screenshot({
      path: `output/navigation-reorganization/fitting-room-selector-${width}.png`,
    });
    await page
      .getByRole("option", { name: "秋冬通勤服装设计", exact: true })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/fitting-room\\?projectId=${PROJECT}$`),
    );
    await expect(selector).toContainText("秋冬通勤服装设计");
    await page.reload();
    await expect(selector).toContainText("秋冬通勤服装设计");
    await page.screenshot({
      path: `output/navigation-reorganization/fitting-room-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("试衣间读取失败不显示其他项目内容；失效最近项目回退", async ({ page }) => {
  await setup(page);
  let fail = true;
  await page.route(`**/api/projects/${SECOND}`, (route) =>
    fail
      ? route.fulfill({ status: 404, json: { message: "项目不存在" } })
      : route.fulfill({ json: project(SECOND) }),
  );
  await page.addInitScript(
    ({ id, now }) =>
      localStorage.setItem(
        "fashion:creative-visit:visual-designer",
        JSON.stringify({ projectId: id, path: `/${id}`, visitedAt: now }),
      ),
    { id: SECOND, now: NOW },
  );
  await page.goto("/fitting-room");
  await expect(
    page.getByRole("button", { name: "试衣间项目", exact: true }),
  ).toContainText("秋冬通勤服装设计");
  await page.goto(`/fitting-room?projectId=${SECOND}`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "无法打开所选项目",
  );
  await expect(
    page.getByRole("tab", { name: "当前搭配", exact: true }),
  ).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "当前搭配", exact: true }),
  ).toBeVisible();
});

test("标题菜单删除必须确认，失败留在原画布，成功回到首页", async ({ page }) => {
  await setup(page);
  let deletes = 0;
  await page.route(`**/api/projects/${PROJECT}`, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    deletes++;
    return deletes === 1
      ? route.fulfill({ status: 503, json: { message: "删除服务暂不可用" } })
      : route.fulfill({ status: 204 });
  });
  await loadZhiya(page);
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "删除项目", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "删除项目", exact: true });
  await expect(dialog).toBeVisible();
  expect(deletes).toBe(0);
  await dialog.getByRole("button", { name: "保留项目" }).click();
  expect(deletes).toBe(0);
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "删除项目", exact: true }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("alert")).toContainText("删除服务暂不可用");
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(deletes).toBe(2);
});

test("非所有者不能从标题菜单删除项目", async ({ page }) => {
  await setup(page);
  await loadZhiya(page);
  await page.route(`**/api/projects/${PROJECT}`, (route) =>
    route.fulfill({ status: 403, json: { message: "无权访问该项目" } }),
  );
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "删除项目", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除项目" }).getByRole("alert"))
    .toContainText("无法确认删除权限。");
  await expect(page.getByRole("button", { name: "确认删除" })).toBeDisabled();
});

test("标题菜单创建失败可重试，复用请求编号后进入新画布", async ({ page }) => {
  await setup(page);
  const keys: string[] = [];
  await page.route("**/api/projects", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    return keys.length === 1
      ? route.fulfill({ status: 503, json: { message: "暂时无法创建" } })
      : route.fulfill({ json: project(SECOND) });
  });
  await loadZhiya(page);
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "创建新项目", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "暂时无法创建" }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await page.getByRole("button", { name: "重试创建", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${SECOND}$`));
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe("");
  expect(keys[0]).toBe(keys[1]);
});

test("试衣间无项目显示创建入口，只读项目禁止准备与编辑搭配", async ({ page }) => {
  await setup(page);
  await page.route("**/api/projects?**", (route) =>
    route.fulfill({
      json: {
        items: [],
        page: 1,
        pageSize: 50,
        hasMore: false,
        total: 0,
        stats: { activeProjects: 0, totalAssets: 0, coverRate: 0 },
      },
    }),
  );
  await page.goto("/fitting-room");
  await expect(
    page.getByRole("heading", { name: "在项目中开始试穿" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "新建项目", exact: true }),
  ).toBeVisible();
  await page.route(`**/api/projects/${PROJECT}/fitting-room`, route =>
    route.fulfill({ json: fittingRoomFixture(PROJECT, false) }));
  await page.goto(`/fitting-room?projectId=${PROJECT}`);
  await expect(
    page.getByRole("button", { name: "从项目中添加单品", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("tab", { name: "当前搭配", exact: true })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "返回画布", exact: true }),
  ).toBeEnabled();
});
