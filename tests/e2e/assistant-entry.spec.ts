import { expect, test } from "@playwright/test";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test("窄窗口使用普通助手入口且不请求角色和任务汇总", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 620, height: 840 } });
  const retiredRequests: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/assistant/zhiya/") || pathname.endsWith("/tasks/activity")) {
      retiredRequests.push(pathname);
    }
  });

  await loadZhiya(page);
  await expect(page.locator("[data-zhiya]")).toHaveCount(0);
  const launcher = page.getByRole("button", { name: "展开设计助手", exact: true });
  await expect(launcher).toBeVisible();
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("帮我调整袖口");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(launcher).toBeVisible();
  await openZhiya(page);
  await expect(input).toHaveValue("帮我调整袖口");
  expect(retiredRequests).toEqual([]);
});
