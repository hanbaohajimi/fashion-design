import { chooseAdvancedImageTool, expectImageFact, openImageComparison } from "./image-workspace-controls";
import { mkdir } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import { prepareImageComparison } from "./image-comparison-fixture";
import { chooseValue, expectValue } from "./choice-control";
import { openCanvasFunction } from "./canvas-function-navigation";

test.setTimeout(90_000);
test.use({
  video: process.env.IMAGE_COMPARISON_DEMO
    ? { mode: "on", size: { width: 1440, height: 900 } }
    : "off",
});
test.beforeEach(async () => {
  await mkdir("output/playwright/image-comparison", { recursive: true });
});
test.afterEach(async ({ page }, info) => {
  if (!process.env.IMAGE_COMPARISON_DEMO || info.status !== "passed") return;
  const video = page.video();
  await page.close();
  await video?.saveAs(
    `output/playwright/image-comparison/tour-${info.title.match(/\d+px/u)?.[0] ?? "history"}.webm`,
  );
});
const history = async (workspace: Locator) => {
  const page = workspace.page();
  await workspace.getByRole("button", { name: "关闭图片工作区", exact: true }).click();
  await openCanvasFunction(page, "画布对象");
  await page.getByRole("button", { name: "查看 藏蓝通勤外套 的历史", exact: true }).click();
  await page.getByRole("button", { name: "在图片工作区恢复版本", exact: true }).click();
};
const saveOrientation = async (workspace: Locator) => {
  await chooseAdvancedImageTool(workspace, "旋转与翻转");
  await workspace.getByRole("button", { name: "向右旋转 90 度" }).click();
  if (process.env.IMAGE_COMPARISON_DEMO)
    await workspace.page().waitForTimeout(1200);
  await workspace
    .getByRole("button", { name: "保存为新版本", exact: true })
    .click();
};

