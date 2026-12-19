import { test, expect } from "@playwright/test";
import { seedVisualApp, settleImages, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { controlFontFailures, contrastFailures } from "./review-accessibility";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { openSurface, studioSurfaces } from "./desktop-agent-surfaces";
import { seedFittingRoom } from "./fitting-room-fixture";

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await seedFittingRoom(page);
  await seedCollectionWorkbench(page, PROJECT, workspaceFixture());
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    route.fulfill({ json: workspaceFixture() }),
  );
});

for (const width of [1440, 1280, 1024, 768, 375, 320]) {
  test(`全页面 ${width} 边界与候选截图`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    const pages = [
      ...studioSurfaces,
      { name: "home", url: "/" },
      { name: "projects", url: "/projects" },
      { name: "fabrics", url: "/fabrics" },
      { name: "login", url: "/login" },
      { name: "confirm", url: "/auth/confirm" },
      { name: "workbench", url: `/${PROJECT}` },
    ];
    for (const surface of pages) {
      await openSurface(page, surface.name, surface.url);
      await settleImages(page);
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth
          ? []
          : Array.from(document.querySelectorAll("main *"))
              .filter(
                (element) =>
                  element.checkVisibility() &&
                  element.getBoundingClientRect().right > innerWidth + 1,
              )
              .map((element) => ({
                tag: element.tagName,
                text: element.textContent?.slice(0, 45),
                width: element.getBoundingClientRect().width,
              })),
      );
      expect.soft(overflow, `${surface.name} ${width} overflow`).toEqual([]);
      expect
        .soft(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          `${surface.name} ${width} document width`,
        )
        .toBe(true);
      expect
        .soft(await controlFontFailures(page), `${surface.name} ${width} font`)
        .toEqual([]);
      expect
        .soft(
          await contrastFailures(page, true),
          `${surface.name} ${width} contrast`,
        )
        .toEqual([]);
      if (width === 1440 || width === 375)
        await page.screenshot({
          path: `output/ui-refinement/${surface.name}-${width}.png`,
          fullPage: true,
        });
    }
  });
}

test("素材目录搜索、取消、确认与焦点恢复", async ({ page }) => {
  await openSurface(page, "styles", `/${PROJECT}/studio?tab=styles`);
  const data = workspaceFixture();
  data.collections = [];
  data.slots = [];
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const form = page.getByRole("region", { name: "建立系列" });
  const trigger = form.getByRole("button", { name: "选择项目设计图" });
  await expect(form.getByAltText("核心款：设计图片 1")).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "选择系列核心款" });
  await dialog.getByRole("button", { name: "选择图片 2", exact: true }).click();
  const search = dialog.getByLabel("搜索设计图片");
  await search.fill("不存在的素材");
  await expect(dialog.getByText("没有匹配的图片，请调整搜索。")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "选择图片 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(form.getByAltText("核心款：设计图片 1")).toBeVisible();
  await trigger.click();
  await dialog.getByRole("button", { name: "选择图片 2", exact: true }).click();
  await dialog.getByRole("button", { name: /确认选择/ }).click();
  await expect(form.getByAltText("核心款：设计图片 2")).toBeVisible();
  expect(writes).toEqual([]);
  await expect(trigger).toBeFocused();
});


test("窗口滚动可到达面料末尾", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await page.goto("/fabrics");
  await expect(
    page.getByRole("img", { name: "棉布、哑光、通勤", exact: true }).first(),
  ).toBeVisible();
  await page.mouse.wheel(0, 3000);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(1000);
  await expect
    .poll(() =>
      page
        .getByRole("img", { name: "棉布、哑光、通勤", exact: true })
        .evaluateAll(
          (images) =>
            images.filter((image) => {
              const box = image.getBoundingClientRect();
              return box.bottom > 0 && box.top < innerHeight;
            }).length,
        ),
    )
    .toBeGreaterThan(0);

});

test("助手回复渲染列表表格与引用并忽略原始 HTML", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(
    "**/api/agent-conversations/visual-chat/messages*",
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "markdown-reply",
              role: "assistant",
              status: "completed",
              kind: "reply",
              createdAt: "2026-10-20T02:00:00Z",
              content:
                "## 配色建议\n\n保留完整肩线。\n\n- 藏蓝\n- 米白\n\n| 部位 | 材质 |\n| --- | --- |\n| 衣身 | 棉布 |\n\n> 先确认面料再生成。\n\n<button>不应出现的按钮</button>",
            },
          ],
          nextCursor: null,
        },
      }),
  );
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("heading", { name: "配色建议" })).toBeVisible();
  const reply = page.locator('[data-message-id="markdown-reply"]');
  await expect(reply.locator("li")).toHaveCount(2);
  await expect(reply.getByRole("table")).toBeVisible();
  await expect(reply.locator("blockquote")).toContainText("先确认面料");
  await expect(
    reply.getByRole("button", { name: "不应出现的按钮" }),
  ).toHaveCount(0);
  await page.screenshot({
    path: "output/ui-refinement/assistant-markdown-1440.png",
  });
});
