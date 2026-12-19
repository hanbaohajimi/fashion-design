import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { seedVisualApp } from "../visual/fixtures";

const endpoint = "**/api/trends/reports/current";
const report = {
  year: 2026,
  version: 1,
  sha256: "a".repeat(64),
  content: JSON.parse(readFileSync("apps/api/assets/trends/2026.json", "utf8")),
};

async function seedReport(page: Page) {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(endpoint, (route) => route.fulfill({ json: report }));
}

async function reader(page: Page) {
  const host = page.locator("main iframe");
  await expect(host).toHaveCount(1);
  await expect(host).toHaveAttribute("title", "2026 时尚趋势年度报告");
  const frame = host.contentFrame();
  await expect(frame.locator("html")).toHaveAttribute(
    "data-report-ready",
    "true",
  );
  return frame;
}

test("首页的发现直达一份连续长页，滚动和原生锚点均留在报告中", async ({
  page,
}) => {
  await seedReport(page);
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "工作区导航" });
  const discover = nav.getByRole("link", { name: "发现", exact: true });
  await expect(nav.getByRole("button", { name: "发现" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "趋势洞察" })).toHaveCount(0);
  await discover.click();
  await expect(page).toHaveURL("/trends");
  await expect(discover).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("navigation", { name: "趋势报告章节" }),
  ).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  const frame = await reader(page);
  await expect(frame.locator(".hero .year")).toHaveText("2026");
  await expect(frame.locator(".hero .lede")).toContainText(
    "从鲜明色彩到干净质感",
  );
  await expect(frame.locator("#band [data-go]")).toHaveCount(4);
  expect(
    await frame
      .locator("body > section[id]")
      .evaluateAll((sections) => sections.map((section) => section.id)),
  ).toEqual([
    "compass",
    "seasons",
    "chase",
    "quotes",
    "sides",
    "rank",
    "method",
  ]);

  await frame.locator(".hero .year").hover();
  await page.mouse.wheel(0, 780);
  await expect(frame.locator("#compass h2")).toBeInViewport();
  await expect(frame.locator(".hero .year")).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await frame.locator('#nav a[href="#method"]').click();
  await expect(frame.locator("#method .src-list a").last()).toBeInViewport();
  await expect(frame.locator("#chase .chase-node")).toHaveCount(12);
  await expect(frame.locator("#sides .plat")).toHaveCount(4);
  await expect(frame.locator("#rank .rank-col")).toHaveCount(3);
  await expect(frame.locator("#method .src-list a")).toHaveCount(9);
  await expect(page).toHaveURL("/trends");
});

test("保留罗盘、四季切换、原文色卡和秀场灯箱交互", async ({ page }) => {
  await seedReport(page);
  await page.goto("/trends");
  const frame = await reader(page);
  const links = frame.locator("#nav");
  await links.getByRole("link", { name: "总览词云" }).click();
  await expect(frame.locator("canvas#cloud")).toBeInViewport();
  await frame.getByRole("button", { name: "搜索热词" }).click();
  await expect(frame.locator("#modes .on")).toHaveText("搜索热词");
  await frame.getByRole("button", { name: "趋势结构词" }).click();
  await frame.getByRole("button", { name: "色彩", exact: true }).click();
  await expect(frame.locator("#filters .on")).toHaveText("色彩");

  await frame.getByRole("button", { name: "搜索热词" }).click();
  await expect(frame.locator("#filters button:enabled")).toHaveCount(0);
  await expect(frame.locator("#filters .on")).toHaveCount(0);
  await expect(frame.locator("#filterTitle")).toContainText("趋势结构词");
  await frame.getByRole("button", { name: "趋势结构词" }).click();
  await expect(frame.locator("#filters button:enabled")).toHaveCount(7);
  await expect(frame.locator("#filters .on")).toHaveText("色彩");
  await expect(frame.locator('#filters [aria-pressed="true"]')).toHaveText(
    "色彩",
  );
  await frame.getByRole("button", { name: "面料", exact: true }).click();
  await expect(frame.locator("#filters .on")).toHaveText("面料");

  await links.getByRole("link", { name: "四季", exact: true }).click();
  await expect(frame.locator("#seasons h2.sec-title")).toBeInViewport();
  await frame.getByRole("button", { name: "下一季" }).click();
  await expect(frame.locator("#seasonText h3")).toHaveText("夏季服装趋势");
  await frame
    .locator("#season-1")
    .getByRole("button", { name: "变革青" })
    .click();
  const drawer = frame.locator("#drawer");
  await expect(drawer).toHaveAttribute("aria-hidden", "false");
  await expect(drawer.locator("code")).toHaveText("#1F5E5A");
  await expect(drawer.getByRole("link", { name: /打开原文/ })).toHaveAttribute(
    "href",
    /^https:\/\/www\.wgsnchina\.cn\//,
  );
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");

  await links.getByRole("link", { name: "秀场热点" }).click();
  await frame.locator("#wall img").first().click();
  await expect(frame.locator("#lightbox")).toHaveAttribute(
    "aria-hidden",
    "false",
  );
  await expect(frame.locator("#lbCap")).toHaveText("白色蓬蓬裙");
  await expect
    .poll(() =>
      frame
        .locator("#lbImg")
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(frame.locator("#lightbox")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await expect(page).toHaveURL("/trends");
});

test("窄桌面开合目录时保留同一份报告和阅读位置，外层不产生第二个滚动区", async ({
  page,
}) => {
  await seedReport(page);
  await page.setViewportSize({ width: 960, height: 750 });
  await page.goto("/trends");
  const frame = await reader(page);
  const root = frame.locator("html");
  const readingPosition = () => root.evaluate((el) => el.scrollTop);
  await frame.locator(".hero .year").hover();
  await page.mouse.wheel(0, 800);
  await expect.poll(readingPosition).toBeGreaterThan(400);
  for (const name of ["收起工作区目录", "展开工作区目录"]) {
    await page.getByRole("button", { name }).click();
    await expect(page.getByRole("button", { name })).toBeHidden();
    await expect.poll(readingPosition).toBeGreaterThan(400);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollHeight <= innerHeight &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test("读取报告失败时可重新加载已发布内容", async ({ page }) => {
  await seedReport(page);
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 503, json: { message: "报告服务暂不可用" } }),
  );
  await page.goto("/trends");
  await expect(page.getByText("报告服务暂不可用")).toBeVisible();
  await expect(page.locator("main iframe")).toHaveCount(0);
  await page.route(endpoint, (route) =>
    route.fulfill({
      json: {
        ...report,
        version: 2,
        sha256: "b".repeat(64),
        content: { ...report.content, edition: "v0.2" },
      },
    }),
  );
  await page.getByRole("button", { name: "重新加载" }).click();
  const frame = await reader(page);
  await expect(frame.locator("footer")).toContainText("v0.2");
});

test("未登录访问发现时保留登录返回地址且不请求报告", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/**", (route) => {
    const url = route.request().url();
    if (url.includes("/api/trends/")) requests.push(url);
    return route.fulfill({ status: 401, json: {} });
  });
  await page.goto("/trends");
  await expect(page).toHaveURL("/login?returnTo=%2Ftrends");
  expect(requests).toEqual([]);
});
