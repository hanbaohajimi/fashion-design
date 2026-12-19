import { expect, test } from "@playwright/test";

for (const route of ["share", "review"]) {
  test(`${route} 的旧链接返回 404 并提供返回首页`, async ({ page }) => {
    await page.route("**/api/me", request => request.fulfill({ status: 401, json: { message: "未登录" } }));
    await page.route("**/api/auth/login", request => request.fulfill({ status: 401, json: { message: "未登录" } }));
    const response = await page.goto(`/${route}/old-link`);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "找不到这个页面" })).toBeVisible();
    await expect(page.getByRole("link", { name: "返回主页" })).toHaveAttribute("href", "/");
  });
}