for (const width of [1440, 390, 320]) {
  test(`${width}px 在设计过程比较两版并返回图片`, async ({ page }) => {
    const state = await prepareImageComparison(page, width);
    await state.open();
    const workspace = page.getByRole("dialog", { name: "图片工作区" });
    const designProcess = await openImageComparison(workspace, "look-b");
    const comparison = designProcess.getByRole("region", {
      name: "比较方案",
      exact: true,
    });
    const current = comparison.getByRole("region", {
      name: "当前图片",
      exact: true,
    });
    const other = comparison.getByRole("region", {
      name: "对比图片",
      exact: true,
    });
    await expect(
      other.getByRole("img").first(),
    ).toHaveAttribute("src", "/api/design-assets/look-b/content");
    if (width < 768) {
      await expect(current).toBeHidden();
      await comparison
        .getByRole("button", { name: "当前图", exact: true })
        .click();
      await expect(current).toBeVisible();
      await comparison
        .getByRole("button", { name: "对比图", exact: true })
        .click();
    } else await expect(current).toBeVisible();
    await chooseValue(
      comparison.getByLabel("比较图片缩放", { exact: true }),
      "100",
    );
    await chooseValue(
      comparison.getByLabel("比较图片缩放", { exact: true }),
      "fit",
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      other.getByRole("button", { name: "继续编辑对比图" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        other
          .getByRole("img").first()
          .evaluate(
            (image) =>
              (image as HTMLImageElement).complete &&
              (image as HTMLImageElement).naturalWidth > 0,
          ),
      )
      .toBe(true);
    if (process.env.IMAGE_COMPARISON_DEMO) await page.waitForTimeout(1500);
    await designProcess.screenshot({
      path: `output/playwright/image-comparison/compare-${width}.png`,
    });
    await comparison
      .getByRole("button", { name: "返回设计过程", exact: true })
      .press("Escape");
    await expect(
      designProcess.locator('[data-process-node="image:look-b"]').getByRole("button", { name: /与当前图对比$/ }),
    ).toBeFocused();
    await designProcess.getByRole("button", { name: "返回图片", exact: true }).click();
    await expect(
      workspace.getByRole("button", { name: "设计过程", exact: true }),
    ).toBeFocused();
    await expect(
      workspace
        .getByLabel("图片查看区域")
        .getByAltText("藏蓝通勤外套", { exact: true }),
    ).toHaveAttribute("src", "/api/design-assets/look-a/content");
    expect(state.commands).toHaveLength(0);
    expect(state.restores).toHaveLength(0);
    expect(state.errors).toEqual([]);
  });
}

test("历史分页后在对比中切换版本，保留放大细节并恢复明确选中的结果", async ({ page }) => {
  const state = await prepareImageComparison(page);
  await state.open();
  const workspace = page
    .getByRole("dialog", { name: "图片工作区" })
    .filter({ visible: true });
  await history(workspace);
  await workspace.getByRole("button", { name: "加载更多版本" }).click();
  await expect(workspace.getByText("已显示完整资产链")).toBeVisible();
  const target = workspace
    .getByRole("listitem")
    .filter({ hasText: "局部重绘" });
  const older = workspace.getByRole("listitem").filter({ hasText: "初次生成" });
  await older.getByRole("button", { name: "对比当前版本" }).click();
  const comparison = workspace.getByRole("region", {
    name: "对比历史版本",
    exact: true,
  });
  const chooser = comparison.getByLabel("选择历史对比版本", { exact: true });
  const zoom = comparison.getByLabel("比较图片缩放", { exact: true });
  await expectValue(chooser, "older");
  await chooseValue(zoom, "200");
  const fixedImage = await comparison.getByRole("region", { name: "当前图片" }).getByRole("img", { name: "当前版本", exact: true }).elementHandle();
  await chooseValue(chooser, "historic");
  await expectValue(zoom, "200");
  expect(await fixedImage?.evaluate(image => image.isConnected)).toBe(true);
  await expect(
    comparison
      .getByRole("region", { name: "对比图片" })
      .getByAltText(/^局部重绘 /u),
  ).toHaveAttribute("src", "/api/design-assets/historic/content");
  expect(state.restores).toHaveLength(0);
  await comparison.getByRole("button", { name: "返回版本历史" }).click();
  const compareTarget = target.getByRole("button", { name: "对比当前版本" });
  await expect(compareTarget).toBeFocused();
  // Reopen a different row and restore from the selector, without returning to the timeline.
  await older.getByRole("button", { name: "对比当前版本" }).click();
  await chooseValue(chooser, "historic");
  await workspace.screenshot({
    path: "output/playwright/image-comparison/history-comparison.png",
  });
  await comparison.getByRole("button", { name: "恢复为新版本" }).click();
  await expect(
    workspace
      .getByLabel("图片查看区域")
      .getByAltText("恢复的版本", { exact: true }),
  ).toHaveAttribute("src", "/api/design-assets/restored-1/content");
  await expectImageFact(workspace, "恢复的版本");
  expect(state.created.size).toBe(1);
  expect(state.restores).toEqual([{ target: "historic", currentAssetId: "look-a", clientRequestId: expect.any(String) }]);
  expect(state.imports[0]).toMatchObject({
    sourceNodeId: "look-a",
    assetId: "restored-1",
    operation: "restore",
  });
  await saveOrientation(workspace);
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]).toMatchObject({
    inputs: [{ nodeId: "restored-1", port: "source" }],
  });
  expect(state.errors).toEqual([]);
});

for (const stage of ["restore", "import"] as const) {
  test(`${stage} 响应丢失后刷新重试只沿用原恢复`, async ({ page }) => {
    const state = await prepareImageComparison(page);
    await state.open();
    let workspace = page
      .getByRole("dialog", { name: "图片工作区" })
      .filter({ visible: true });
    await history(workspace);
    state.failNext(stage);
    await workspace
      .getByRole("button", { name: "恢复此版", exact: true })
      .click();
    await expect(
      workspace.getByRole("button", { name: "继续恢复版本" }),
    ).toBeEnabled();
    const first = { ...state.restores[0] };
    await page.reload();
    await state.open();
    workspace = page
      .getByRole("dialog", { name: "图片工作区" })
      .filter({ visible: true });
    await history(workspace);
    await expect(
      workspace.getByRole("button", { name: "继续恢复版本" }),
    ).toBeVisible();
    expect(state.restores).toHaveLength(1);
    await workspace.getByRole("button", { name: "继续恢复版本" }).click();
    await expect(
      workspace
        .getByLabel("图片查看区域")
        .getByAltText("恢复的版本", { exact: true }),
    ).toHaveAttribute("src", "/api/design-assets/restored-1/content");
    expect(state.restores[1]).toEqual(first);
    expect(state.created.size).toBe(1);
    if (stage === "import") expect(state.imports[1]).toEqual(state.imports[0]);
    expect(state.errors).toEqual([]);
  });
}

