import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { hideDevelopmentChrome } from "./workflow-navigation";

const screens = "output/public-lookbook";

async function openLanding(page: Page, width = 1440, height = 810, reduced = true) {
  await hideDevelopmentChrome(page);
  await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: { message: "未登录" } }));
  await page.route("**/api/auth/login", (route) => route.fulfill({ status: 401, json: { message: "未登录" } }));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: reduced ? "reduce" : "no-preference" });
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await expect(page.locator("[data-lookbook] [data-ready='true']")).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

test("九套原图在同一屏展示，读完设计手记可以直接进入工作室", async ({ page }) => {
  await openLanding(page);
  const deck = page.locator("[data-lookbook]");
  await expect(page).toHaveTitle("Atelier · 从灵感到交付的服装设计工作室");
  await expect(deck.getByRole("link", { name: "Atelier 首页", exact: true })).toBeVisible();
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Atelier");
  await expect(deck.locator("[data-figure] img")).toHaveCount(9);
  await expect(deck.getByRole("link", { name: /开始创作/ })).toHaveAttribute("href", "/login");
  await expect(deck.getByRole("heading", { name: "Somewhere Else" })).toBeVisible();
  await expect.poll(() => deck.locator("[data-figure] img").evaluateAll((nodes) =>
    nodes.every((node) => (node as HTMLImageElement).naturalWidth > 0))).toBe(true);
  const frame = await deck.boundingBox();
  expect(frame?.height).toBe(810);
  await mkdir(screens, { recursive: true });
  await page.screenshot({ path: screens + "/ring.png", animations: "disabled" });
  await deck.getByRole("link", { name: /设计手记/ }).click();
  const story = page.locator("#process");
  await expect(story.getByRole("heading", { name: "一件蓝白条纹衬衫的设计拆解" })).toBeInViewport();
  await expect(story.locator("figure")).toHaveCount(3);
  await story.screenshot({ path: screens + "/design-story.png", animations: "disabled" });
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByRole("link")).toHaveCount(1);
  await footer.getByRole("link", { name: "进入设计工作室" }).click();
  await expect(page).toHaveURL(/\/login$/u);
});

