import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { PROJECT, NOW } from "../visual/fixtures";
import { seedFittingRoom } from "./fitting-room-fixture";
import { workspaceFixture } from "../visual/workspace-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { assistantTool, elementBox, loadZhiya, openZhiya, prepareZhiya, zhiya } from "./zhiya-fixture";

test.setTimeout(90_000);
test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });
test.beforeEach(async () => { await mkdir("output/playwright/workspace-chrome", { recursive: true }); });

async function expectDirectoryBesideTitle(page: Page) {
  const header = page.locator("main header").filter({ has: page.getByRole("heading", { level: 1 }) });
  const toggle = header.getByRole("button", { name: "展开工作区目录", exact: true });
  await expect(toggle).toBeVisible();
  const [button, title] = await Promise.all([elementBox(toggle), elementBox(header.getByRole("heading", { level: 1 }))]);
  expect(button.width).toBe(44);
  expect(button.height).toBe(44);
  expect(Math.abs(button.y + button.height / 2 - (title.y + title.height / 2))).toBeLessThan(1);
  const gap = title.x - (button.x + button.width);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(12);
}

test("画布完全释放导航占位，开合保留视野与聊天草稿，菜单操作可达", async ({ page }) => {
  const state = await prepareZhiya(page);
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
  await loadZhiya(page);
  const workspace = page.getByLabel("无限白板", { exact: true });
  const art = page.getByRole("group", { name: "通勤外套 1", exact: true });
  await art.evaluate(async node => {
    const animations: Animation[] = [];
    for (let current: Element | null = node; current; current = current.parentElement)
      animations.push(...current.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
  const relative = async () => {
    const b = await elementBox(workspace), a = await elementBox(art);
    return { x: a.x + a.width / 2 - b.x - b.width / 2, y: a.y + a.height / 2 - b.y - b.height / 2, width: a.width };
  };
  expect((await elementBox(workspace)).x).toBeLessThan(2);
  expect((await elementBox(workspace)).y).toBeLessThan(2);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  await expect(assistantTool(page)).toBeVisible();
  await expect(zhiya(page)).toHaveCount(0);
  await page.screenshot({ path: "output/playwright/workspace-chrome/canvas-collapsed.png" });
  const baseline = await relative();
  await expect(page.getByRole("button", { name: "展开工作区目录", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  const catalog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
  await expect(catalog.getByRole("button", { name: "导出画布 PNG", exact: true })).toBeVisible();
  await openCanvasFunction(page, "系列工作台");
  await expect(page.getByRole("dialog", { name: "系列工作台", exact: true })).toBeVisible();
  await page.getByRole("dialog", { name: "系列工作台", exact: true }).getByRole("button", { name: "返回画布", exact: true }).click();
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("保留这份中文设计草稿");
  const identity = await input.elementHandle();
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 5));
  await openCanvasFunction(page, "系列工作台");
  await page.getByRole("dialog", { name: "系列工作台", exact: true }).getByRole("button", { name: "返回画布", exact: true }).click();
  const returned = await relative();
  expect(Math.abs(returned.x - baseline.x)).toBeLessThan(3);
  expect(Math.abs(returned.y - baseline.y)).toBeLessThan(3);
  expect(Math.abs(returned.width - baseline.width)).toBeLessThan(1);
  expect(await identity?.evaluate(node => node.isConnected)).toBe(true);
  await expect(input).toHaveValue("保留这份中文设计草稿");
  expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([2, 5]);
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});


test("资料和画布分别记忆，表单草稿、离开保护、图片聚焦和断网提示保留", async ({ page }) => {
  await prepareZhiya(page);
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const rail = page.getByRole("complementary", { name: "工作区目录", exact: true });
  await expect(rail).toBeVisible();
  await page.getByRole("button", { name: /轻薄外套主推款/ }).click();
  const input = page.getByLabel("位置名称", { exact: true });
  await expect(input).toHaveValue("轻薄外套主推款");
  await input.fill("待继续完善的款式位置");
  await page.getByRole("button", { name: "收起工作区目录", exact: true }).click();
  await expect(input).toHaveValue("待继续完善的款式位置");
  await expect(page.locator("[data-archive-navigation]")).toHaveCSS("visibility", "hidden");
  await expectDirectoryBesideTitle(page);
  await page.screenshot({ path: "output/playwright/workspace-chrome/studio-collapsed.png" });
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByRole("status", { name: "网络已断开，已加载的内容仍可查看" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByRole("button", { name: "展开工作区目录", exact: true }).click();
  await rail.getByRole("link", { name: "项目", exact: true }).click();
  const guard = page.getByRole("dialog", { name: "保留未保存的修改" });
  await guard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(input).toHaveValue("待继续完善的款式位置");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await guard.getByRole("button", { name: "丢弃并离开", exact: true }).click();
  await expect(workspaceCanvas(page)).toBeVisible();
  await expect(rail).toBeHidden();
  const art = await elementBox(page.getByRole("group", { name: "通勤外套 1", exact: true }));
  await page.mouse.dblclick(art.x + art.width / 2, art.y + art.height / 2);
  await expect(page.getByRole("button", { name: "关闭图片工作区", exact: true })).toBeVisible();
  await expect(rail).toBeHidden();
  await expect(page.locator("[data-canvas-chrome]")).toBeHidden();
  await page.getByRole("button", { name: "关闭图片工作区", exact: true }).click();
  await expect(workspaceCanvas(page)).toBeVisible();
  await page.reload();
  await expect(rail).toBeHidden();
});

function workspaceCanvas(page: Page) { return page.getByLabel("无限白板", { exact: true }); }

test("缩放桌面窗口时目录与工作区并排，收起后释放宽度", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1106, height: 887 } });
  await page.goto("/");

  const rail = page.getByRole("complementary", { name: "工作区目录", exact: true });
  const close = rail.getByRole("button", { name: "收起工作区目录", exact: true });
  const reopen = page.getByRole("button", { name: "展开工作区目录", exact: true });
  const main = page.getByRole("main");
  const create = main.getByRole("button", { name: /^新建项目创作/ });
  const expectDocked = async () => {
    await expect(rail).toBeVisible();
    await expect(page.getByRole("dialog", { name: "工作区目录", exact: true })).toHaveCount(0);
    const sidebar = await elementBox(rail);
    const workspace = await elementBox(main);
    expect(workspace.x).toBeCloseTo(sidebar.x + sidebar.width, 0);
    await create.click({ trial: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    return sidebar.width;
  };

  const sidebarWidth = await expectDocked();
  const originalWidth = (await elementBox(main)).width;
  await page.screenshot({ path: "output/playwright/workspace-chrome/home-sidebar-expanded-1106.png" });
  await close.click();
  await expect(rail).toBeHidden();
  await expect(reopen).toBeFocused();
  await expectDirectoryBesideTitle(page);
  await expect(reopen.locator("img")).toHaveAttribute("src", /logo-original-transparent/);
  expect((await elementBox(main)).width).toBeCloseTo(originalWidth + sidebarWidth, 0);
  await page.screenshot({ path: "output/playwright/workspace-chrome/home-sidebar-collapsed-1106.png" });
  await page.screenshot({ path: "output/playwright/workspace-chrome/home-title-collapsed.png", clip: { x: 0, y: 0, width: 248, height: 88 } });
  await expect(reopen).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(reopen).toHaveCSS("box-shadow", "none");
  await reopen.hover();
  await expect(reopen).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await reopen.click();
  await expect(close).toBeFocused();
  await close.click();

  await page.setViewportSize({ width: 1920, height: 900 });
  await expectDirectoryBesideTitle(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await reopen.press("Enter");
  await expect(close).toBeFocused();
  await expectDocked();

  await page.setViewportSize({ width: 720, height: 887 });
  await expectDocked();
  await page.setViewportSize({ width: 500, height: 420 });
  expect(await expectDocked()).toBeLessThan(sidebarWidth);
  await page.evaluate(() => window.scrollTo(0, 200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(200);
  await close.click();
  await expect(reopen).toBeFocused();
  await expect(reopen).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(200);
  await reopen.scrollIntoViewIfNeeded();
  await expectDirectoryBesideTitle(page);
  await reopen.press("Enter");
  await close.press("Escape");
  await expect(reopen).toBeFocused();
  await page.reload();
  await expect(reopen).toBeVisible();
  await expect(rail).toBeHidden();
});

test("资料目录偏好跨页面沿用并按账号隔离", async ({ page }) => {
  await prepareZhiya(page);
  let account = "visual-designer";
  await page.route("**/api/assets?**", route => route.fulfill({
    json: { items: [], counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 }, nextCursor: null },
  }));
  await page.route("**/api/me", route => route.fulfill({ json: { user: { id: account, email: "designer@example.com", name: "设计师" } } }));
  await page.route("**/api/projects/second", route => route.fulfill({ json: { id: "second", name: "针织系列探索", archived: false, assetCount: 3, coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW } }));
  await page.goto("/projects");
  const rail = page.getByRole("complementary", { name: "工作区目录", exact: true });
  await expect(rail).toBeVisible();
  await page.getByRole("button", { name: "收起工作区目录", exact: true }).click();
  await expectDirectoryBesideTitle(page);
  for (const path of ["/assets", "/fabrics"]) {
    await page.goto(path);
    await expectDirectoryBesideTitle(page);
    await expect(rail).toBeHidden();
  }
  account = "another-designer";
  await page.reload();
  await expect(rail).toBeVisible();
});

for (const width of [960, 1440]) test(`试衣间与长项目名在 ${width}px 保持主操作可达`, async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width, height: 900 } });
  await seedFittingRoom(page);
  await page.route(`**/api/projects/${PROJECT}`, route => route.fulfill({ json: { id: PROJECT, name: "秋冬通勤服装设计与可持续针织系列的长项目名称", archived: false, assetCount: 3, coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW } }));
  await page.goto(`/fitting-room?projectId=${PROJECT}`);
  await expect(page.getByRole("heading", { name: "试衣间", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "模特", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "从项目中添加单品", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "返回画布", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `output/playwright/workspace-chrome/fitting-room-${width}.png` });
});

test("画布帮助可重播指引并正确介绍助手入口", async ({ page }) => {
  const state = await prepareZhiya(page);
  await loadZhiya(page);
  await openCanvasFunction(page, "画布操作说明");
  await page.getByRole("button", { name: "查看界面指引", exact: true }).click();
  const guide = page.getByRole("dialog", { name: "界面功能指引", exact: true });
  await expect(guide).toBeVisible();
  await expect(page.getByRole("dialog", { name: "工作区目录", exact: true })).toBeHidden();
  for (let i = 0; i < 8; i++) {
    if (await guide.getByRole("heading", { name: "和设计助手一起创作", exact: true }).isVisible()) break;
    await guide.getByRole("button", { name: "下一步", exact: true }).click();
  }
  await expect(guide).toContainText("点击底部工具栏右侧的“设计助手”");
  const highlight = await elementBox(guide.locator("[data-feature-guide-highlight]"));
  const target = await elementBox(assistantTool(page));
  expect(Math.abs(highlight.x + highlight.width / 2 - target.x - target.width / 2)).toBeLessThan(2);
  await guide.getByRole("button", { name: "跳过", exact: true }).click();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test.describe("既有触屏目录", () => {
  test.use({ hasTouch: true });

  test("320 px 的目录抽屉、功能切换、账号菜单与助手返回画布", async ({ page }) => {
    await prepareZhiya(page, { viewport: { width: 320, height: 760 } });
    const data = workspaceFixture();
    await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
    await seedCollectionWorkbench(page, PROJECT, data);
    await page.route("**/api/assets?**", route => route.fulfill({
      json: { items: [], counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 }, nextCursor: null },
    }));
    await page.goto("/projects");
    await page.getByRole("button", { name: "展开工作区目录", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "工作区目录", exact: true });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "资产库", exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/assets/);
    await page.goto(`/${PROJECT}/studio?tab=planning`);
    await expect(page.getByRole("region", { name: "系列工作台" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "output/playwright/workspace-chrome/studio-mobile.png" });
    await page.getByRole("button", { name: "展开工作区目录", exact: true }).click();
    await drawer.getByRole("button", { name: "designer@example.com", exact: true }).click();
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    // A repeated Escape during the inner sheet's exit must not close its parent.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "designer@example.com", exact: true })).toBeHidden();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "designer@example.com", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("button", { name: "展开工作区目录", exact: true })).toBeFocused();
    await loadZhiya(page);
    await assistantTool(page).click();
    const close = page.getByRole("button", { name: "返回画布", exact: true });
    await close.click();
    await expect(workspaceCanvas(page)).toBeVisible();
  });
});