test("历史读取和比较图片失败均可重试，不提交恢复", async ({ page }) => {
  const state = await prepareImageComparison(page, 1024, 768);
  await state.open();
  const workspace = page
    .getByRole("dialog", { name: "图片工作区" })
    .filter({ visible: true });
  state.setHistoryFailure(true);
  await history(workspace);
  await expect(
    workspace.getByRole("button", { name: "重新读取", exact: true }),
  ).toBeVisible();
  state.setHistoryFailure(false);
  await workspace
    .getByRole("button", { name: "重新读取", exact: true })
    .click();
  await expect(
    workspace.getByRole("button", { name: "恢复此版", exact: true }),
  ).toBeEnabled();
  await workspace.getByRole("button", { name: /返回图片/u }).click();
  state.setImageFailure(true);
  const process = await openImageComparison(workspace, "look-b");
  const other = process.getByRole("region", {
    name: "对比图片",
    exact: true,
  });
  await expect(
    other.getByRole("button", { name: /重新加载|重试/ }),
  ).toBeVisible();
  state.setImageFailure(false);
  await other.getByRole("button", { name: /重新加载|重试/ }).click();
  await expect(
    other.getByRole("img").first(),
  ).toBeVisible();
  expect(state.restores).toHaveLength(0);
});

test("往返对比不同分支保留原图的方向草稿", async ({ page }) => {
  const state = await prepareImageComparison(page, 1440, 900, true);
  await state.open();
  const workspace = page
    .getByRole("dialog", { name: "图片工作区" })
    .filter({ visible: true });
  await chooseAdvancedImageTool(workspace, "旋转与翻转");
  await workspace.getByLabel("旋转角度", { exact: true }).fill("17");
  const process = await openImageComparison(workspace, "look-c");
  const comparison = process.getByRole("region", {
    name: "比较方案",
    exact: true,
  });
  await expect(
    comparison
      .getByRole("region", { name: "对比图片" })
      .getByRole("img").first(),
  ).toHaveAttribute("src", "/api/design-assets/look-c/content");
  await comparison.getByRole("button", { name: "返回设计过程", exact: true }).click();
  await process.locator('[data-process-node="image:look-b"]').getByRole("button", { name: /与当前图对比$/ }).click();
  await expect(comparison.getByRole("region", { name: "对比图片" }).getByRole("img").first()).toHaveAttribute("src", "/api/design-assets/look-b/content");
  await comparison.getByRole("button", { name: "返回设计过程", exact: true }).click();
  await process.getByRole("button", { name: "返回图片", exact: true }).click();
  await expect(workspace.getByLabel("旋转角度", { exact: true })).toHaveValue(
    "17",
  );
  expect(state.commands).toHaveLength(0);
  expect(state.restores).toHaveLength(0);
});

test("320px 短屏历史对比保留恢复入口，Escape 回到原版本", async ({ page }) => {
  const state = await prepareImageComparison(page, 320, 640);
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await state.open();
  const workspace = page
    .getByRole("dialog", { name: "图片工作区" })
    .filter({ visible: true });
  await history(workspace);
  await workspace.getByRole("button", { name: "对比当前版本" }).click();
  const comparison = workspace.getByRole("region", {
    name: "对比历史版本",
    exact: true,
  });
  await expect(
    comparison.getByRole("button", { name: "恢复为新版本" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    workspace.getByRole("navigation", { name: "图片工具" }),
  ).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await workspace.screenshot({
    path: "output/playwright/image-comparison/history-320-short.png",
  });
  await comparison
    .getByRole("button", { name: "返回版本历史" })
    .press("Escape");
  await expect(
    workspace.getByRole("button", { name: "对比当前版本" }),
  ).toBeFocused();
  await workspace.getByRole("button", { name: "返回图片", exact: true }).first().click();
  await expect(
    workspace.getByRole("navigation", { name: "图片工具" }),
  ).toBeVisible();
  expect(state.restores).toHaveLength(0);
});
