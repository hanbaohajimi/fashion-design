import { openImageComparison, returnToSourceImage } from "./image-workspace-controls";
import { mkdir } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import { prepareImageEditing } from "./image-editing-fixture";
import sharp from "../../apps/worker/node_modules/sharp";

test.setTimeout(90_000);
test.beforeEach(async () => {
  await mkdir("output/playwright/image-editing-recovery", { recursive: true });
});

async function paintRegion(workspace: Locator, erasing = false) {
  const canvas = workspace.getByLabel("图片查看区域", { exact: true }).getByLabel(erasing ? "涂选区域" : "画面标记", { exact: true });
  await expect(canvas).toBeVisible();
  await canvas.click();
  await expect(canvas).toHaveAttribute("data-stroke-count", "1");
  return canvas;
}

test("在参考原图上画两条开放线，连同文字提交再返回原图", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 1253);
  const graph = state.getGraph();
  const source = graph.nodes.find(node => node.payload.assetId === "look-0");
  if (!source) throw new Error("缺少图片来源");
  source.type = "reference_image";
  source.payload.fileAssetId = "uploaded-look";
  state.replaceGraph({ ...graph, revision: graph.revision + 1 });
  await page.reload();
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  const viewer = workspace.getByLabel("图片查看区域", { exact: true });
  const image = viewer.getByAltText(source.title, { exact: true });
  const original = await image.elementHandle();
  const toolbar = workspace.getByRole("navigation", { name: "图片工具" });
  await expect(toolbar.getByRole("button", { name: "标注", exact: true })).toHaveCount(0);
  await toolbar.getByRole("button", { name: "局部修改", exact: true }).click();
  await expect(toolbar.getByRole("button", { name: "擦除标注线条", exact: true })).toBeVisible();
  const submit = workspace.getByRole("button", { name: "发送修改" });
  await expect(submit).toBeDisabled();
  const canvas = viewer.getByLabel("画面标记");
  await expect(canvas).toBeVisible();
  expect(await original?.evaluate(element => element.isConnected)).toBe(true);
  const box = await canvas.boundingBox();
  expect(box).toEqual(await image.boundingBox());
  if (!box) throw new Error("涂选画布未就绪");
  for (const x of [0.3, 0.7]) {
    await page.mouse.move(box.x + x * box.width, box.y + 0.35 * box.height);
    await page.mouse.down();
    await page.mouse.move(box.x + x * box.width, box.y + 0.55 * box.height, { steps: 12 });
    await page.mouse.up();
  }
  await expect(canvas).toHaveAttribute("data-stroke-count", "2");
  await expect(submit).toBeDisabled();
  const description = workspace.getByLabel("局部修改说明");
  const descriptionBox = await description.boundingBox();
  expect(descriptionBox?.y).toBeGreaterThan(box.y + box.height);
  await description.fill("收窄袖口，保留面料纹理");
  await workspace.screenshot({ path: "output/playwright/image-editing-recovery/brush-workspace.png" });
  await submit.click();

  await expect(workspace.getByRole("button", { name: "查看编辑结果" })).toBeVisible({ timeout: 6_000 });
  expect(state.commands).toHaveLength(1);
  expect(state.commands[0]).toMatchObject({
    inputs: [{ nodeId: source.id, port: "source" }],
    parameters: { taskType: "i2i", intent: "markup", prompt: "收窄袖口，保留面料纹理", annotations: [
      expect.objectContaining({ kind: "pen", points: expect.arrayContaining([expect.objectContaining({ x: expect.closeTo(.3, 2) })]) }),
      expect.objectContaining({ kind: "pen", points: expect.arrayContaining([expect.objectContaining({ x: expect.closeTo(.7, 2) })]) }),
    ] },
  });
  expect(state.masks).toHaveLength(0);
  await workspace.getByRole("button", { name: "查看编辑结果" }).click();
  await expect(workspace.getByRole("img", { name: "局部编辑新版本", exact: true })).toBeVisible();
  await returnToSourceImage(workspace);
  await expect(workspace.getByRole("img", { name: source.title, exact: true })).toBeVisible();
  await expect(workspace.getByRole("group", { name: "图片编辑版本" })).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("桌面图片提交提示短暂显示，查看后仅为新编辑版本再次提示", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 1253);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  const submitted = workspace.getByRole("status").filter({ hasText: "任务已提交，完成后会展示新版本" });
  const versionNotice = workspace.getByRole("group", { name: "图片编辑版本" });
  const viewResult = workspace.getByRole("button", { name: "查看编辑结果", exact: true });
  const submitEdit = async () => {
    await workspace.getByRole("button", { name: "移除背景", exact: true }).click();
    await expect(submitted).toBeVisible();
  };

  await submitEdit();
  await expect(versionNotice).toContainText("这张图已有 1 个编辑版本");
  await expect(submitted).toHaveCount(0, { timeout: 6_500 });
  await expect(viewResult).toBeVisible();
  await viewResult.click();
  await expect(workspace.getByAltText("局部编辑新版本", { exact: true })).toHaveAttribute("src", "/api/design-assets/edit-result-1/content");
  await returnToSourceImage(workspace);
  await expect(workspace.getByRole("img", { name: "藏蓝通勤外套", exact: true })).toBeVisible();
  await expect(versionNotice).toHaveCount(0);

  await workspace.getByRole("button", { name: "关闭图片工作区" }).click();
  await page.reload();
  await state.open();
  await expect(versionNotice).toHaveCount(0);

  await submitEdit();
  await expect(versionNotice).toContainText("这张图已有 2 个编辑版本");
  await viewResult.click();
  await expect(workspace.getByAltText("局部编辑新版本", { exact: true })).toHaveAttribute("src", "/api/design-assets/edit-result-2/content");
  await returnToSourceImage(workspace);
  await expect(versionNotice).toHaveCount(0);
  const process = await openImageComparison(workspace, "edit-result-1");
  await expect(process.getByRole("region", { name: "对比图片" })).toBeVisible();
  expect(state.commands).toHaveLength(2);
  expect(state.errors).toEqual([]);
});