test("方向键、造型目录、九宫格、款式单与编号使用同一套造型", async ({ page }) => {
  await openLanding(page);
  const deck = page.locator("[data-lookbook]");
  const first = deck.getByRole("button", { name: "造型 01 Somewhere Else", exact: true });
  const second = deck.getByRole("button", { name: "造型 02 Dial-Up", exact: true });
  await first.focus();
  await first.press("ArrowRight");
  await expect(second).toBeFocused();
  await second.press("Enter");
  const receipt = deck.getByRole("complementary", { name: "款式单" });
  await expect(receipt.getByText("Atelier", { exact: true })).toBeVisible();
  await expect(receipt.getByRole("heading", { name: /Dial-Up/i })).toBeVisible();
  await deck.getByRole("button", { name: "02 打褶短裤", exact: true }).click();
  await expect(receipt.getByRole("button", { name: /打褶短裤/ })).toHaveAttribute("aria-pressed", "true");
  await expect(receipt.getByText(/前褶给裤腿留出松量/)).toBeVisible();
  await page.screenshot({ path: screens + "/dial-up.png", animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(second).toBeFocused();
  await deck.getByRole("button", { name: "LOOKS", exact: true }).click();
  const index = page.getByRole("dialog", { name: "造型目录" });
  await expect(index.getByRole("button", { name: /Dial-Up/i })).toBeFocused();
  await index.getByRole("button", { name: /Paper Maps/i }).click();
  await expect(deck.getByRole("heading", { name: "Paper Maps" })).toBeVisible();
  await deck.getByRole("button", { name: "九宫格" }).click();
  await expect(deck).toHaveAttribute("data-view", "grid");
  await page.screenshot({ path: screens + "/grid.png", animations: "disabled" });
  await deck.getByRole("button", { name: "造型 04 Low Battery", exact: true }).click();
  await expect(receipt.getByRole("heading", { name: /Low Battery/i })).toBeVisible();
  await deck.getByRole("button", { name: "关闭款式单" }).click();
  await expect(deck).toHaveAttribute("data-view", "grid");
  await expect(deck.getByRole("button", { name: "造型 04 Low Battery", exact: true })).toBeFocused();
});

test("款式单内首尾换款，选中单品和关闭后的焦点跟随当前造型", async ({ page }) => {
  await openLanding(page, 1024, 700);
  const deck = page.locator("[data-lookbook]");
  const receipt = deck.getByRole("complementary", { name: "款式单" });
  await deck.getByRole("button", { name: "九宫格" }).click();
  await deck.getByRole("button", { name: "造型 01 Somewhere Else" }).click();
  await receipt.getByRole("button", { name: "上一套造型" }).click();
  await expect(receipt.getByRole("heading", { name: "Paper Maps" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(receipt.getByRole("heading", { name: "Somewhere Else" })).toBeVisible();
  await deck.getByRole("button", { name: "02 蓝白条纹衬衫", exact: true }).click();
  await page.keyboard.press("ArrowRight");
  await expect(receipt.getByRole("heading", { name: "Dial-Up" })).toBeVisible();
  await expect(receipt.getByRole("listitem").first().getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(deck).toHaveAttribute("data-view", "grid");
  await expect(deck.getByRole("button", { name: "造型 02 Dial-Up" })).toBeFocused();
});

test("拖动和横向滚轮换款，纵向滚轮阅读手记，浏览不提交创作任务", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/(projects|generations|agent-conversations)\b/.test(request.url())) writes.push(request.url());
  });
  await openLanding(page);
  const deck = page.locator("[data-lookbook]");
  await page.mouse.move(820, 450);
  await page.mouse.down();
  await page.mouse.move(385, 450, { steps: 20 });
  await page.waitForTimeout(140);
  await page.mouse.up();
  await expect(deck.getByRole("heading", { name: "Dial-Up" })).toBeVisible();
  await expect(deck).toHaveAttribute("data-view", "ring");
  await page.mouse.wheel(85, 0);
  await expect(deck.getByRole("heading", { name: "Long Walks" })).toBeVisible();
  await page.mouse.wheel(0, 820);
  await expect(page.locator("#process h2")).toBeInViewport();
  await expect(deck.getByRole("heading", { name: "Long Walks" })).toHaveCount(1);
  expect(writes).toEqual([]);
});

test("切换中途可返回并能开启减少动态", async ({ page }) => {
  await openLanding(page, 1366, 768, false);
  const deck = page.locator("[data-lookbook]");
  await deck.getByRole("button", { name: "暂停自动换款" }).click();
  await deck.getByRole("button", { name: "九宫格" }).click();
  await expect.poll(() => deck.locator("[data-figure]").evaluateAll((nodes) =>
    nodes.filter((node) => node.getAnimations().length > 0).length)).toBeGreaterThan(1);
  await deck.getByRole("button", { name: "环形" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => deck.locator("[data-figure]").evaluateAll((nodes) =>
    nodes.flatMap((node) => node.getAnimations()).length)).toBe(0);
  await expect(deck.getByRole("button", { name: "播放自动换款" })).toHaveCount(0);
  await expect(deck.getByRole("heading", { name: "Somewhere Else" })).toBeVisible();
});

test("缩小桌面窗口与图片读取失败时，目录、说明和登录仍可用", async ({ page }) => {
  await page.route("**/lookbook/look-*.webp", (route) => route.abort());
  await openLanding(page, 600, 680);
  const deck = page.locator("[data-lookbook]");
  await deck.getByRole("button", { name: "LOOKS", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(deck.getByRole("button", { name: "LOOKS", exact: true })).toBeFocused();
  await expect(deck.getByRole("link", { name: /开始创作/ })).toBeInViewport();
  await deck.getByRole("button", { name: "查看蓝白条纹衬衫", exact: true }).click();
  await expect(deck.getByRole("complementary", { name: "款式单" }).getByRole("button", { name: /蓝白条纹衬衫/ })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
