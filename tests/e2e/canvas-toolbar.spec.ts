import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { elementBox, prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";

for (const width of [1440, 960]) {
  test(`${width}px 桌面珠光助手入口开合当前对话并保留草稿`, async ({ page }) => {
    const hasHistory = width === 960;
    const state = await prepareZhiya(page, { count: 1, history: hasHistory, realClock: true, viewport: { width, height: 900 } });
    await useCanvasPhotograph(page);
    await loadZhiya(page);

    const toolbar = page.getByRole("complementary", { name: "工具条", exact: true });
    const launcher = toolbar.getByRole("button", { name: "设计助手", exact: true });
    const orb = launcher.locator("[data-render-mode]");
    await expect(launcher).toHaveText("设计助手");
    await expect(orb).toHaveAttribute("aria-hidden", "true");
    await expect(orb).toHaveCSS("width", "40px");
    await expect(orb).toHaveCSS("height", "40px");
    await expect(launcher).toHaveAttribute("aria-expanded", "false");
    await expect(launcher).toBeInViewport({ ratio: 1 });
    const collapsedBackground = await launcher.evaluate(button => getComputedStyle(button).backgroundColor);
    const launcherBox = await elementBox(launcher);
    const toolbarBox = await elementBox(toolbar);
    const gap = launcherBox.x - toolbarBox.x - toolbarBox.width;
    expect(gap).toBeCloseTo(12, 0);
    expect(launcherBox.y + launcherBox.height / 2).toBeCloseTo(toolbarBox.y + toolbarBox.height / 2, 0);
    expect(launcherBox.height).toBe(48);
    expect(launcherBox.width).toBeGreaterThan(launcherBox.height);
    await expect(launcher).toHaveCSS("gap", "8px");
    await expect(page.locator("[data-zhiya]")).toHaveCount(0);

    await mkdir("output/canvas-toolbar", { recursive: true });
    await page.screenshot({ path: `output/canvas-toolbar/desktop-assistant-closed-${width}.png`, animations: "disabled" });
    if (width === 1440) {
      await page.screenshot({
        path: "output/canvas-toolbar/assistant-orb-toolbar.png",
        clip: { x: toolbarBox.x - 16, y: toolbarBox.y - 12, width: launcherBox.x + launcherBox.width - toolbarBox.x + 32, height: toolbarBox.height + 24 },
      });
      await launcher.click();
    } else {
      await launcher.focus();
      expect(await launcher.evaluate(button => button.closest("[data-warm-tooltip-trigger], [title]") === null)).toBe(true);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await launcher.press("Enter");
    }
    const assistant = page.locator("#workflow-design-assistant");
    const input = assistant.getByRole("textbox", { name: "描述设计需求", exact: true });
    const existingReply = assistant.getByText(/^第 20 条设计讨论/);
    if (hasHistory) await expect(existingReply).toBeVisible();
    else await expect(assistant.getByRole("heading", { name: "从已有方案继续设计" })).toBeVisible();
    await expect(assistant.locator('img[src$="/sprout.webp"]')).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(launcher).toHaveAttribute("aria-expanded", "true");
    expect(await elementBox(launcher)).toEqual(launcherBox);
    await page.mouse.move(0, 0);
    await expect(launcher).not.toHaveCSS("background-color", collapsedBackground);
    const selectedBackground = await launcher.evaluate(button => getComputedStyle(button).backgroundColor);
    await page.screenshot({ path: `output/canvas-toolbar/desktop-assistant-open-${width}.png`, animations: "disabled" });
    await launcher.hover();
    await expect(launcher).toHaveCSS("background-color", selectedBackground);

    await input.fill("保留这份尚未发送的设计草稿");
    await launcher.click();
    await expect(input).toBeHidden();
    await expect(launcher).toBeFocused();
    await expect(launcher).toHaveAttribute("aria-expanded", "false");
    await page.mouse.move(0, 0);
    await expect(launcher).toHaveCSS("background-color", collapsedBackground);
    await launcher.press("Space");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("保留这份尚未发送的设计草稿");
    if (hasHistory) await expect(existingReply).toBeVisible();
    expect(state.mutations).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

async function prepare(page: Page, width = 1440) {
  const state = await prepareZhiya(page, { count: 2, realClock: true, viewport: { width, height: width < 700 ? 844 : 900 } });
  await useCanvasPhotograph(page); await loadZhiya(page);
  const box = await page.getByRole("group", { name: "通勤外套 1", exact: true }).boundingBox();
  if (!box) throw new Error("图片不可见");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("region", { name: "图片创作框" })).toBeVisible();
  return state;
}

for (const width of [1440, 1280, 390, 320]) test(`${width}px 图下创作框与纯图标常驻入口`, async ({ page }) => {
  const state = await prepare(page, width);
  const composer = page.getByRole("region", { name: "图片创作框" });
  await expect(page.getByRole("toolbar", { name: "常用图片工具" })).toHaveCount(0);
  await composer.getByRole("textbox", { name: "本次创作要求" }).fill("保留图1的版型，改为墨绿色羊毛面料");
  for (const button of [page.getByRole("button", { name: "全部功能模块", exact: true }), page.getByRole("switch", { name: "显示连接关系" })]) {
    await expect(button).toHaveText(""); await expect(button.locator("svg")).toHaveCount(1);
  }
  await expect(composer.getByRole("button", { name: "生成", exact: true })).toHaveText("");
  await mkdir("output/canvas-toolbar", { recursive: true });
  await page.screenshot({ path: `output/canvas-toolbar/selected-${width}.png`, animations: "disabled" });
  await page.getByRole("complementary", { name: "工具条", exact: true }).screenshot({ path: `output/canvas-toolbar/bottom-${width}.png`, animations: "disabled" });
  await composer.getByRole("button", { name: "生成参数" }).click();
  await expect(composer.getByLabel("画面比例")).toBeVisible();
  await expect(composer.getByLabel("画面比例")).toBeInViewport();
  await expect(composer.getByLabel("数量")).toBeInViewport();
  await page.screenshot({ path: `output/canvas-toolbar/settings-${width}.png`, animations: "disabled" });
  await composer.getByRole("radio", { name: "16:9" }).click();
  await composer.getByRole("radio", { name: "16:9" }).press("ArrowRight");
  await expect(composer.getByRole("radio", { name: "9:16" })).toBeChecked();
  await composer.getByRole("radio", { name: "9:16" }).press("Escape");
  await expect(composer.getByRole("button", { name: "生成参数" })).toBeFocused();
  await composer.getByRole("button", { name: "展开创作框" }).click();
  await expect(composer).toHaveAttribute("data-expanded", "true");
  await expect(composer.getByRole("textbox")).toHaveValue("保留图1的版型，改为墨绿色羊毛面料");
  await composer.getByRole("button", { name: "收起创作框" }).click();
  await expect(composer).toHaveAttribute("data-expanded", "false");
  if (process.env.CANVAS_CLIP_AUDIT_SCRIPT) {
    const source = await readFile(process.env.CANVAS_CLIP_AUDIT_SCRIPT, "utf8");
    const audit = await page.evaluate(`(${source})({ root: '[aria-label="无限白板"]', max: 200, hover: true })`) as { issues: { el: string; level: string }[] };
    await writeFile(`output/canvas-toolbar/clip-${width}.json`, JSON.stringify(audit, null, 2));
    expect(audit.issues.filter(item => item.level === "cut" && /composer|imageToolbar/.test(item.el))).toEqual([]);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(state.errors).toEqual([]);
});

test("图标提示支持悬停快速切换、键盘立即显示与Escape关闭", async ({ page }) => {
  await prepare(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("全部功能模块");
  await page.getByRole("button", { name: "打开面料库", exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("面料素材库", { timeout: 300 });
  await page.screenshot({ path: "output/canvas-toolbar/warm-tooltip.png", animations: "disabled" });
  await page.keyboard.press("Escape"); await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.mouse.move(900, 700);
  const functions = page.getByRole("button", { name: "全部功能模块", exact: true });
  await functions.focus();
  await expect(page.getByRole("tooltip")).toHaveText("全部功能模块");
  await expect(functions).toHaveAttribute("aria-describedby", /.+/);
  await page.keyboard.press("Escape"); await expect(page.getByRole("tooltip")).toHaveCount(0);
  await functions.press("Enter");
  await expect(page.getByRole("dialog", { name: "全部功能模块", exact: true })).toBeVisible();
});

test("减弱动态和边缘提示保持可见，空画布入口也使用图标", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepareZhiya(page, { count: 0, realClock: true, viewport: { width: 390, height: 844 } });
  await loadZhiya(page);
  const welcome = page.getByRole("region", { name: "开始创作" });
  await expect(welcome.getByRole("button", { name: "上传参考图", exact: true })).toHaveText("");
  await page.getByRole("button", { name: "全部功能模块", exact: true }).focus();
  const tooltip = page.getByRole("tooltip"); await expect(tooltip).toHaveText("全部功能模块");
  const box = await tooltip.boundingBox();
  expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844).toBe(true);
  await page.screenshot({ path: "output/canvas-toolbar/empty-mobile-reduced.png", animations: "disabled" });
  await page.keyboard.press("Escape"); await expect(tooltip).toHaveCount(0);
});