for (const width of [1440, 320]) {
  test(`${width}px 局部修改选区与文字刷新恢复且不会自动提交`, async ({
    page,
  }) => {
    const state = await prepareImageEditing(page, width);
    await state.open();
    const workspace = page.getByRole("dialog", { name: "图片工作区" });
    await workspace
      .getByRole("button", { name: "局部修改", exact: true })
      .click();
    await workspace
      .getByLabel("局部修改说明")
      .fill("将领口改为窄驳领，保留面料与光线");
    const canvas = await paintRegion(workspace);
    const glyph = canvas.locator("g[data-mark-id]");
    const geometry = await glyph.innerHTML();
    // Closing uses the actual draft flush boundary; reopening must restore even
    // before a further page reload, without relying on a debounce sleep.
    await workspace.getByRole("button", { name: "关闭图片工作区" }).click();
    await state.open();
    await expect(workspace.getByLabel("局部修改说明")).toHaveValue(
      "将领口改为窄驳领，保留面料与光线",
    );
    await expect(canvas).toHaveAttribute("data-stroke-count", "1");
    expect(await glyph.innerHTML()).toBe(geometry);
    await page.reload();
    await state.open();
    await expect(workspace).toBeVisible();
    await expect(canvas).toHaveAttribute("data-stroke-count", "1");
    expect(await glyph.innerHTML()).toBe(geometry);
    expect(state.commands).toHaveLength(0);
    expect(state.masks).toHaveLength(0);
    await expect(workspace.getByRole("button", { name: "线笔", exact: true })).toBeInViewport({ ratio: 1 });
    await workspace.screenshot({
      path: `output/playwright/image-editing-recovery/restored-${width}.png`,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await workspace.getByRole("button", { name: "选择", exact: true }).click();
    await glyph.click();
    await canvas.press("Delete");
    await workspace.getByRole("button", { name: "关闭图片工作区" }).click();
    await state.open();
    await expect(canvas).toHaveAttribute("data-stroke-count", "0");
    expect(state.errors).toEqual([]);
  });
}

test("提交中与回执待确认时锁住笔迹，刷新重试保留原任务与标记", async ({
  page,
}) => {
  const state = await prepareImageEditing(page);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  await workspace
    .getByRole("button", { name: "局部修改", exact: true })
    .click();
  await workspace.getByLabel("局部修改说明").fill("调整领口比例，保留衣身");
  const canvas = await paintRegion(workspace);
  state.holdNextSubmission();
  state.loseNextResponse();
  await workspace.getByRole("button", { name: "发送修改" }).click();
  await expect.poll(() => state.commands.length).toBe(1);
  const point = {
    pointerId: 5,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 200,
    bubbles: true,
  };
  await canvas.dispatchEvent("pointerdown", point);
  await canvas.dispatchEvent("pointerup", point);
  await expect(canvas).toHaveAttribute("data-stroke-count", "1");
  state.releaseSubmission();
  await expect(workspace.getByRole("alert")).toContainText("暂未收到任务确认");
  await canvas.dispatchEvent("pointerdown", point);
  await canvas.dispatchEvent("pointerup", point);
  await expect(canvas).toHaveAttribute("data-stroke-count", "1");
  await page.reload();
  await state.open();
  await expect(
    workspace.getByRole("button", { name: "重试局部修改" }),
  ).toBeVisible();
  await expect(canvas).toHaveAttribute("data-stroke-count", "1");
  expect(state.commands).toHaveLength(1);
  await workspace.getByRole("button", { name: "重试局部修改" }).click();
  await expect.poll(() => state.commands.length).toBe(2);
  await expect(
    workspace.getByAltText("藏蓝通勤外套", { exact: true }),
  ).toBeVisible();
  const recoveryText = await page
    .locator('[aria-label="本机草稿恢复"]')
    .allTextContents();
  await test
    .info()
    .attach("draft-recovery-state", {
      body: JSON.stringify(recoveryText),
      contentType: "application/json",
    });
  expect(recoveryText.join("")).not.toContain("差异");
  expect(state.commands[1]).toEqual(state.commands[0]);
  expect(state.masks).toHaveLength(0);
  expect(state.commands[0]?.parameters).toMatchObject({ intent: "markup", annotations: [expect.objectContaining({ kind: "pen" })] });
  expect(state.receipts.size).toBe(1);
  expect(
    state.getGraph().nodes.filter((node) => node.type === "candidate"),
  ).toHaveLength(2);
  await workspace
    .getByRole("button", { name: "查看编辑结果", exact: true })
    .click();
  await expect(
    workspace.getByAltText("局部编辑新版本", { exact: true }),
  ).toBeVisible();
  await returnToSourceImage(workspace);
  await expect(
    workspace.getByAltText("藏蓝通勤外套", { exact: true }),
  ).toBeVisible();
  const process = await openImageComparison(workspace);
  await expect(
    process.getByRole("region", { name: "当前图片" }),
  ).toBeVisible();
  await expect(
    process.getByRole("region", { name: "对比图片" }),
  ).toBeVisible();
  await process.screenshot({
    path: "output/playwright/image-editing-recovery/compare-1440.png",
  });
  expect(state.errors).toEqual([]);
});

test("擦除保留局部修改文案，蒙版上传失败后可以重试", async ({ page }) => {
  const state = await prepareImageEditing(page);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  await workspace.getByRole("button", { name: "局部修改", exact: true }).click();
  await workspace.getByLabel("局部修改说明").fill("将袖口改成双层，保留面料纹理");
  await workspace.getByRole("button", { name: "收起工具", exact: true }).click();
  await workspace.getByRole("button", { name: "擦除", exact: true }).click();
  await expect(workspace.getByLabel("局部修改说明")).toHaveCount(0);
  const canvas = await paintRegion(workspace, true);
  state.failNextUpload();
  await workspace.getByRole("button", { name: "提交擦除" }).click();
  await expect(workspace.getByRole("alert")).toContainText("上传");
  expect(state.commands).toHaveLength(0);
  await expect(canvas).toHaveAttribute("data-stroke-count", "1");
  await expect(
    workspace.getByRole("button", { name: "撤销一笔" }),
  ).toBeEnabled();
  await workspace.getByRole("button", { name: "提交擦除" }).click();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]?.parameters).toMatchObject({
    taskType: "inpaint",
    intent: "erase",
    mask: { fileAssetId: "edit-mask" },
  });
  const exported = await sharp(state.masks.at(-1)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  expect([exported.info.width, exported.info.height]).toEqual([600, 800]);
  expect(exported.data[(10 * 600 + 10) * 4 + 3]).toBe(255);
  expect(exported.data[(400 * 600 + 300) * 4 + 3]).toBe(0);
  expect(
    state.getGraph().nodes.find((node) => node.id === "material-0")?.payload
      .assetId,
  ).toBe("look-0");
  await expect(
    workspace.getByRole("button", { name: "查看编辑结果" }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "局部修改", exact: true }).click();
  await expect(workspace.getByLabel("局部修改说明")).toHaveValue("将袖口改成双层，保留面料纹理");
  expect(state.errors).toEqual([]);
});

test("320px 去背景回执丢失后继续原操作，并能比较结果与返回原图", async ({
  page,
}) => {
  const state = await prepareImageEditing(page, 320);
  const source = state.assets.get("look-0");
  if (!source) throw new Error("原图缺失");
  const original = Buffer.from(source);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  expect(state.commands).toHaveLength(0);
  state.loseNextResponse();
  await workspace.getByRole("button", { name: "移除背景", exact: true }).click();
  await expect(workspace.getByRole("alert")).toContainText("暂未收到任务确认");
  await page.reload();
  await state.open();
  await expect(
    workspace.getByRole("button", { name: "重试原操作" }),
  ).toBeVisible();
  expect(state.commands).toHaveLength(1);
  await workspace.getByRole("button", { name: "重试原操作" }).click();
  await expect.poll(() => state.commands.length).toBe(2);
  expect(state.commands[1]).toEqual(state.commands[0]);
  expect(state.commands[0]?.parameters).toMatchObject({
    taskType: "i2i",
    intent: "remove_background",
  });
  expect(state.masks).toHaveLength(0);
  expect(state.receipts.size).toBe(1);
  expect(state.assets.get("look-0")).toEqual(original);
  await workspace.getByRole("button", { name: "关闭图片提示" }).click();
  await workspace.screenshot({
    path: "output/playwright/image-editing-recovery/result-links-320.png",
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(
    workspace.getByRole("button", { name: "查看编辑结果" }),
  ).toBeInViewport({ ratio: 1 });
  const process = await openImageComparison(workspace);
  await expect(
    process.getByRole("region", { name: "对比图片" }),
  ).toBeVisible();
  await process.getByRole("button", { name: "当前图", exact: true }).click();
  await expect(
    process.getByRole("region", { name: "当前图片" }),
  ).toBeVisible();
  await process
    .getByRole("button", { name: "返回设计过程", exact: true })
    .click();
  await process.getByRole("button", { name: "返回图片", exact: true }).click();
  await workspace.getByRole("button", { name: "查看编辑结果" }).click();
  await expect(
    workspace.getByAltText("局部编辑新版本", { exact: true }),
  ).toBeVisible();
  await returnToSourceImage(workspace);
  await expect(
    workspace.getByAltText("藏蓝通勤外套", { exact: true }),
  ).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("原图读取失败可以在编辑器内重试", async ({ page }) => {
  const state = await prepareImageEditing(page);
  let unavailable = true;
  await page.route("**/api/design-assets/look-0/content", (route) =>
    unavailable ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  await workspace
    .getByRole("button", { name: "局部修改", exact: true })
    .click();
  const retry = workspace.getByLabel("图片查看区域", { exact: true }).getByRole("button", { name: "重试", exact: true });
  const submit = workspace.getByRole("button", { name: "发送修改" });
  await expect(retry).toBeVisible();
  await expect(submit).toBeDisabled();
  unavailable = false;
  await retry.click();
  await paintRegion(workspace);
  await workspace.getByLabel("局部修改说明").fill("收窄袖口，保留面料纹理");
  await expect(submit).toBeEnabled();
  expect(state.commands).toHaveLength(0);
});

test("切换账号不会恢复另一位设计师的选区和修改说明", async ({ page }) => {
  const state = await prepareImageEditing(page);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区" });
  await workspace
    .getByRole("button", { name: "局部修改", exact: true })
    .click();
  await workspace.getByLabel("局部修改说明").fill("原账号的领口修改");
  await paintRegion(workspace);
  await workspace.getByRole("button", { name: "关闭图片工作区" }).click();
  const me = await page.evaluate(async () => (await fetch("/api/me")).json());
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        ...me,
        user: { ...me.user, id: "mask-other-account", name: "另一位设计师" },
      },
    }),
  );
  await page.reload();
  await state.open();
  await workspace
    .getByRole("button", { name: "局部修改", exact: true })
    .click();
  await expect(workspace.getByLabel("局部修改说明")).toHaveValue("");
  await expect(workspace.getByLabel("画面标记")).toHaveAttribute(
    "data-stroke-count",
    "0",
  );
  expect(state.commands).toHaveLength(0);
  expect(state.errors).toEqual([]);
});
