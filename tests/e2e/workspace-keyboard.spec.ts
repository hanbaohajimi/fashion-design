import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { seedVisualApp } from "../visual/fixtures";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test("键盘重试年度报告时失败可再次操作，成功后可直接阅读", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  let failure = "报告服务暂不可用";
  await page.route("**/api/trends/reports/current", async (route) => {
    if (failure) {
      await route.fulfill({ status: 503, json: { message: failure } });
      return;
    }
    await route.fulfill({ json: {
      year: 2026, version: 1, sha256: "a".repeat(64),
      content: JSON.parse(readFileSync("apps/api/assets/trends/2026.json", "utf8")),
    } });
  });
  await page.goto("/trends");
  const retry = page.getByRole("button", { name: "重新加载" });
  await expect(page.getByText(failure)).toBeVisible();
  failure = "请稍后重新读取";
  await retry.press("Enter");
  await expect(page.getByText(failure)).toBeVisible();
  await expect(retry).toBeFocused();
  failure = "";
  await page.keyboard.press("Enter");
  await expect(page.locator("main iframe")).toBeFocused();
});

test("从跳过目录到资产搜索，弹层中的按键不会把焦点送回页面", async ({ page }) => {
  await seedVisualApp(page);
  await page.route("**/api/assets?**", route => route.fulfill({ json: {
    items: [], counts: { all: 0, image: 0, video: 0, audio: 0, document: 0 }, nextCursor: null,
  } }));
  await page.goto("/assets");
  const search = page.getByRole("searchbox", { name: "搜索资产" });
  await expect(search).toBeVisible();
  await expect(page).toHaveTitle("资产库 · Atelier");
  await page.getByRole("link", { name: "跳到主要内容" }).press("Enter");
  await expect(page.getByRole("heading", { name: "资产库", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  await search.fill("条纹");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();
  const nav = page.getByRole("navigation", { name: "工作区导航" });
  await nav.getByRole("link", { name: "资产库" }).press("ArrowUp");
  await expect(nav.getByRole("link", { name: "项目" })).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  const account = page.getByRole("button", { name: "designer@example.com" });
  await account.press("Enter");
  const logout = page.getByRole("button", { name: "退出登录" });
  await expect(logout).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(logout).toBeVisible();
  await expect(search).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
});

test("退出失败时原菜单可见，键盘可以继续重试", async ({ page }) => {
  await seedVisualApp(page);
  let attempts = 0;
  await page.route("**/api/auth/logout", route => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { message: "服务暂时不可用" } })
      : route.fulfill({ status: 204 });
  });
  await page.goto("/projects");
  await page.getByRole("button", { name: "designer@example.com" }).press("Enter");
  const logout = page.getByRole("button", { name: "退出登录", exact: true });
  await logout.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "退出失败" })).toBeVisible();
  await expect(logout).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login$/);
  expect(attempts).toBe(2);
});

test("无归档匹配时可跨范围继续检索并保留列表视图", async ({ page }) => {
  await seedVisualApp(page);
  await page.route("**/api/projects?**", route => {
    const query = new URL(route.request().url()).searchParams;
    const items = query.get("archived") === "active" && query.get("search") === "亚麻"
      ? [{ id: "linen", name: "亚麻外套", archived: false, assetCount: 0, coverAssetId: null,
          coverUrl: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" }]
      : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, hasMore: false, nextCursor: null } });
  });
  await page.goto("/projects?view=list&status=archived&q=亚麻");
  await page.getByRole("button", { name: "在进行中项目里查找" }).press("Enter");
  await expect(page.getByRole("link", { name: "打开项目 亚麻外套" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "搜索项目" })).toHaveValue("亚麻");
  await expect(page.getByRole("button", { name: "列表视图" })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByRole("link", { name: "打开项目 亚麻外套" })).toBeVisible();
});

test("400 × 440 助手浮窗内用键盘引用素材后输入长草稿，发送仍可点击", async ({ page }) => {
  const state = await prepareZhiya(page);
  await page.addInitScript(() => {
    localStorage.setItem("fashion:workspace-split:visual-designer:atelier-visual", JSON.stringify({
      width: 400, open: true, presentation: "floating",
      floatingBounds: { x: 1000, y: 100, width: 400, height: 440 },
    }));
  });
  await loadZhiya(page);
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求" });
  await input.fill("@");
  await expect(page.getByRole("listbox", { name: "引用画布节点" })).toBeVisible();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.locator("[data-reference-preview]").first()).toBeVisible();
  await page.keyboard.insertText("保留肩部的自然垂坠感，缩短衣长。\n".repeat(15));
  const panel = page.locator('dialog[data-floating="true"][open]');
  await expect(panel).toHaveCSS("height", "440px");
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await expect(send).toBeEnabled();
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.click({ trial: true });
  expect(state.mutations).toEqual([]);
});
