import { test, expect, seedVisualApp, settleImages } from "./fixtures";
import {
  contrastFailures,
  controlFontFailures,
} from "../e2e/review-accessibility";

test.beforeEach(async ({ page }) => seedVisualApp(page));

for (const width of [1440, 1024, 390, 320]) {
  test(`Atelier 登录 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
    await page.goto("/login");
    await expect(page).toHaveTitle("登录与注册 · Atelier");
    await expect(
      page.getByRole("complementary", { name: "Atelier" }),
    ).toBeVisible();
    await settleImages(page);
    const logo = page.locator('main img[src*="/branding/"]');
    expect(
      await logo.evaluate((element: HTMLImageElement) => ({
        loaded: element.complete && element.naturalWidth > 0,
        square: Math.abs(element.width - element.height) < 1,
      })),
    ).toEqual({ loaded: true, square: true });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(await controlFontFailures(page)).toEqual([]);
    expect(await contrastFailures(page)).toEqual([]);
    const button = page.getByRole("button", { name: "登录", exact: true });
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(page).toHaveScreenshot(`forest-login-${width}.png`, {
      fullPage: true,
    });
  });
}

test("Atelier 注册表单的长邮箱、发送状态、失败重试与键盘操作", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const email = `${"design".repeat(9)}@${"studio".repeat(8)}.example.com`;
  const recipients: string[] = [];
  let respond: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    respond = resolve;
  });
  await page.route("**/api/auth/login", async (route) => {
    recipients.push(route.request().postDataJSON().email as string);
    if (recipients.length === 1) {
      await gate;
      return route.abort("failed");
    }
    if (recipients.length === 3) {
      return route.fulfill({
        status: 503,
        json: { message: "邮件服务暂时不可用，请稍后重试。" },
      });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  const input = page.getByRole("textbox", { name: "邮箱地址" });
  await input.fill(email);
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "正在发送…" })).toBeDisabled();
  await expect(input).toBeDisabled();
  respond();
  const error = page.locator("main").getByRole("alert");
  await expect(error).toContainText("无法连接认证服务");
  await expect(input).toBeEnabled();
  await settleImages(page);
  await expect(page).toHaveScreenshot("forest-login-network-error-320.png", {
    fullPage: true,
  });
  await page.getByRole("button", { name: "发送注册邮件" }).click();
  await expect(page.getByRole("status")).toContainText(email);
  await expect(error).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(await contrastFailures(page)).toEqual([]);
  await expect(page).toHaveScreenshot("forest-login-sent-320.png", {
    fullPage: true,
  });
  await page.getByRole("button", { name: "重新发送" }).click();
  await expect(error).toContainText("邮件服务暂时不可用");
  await page.getByRole("button", { name: "重新发送" }).click();
  await expect(error).toHaveCount(0);
  await page.getByRole("button", { name: "换个邮箱" }).click();
  await expect(input).toBeFocused();
  await input.fill("another@example.com");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "发送注册邮件" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("another@example.com");
  expect(recipients).toEqual([
    email,
    email,
    email,
    email,
    "another@example.com",
  ]);
});

test("Atelier 登录图形加载失败时仍显示英文名并可申请注册", async ({ page }) => {
  await page.route("**/branding/**", (route) => route.abort());
  await page.goto("/login");
  await expect(page.getByRole("complementary", { name: "Atelier" }).getByText("Atelier", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  await page
    .getByRole("textbox", { name: "邮箱地址" })
    .fill("designer@example.com");
  await page.getByRole("button", { name: "发送注册邮件" }).click();
  await expect(page.getByRole("status")).toContainText("designer@example.com");
});

test("Atelier 品牌在图标、导航、确认页中一致", async ({ page }) => {
  await page.route("**/api/assets?**", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            items: [],
            counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 },
            nextCursor: null,
          },
        })
      : route.fallback(),
  );
  await page.goto("/");
  await expect(page).toHaveTitle("Atelier · 从灵感到交付的服装设计工作室");
  await expect(page.locator('meta[name="application-name"]')).toHaveAttribute(
    "content",
    "Atelier",
  );
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Atelier");
  await page.goto("/projects");
  const home = page.getByRole("link", { name: "Atelier 首页", exact: true });
  await expect(home).toHaveAttribute("href", "/");
  await expect(home).toHaveText("Atelier");
  await expect(home.locator("img")).toHaveAttribute("src", "/branding/logo-original-transparent-256.webp");
  await expect(home.locator("img")).toHaveAttribute("alt", "");
  await settleImages(page);
  expect(
    await home
      .locator("img")
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBe(256);
  for (const selector of ['link[rel="icon"]', 'link[rel="apple-touch-icon"]']) {
    const links = await page
      .locator(selector)
      .evaluateAll((elements) =>
        elements.map((element) => (element as HTMLLinkElement).href),
      );
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      const response = await page.evaluate(async (href) => {
        const result = await fetch(href);
        return { ok: result.ok, contentType: result.headers.get("content-type") };
      }, url);
      expect(response.ok).toBe(true);
      expect(response.contentType).toMatch(/image\//);
    }
  }
  await page.getByRole("link", { name: "资产库", exact: true }).click();
  await expect(page).toHaveURL("/assets");
  await expect(
    page
      .getByRole("navigation", { name: "工作区导航" })
      .getByRole("link", { name: "资产库" }),
  ).toHaveAttribute("aria-current", "page");
  await home.click();
  await expect(page).toHaveURL(/\/$/u);
  await page.goto("/auth/confirm");
  await expect(
    page.getByRole("main").getByText("Atelier", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "返回登录" }),
  ).toHaveAttribute("href", "/login");
});
