import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { PROJECT } from "../visual/fixtures";

const defaultCatalog = {
  图片: [
    "图片创作", "局部修改", "擦除", "移除背景",
    "裁剪图片", "扩展画面", "旋转与翻转", "色彩与明暗",
  ],
  工作台: ["系列工作台", "服装秀"],
  项目资料: ["试衣间", "面料库", "生成文件"],
  画布管理: ["导出画布 PNG", "自由手绘", "画布操作说明", "画布对象"],
};

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 760, height: 900 },
  { width: 390, height: 844 },
  { width: 320, height: 400 },
]) {
  test(`${viewport.width}px分组功能面板可滚动且保持底部入口`, async ({
    page,
  }) => {
    const state = await prepareZhiya(page, {
      realClock: true,
      count: 2,
      viewport,
    });
    await useCanvasPhotograph(page);
    await loadZhiya(page);
    const trigger = page.getByRole("button", {
      name: "全部功能模块",
      exact: true,
    });
    await expect(trigger).toHaveText("");
    await expect(
      trigger.locator('[data-bottom-toolbar-icon="modules"]'),
    ).toHaveCount(1);
    await mkdir("output/creation-catalog", { recursive: true });
    await page
      .getByRole("complementary", { name: "工具条", exact: true })
      .screenshot({
        path: `output/creation-catalog/toolbar-${viewport.width}.png`,
      });
    await trigger.click();
    const dialog = page.getByRole("dialog", {
      name: "全部功能模块",
      exact: true,
    });
    await expect(dialog.getByRole("textbox", { name: "搜索功能" })).toHaveCount(
      0,
    );
    await expect(
      dialog.getByRole("searchbox", { name: "搜索功能" }),
    ).toBeFocused();
    await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(
      Object.keys(defaultCatalog),
    );
    await expect(dialog.getByRole("region")).toHaveCount(Object.keys(defaultCatalog).length);
    for (const [name, titles] of Object.entries(defaultCatalog)) {
      const buttons = dialog
        .getByRole("region", { name, exact: true })
        .getByRole("button");
      await expect(buttons).toHaveCount(titles.length);
      for (const [index, title] of titles.entries()) {
        await expect(buttons.nth(index)).toHaveAccessibleName(title);
        await expect(buttons.nth(index)).toHaveAccessibleDescription(/\S/u);
      }
    }
    const items = dialog
      .getByRole("region", { name: "图片", exact: true })
      .getByRole("button");
    const columns = await items.evaluateAll(
      (buttons) =>
        new Set(
          buttons.map((button) => Math.round(button.getBoundingClientRect().x)),
        ).size,
    );
    expect(columns).toBe(
      viewport.width > 800 ? 3 : viewport.width > 600 ? 2 : 1,
    );
    await page.screenshot({
      path: `output/creation-catalog/panel-${viewport.width}.png`,
      animations: "disabled",
    });
    await dialog.screenshot({
      path: `output/creation-catalog/panel-detail-${viewport.width}.png`,
      animations: "disabled",
    });
    const objects = dialog.getByRole("button", {
      name: "画布对象",
      exact: true,
    });
    await objects.scrollIntoViewIfNeeded();
    await expect(objects).toBeInViewport({ ratio: 1 });
    await expect(
      dialog.getByRole("button", { name: "关闭全部功能" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("searchbox")).toBeInViewport({ ratio: 1 });
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(state.mutations).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test("桌面功能目录支持方向键选择、回车打开和 Esc 返回", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, viewport: { width: 960, height: 780 } });
  await loadZhiya(page);
  const trigger = page.getByRole("button", { name: "全部功能模块", exact: true });
  const dialog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
  const search = dialog.getByRole("searchbox", { name: "搜索功能" });
  await trigger.press("Enter");
  await expect(search).toBeFocused();
  await expect(dialog.getByText("Enter", { exact: true })).toBeVisible();

  await search.dispatchEvent("compositionstart");
  await search.fill("画布对象");
  await search.press("Enter");
  await expect(search).toBeFocused();
  await search.dispatchEvent("compositionend");
  const result = dialog.getByRole("button", { name: "画布对象", exact: true });
  await expect(result).toHaveCount(1);
  await search.press("ArrowDown");
  await expect(result).toBeFocused();
  await result.press("ArrowUp");
  await expect(search).toBeFocused();
  await search.press("Enter");
  await expect(dialog).toBeHidden();
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await expect(objects).toBeVisible();
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  await expect(trigger).toBeFocused();

  await trigger.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("无匹配命令");
  await search.press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("没有找到相关功能");
  await search.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("历史偏好和搜索不会恢复已停用入口", async ({
  page,
}) => {
  const state = await prepareZhiya(page, { realClock: true });
  await page.addInitScript(() =>
    localStorage.setItem(
      "fashion:creative-canvas:visual-designer",
      JSON.stringify({ connections: true, recent: ["color", "image-crop"] }),
    ),
  );
  await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "全部功能模块" });
  const recent = dialog.getByRole("region", { name: "最近使用", exact: true });
  await expect(
    recent.getByRole("button", { name: "换色实验", exact: true }),
  ).toHaveCount(0);
  await expect(
    recent.getByRole("button", { name: "裁剪图片", exact: true }),
  ).toBeVisible();
  const search = dialog.getByRole("searchbox", { name: "搜索功能" });
  for (const name of ["生成变体", "修改文字", "换色实验", "换面料", "改款实验", "印花工作台", "商品展示", "款式档案", "品牌资料", "技术包", "样衣反馈", "团队评审", "项目任务", "重命名项目"]) {
    await search.fill(name);
    await expect(dialog.getByRole("status")).toHaveText("没有找到相关功能");
  }
  await search.fill("锁定");
  await expect(
    dialog.getByRole("button", { name: "画布对象", exact: true }),
  ).toBeVisible();
  await search.fill("不存在的功能");
  await expect(dialog.getByRole("status")).toHaveText("没有找到相关功能");
  await dialog.getByRole("button", { name: "清除搜索" }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("只读项目保留原有功能权限和画布对象入口", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, canEdit: false });
  await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "全部功能模块" });
  await expect(
    dialog.getByRole("button", { name: "图片创作", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "系列工作台", exact: true }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole("button", { name: "画布对象", exact: true }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: "画布对象", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "全部功能模块" })).toBeHidden();
  await expect(
    page.getByRole("region", { name: "画布对象", exact: true }),
  ).toBeVisible();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("旧工作室快捷链接回到画布，分享、评审及原型路由已移除", async ({ page }) => {
  test.setTimeout(90_000);
  const state = await prepareZhiya(page, { realClock: true, count: 0 });
  await loadZhiya(page, `/${PROJECT}/studio?tab=tech`);
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await loadZhiya(page, `/${PROJECT}?openTool=patterns`);
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await expect(page.getByRole("dialog", { name: "印花工作台" })).toHaveCount(0);
  expect(state.mutations).toEqual([]);

  for (const path of ["/review/old-review-token", "/share/old-image-token", "/prototypes/desktop-agent-ui", "/prototypes/result-selection"]) {
    expect((await page.request.get(path)).status()).toBe(404);
  }
});
