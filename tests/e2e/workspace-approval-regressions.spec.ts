import { expect, test } from "@playwright/test";
import { seedVisualApp } from "../visual/fixtures";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

const composer = (page: import("@playwright/test").Page) => page.getByRole("textbox", { name: "描述设计需求", exact: true });

for (const target of ["/\\outside-review.test/path", "/\t/outside-review.test/path", "/fabrics?from=board&boardId=visual-project"]) {
  test(`设密后使用密码登录并返回站内地址 ${JSON.stringify(target)}`, async ({ page, baseURL }) => {
    await seedVisualApp(page, { realClock: true });
    await page.addInitScript(value => sessionStorage.setItem("fashion:auth-return-to", value), target);
    const outside: string[] = [];
    await page.route(/https?:\/\/outside-review\.test\//u, route => { outside.push(route.request().url()); return route.abort(); });
    const actions: string[] = [];
    await page.route("**/api/auth/login", route => {
      actions.push(route.request().postDataJSON().action);
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(`/auth/confirm#token_hash=${"a".repeat(64)}&type=recovery`);
    await expect(page.getByRole("heading", { name: "设置新密码" })).toBeVisible();
    expect(actions).toEqual([]);
    await expect(page).toHaveURL(new URL("/auth/confirm", baseURL).href);
    await page.getByLabel("新密码", { exact: true }).fill("Test-password");
    await page.getByLabel("确认新密码", { exact: true }).fill("different-password");
    await page.getByRole("button", { name: "保存密码" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "两次输入的密码不一致" })).toBeVisible();
    expect(actions).toEqual([]);
    await page.getByLabel("确认新密码", { exact: true }).fill("Test-password");
    await page.getByRole("button", { name: "保存密码" }).click();
    await page.getByRole("link", { name: "去登录" }).click();
    await page.getByLabel("邮箱地址").fill("designer@example.com");
    await page.getByLabel("密码", { exact: true }).fill("Test-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const expected = target.startsWith("/fabrics") ? target : "/";
    await expect(page).toHaveURL(new URL(expected, baseURL).href);
    expect(actions).toEqual(["set-password", "password"]);
    expect(outside).toEqual([]);
  });
}

test("桌面端添加素材与更多助手操作保持可达", async ({ page }) => {
  const identityErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error" && message.text().includes("same key")) identityErrors.push(message.text()); });
  const state = await prepareZhiya(page, { count: 0, realClock: true, viewport: { width: 1440, height: 900 } });
  await page.route("**/assistant-delegations", route => route.fulfill({ json: [] }));
  await loadZhiya(page); await openZhiya(page);
  await composer(page).fill("保持服装设计要求");
  await page.getByRole("button", { name: "添加素材", exact: true }).click();
  await expect(page.getByRole("button", { name: "添加引用", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const settings = page.getByRole("button", { name: "助手设置", exact: true });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.click();
  await page.getByRole("button", { name: "设计要求", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "设计要求与偏好", exact: true })).toBeVisible();
  expect(state.mutations).toEqual([]);
  expect(identityErrors).toEqual([]);
});
