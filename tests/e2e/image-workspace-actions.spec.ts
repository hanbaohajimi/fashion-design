import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import sharp from "../../apps/worker/node_modules/sharp";
import { prepareImageOrientation } from "./image-orientation-fixture";
import { prepareImageComparison } from "./image-comparison-fixture";

const output = "output/image-workspace-actions";
async function boundsFor(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("图片或查看区域不可见");
  return bounds;
}
async function expectRoundImageAction(button: Locator, diameter: number) {
  await expect(button).toHaveCSS("border-radius", "50%");
  expect(await boundsFor(button)).toMatchObject({ width: diameter, height: diameter });
}
test.beforeAll(async () => { await mkdir(output, { recursive: true }); });

test("单击图标直接下载当前图片，读取失败后可以重试", async ({ page }) => {
  await prepareImageOrientation(page);
  const original = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  let available = false;
  await page.route("**/api/design-assets/look-0/content", route => route.fulfill({ status: 503 }));
  await page.route("**/api/design-assets/look-0/file", route => available
    ? route.fulfill({ contentType: "image/jpeg", body: original })
    : route.fulfill({ status: 503 }));
  await page.route("**/api/design-assets/look-0/feedback", route => route.fulfill({ json: {
    revision: 1, comments: [], annotations: [
      { id: "seam", kind: "pen", color: "#e62a2a", width: 6, text: "", points: [{ x: .25, y: .5 }, { x: .75, y: .5 }] },
    ],
  } }));
  const url = new URL(page.url());
  url.searchParams.set("assetId", "look-0");
  await page.goto(url.href);
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  await expect(workspace.getByRole("alert").filter({ hasText: "图片加载失败" })).toBeVisible();
  const download = workspace.getByRole("button", { name: "下载图片", exact: true });
  await expectRoundImageAction(download, 38);
  const filenames: string[] = [];
  page.on("download", file => filenames.push(file.suggestedFilename()));
  await download.click();
  await expect(workspace.getByRole("alert").filter({ hasText: "原图下载失败" })).toBeVisible();
  await expect(download).toBeEnabled();
  expect(filenames).toEqual([]);

  available = true;
  const event = page.waitForEvent("download");
  await download.click();
  const result = await event;
  const path = await result.path();
  if (!path) throw new Error("缺少下载文件");
  expect(await readFile(path)).toEqual(original);
  expect(result.suggestedFilename()).toBe("藏蓝通勤外套.jpg");
  await expect(workspace.getByRole("group", { name: "导出选项" })).toHaveCount(0);
  await expect(workspace.getByRole("alert").filter({ hasText: "原图下载失败" })).toHaveCount(0);
});

for (const width of [1440, 320]) test(`${width}px 私有图片下载与键盘复位`, async ({ page }) => {
  const state = await prepareImageOrientation(page, width);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const view = workspace.getByLabel("图片查看区域", { exact: true });
  await expect(workspace.getByLabel("缩放比例", { exact: true })).toHaveText("100%");
  await expect(workspace.getByRole("button", { name: /适合窗口/ })).toHaveCount(0);
  await expect(workspace.getByRole("link", { name: /款式|试穿|衣架/ })).toHaveCount(0);
  await workspace.screenshot({ path: `${output}/workspace-${width}.png` });
  await workspace.getByRole("button", { name: "设计过程", exact: true }).click();
  const process = page.getByRole("dialog", { name: "设计过程", exact: true });
  await expect(process.getByRole("region", { name: "设计过程画布", exact: true })).toBeVisible();
  await expect(process.getByRole("button", { name: /与当前图对比$/ })).toHaveCount(0);
  await expect(process.getByRole("button", { name: "评审记录" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(workspace.getByRole("button", { name: "设计过程", exact: true })).toBeFocused();
  const download = workspace.getByRole("button", { name: "下载图片", exact: true });
  await expect(download).toBeInViewport({ ratio: 1 });
  const diameter = width === 320 ? 34 : 38;
  await expectRoundImageAction(download, diameter);
  await expectRoundImageAction(workspace.getByRole("button", { name: "关闭图片工作区", exact: true }), diameter);
  const downloaded = page.waitForEvent("download");
  await download.click();
  expect((await downloaded).suggestedFilename()).toBe("藏蓝通勤外套.png");
  await expect(workspace.getByRole("group", { name: "导出选项" })).toHaveCount(0);
  const picture = view.getByRole("img").first();
  await view.press("f");
  const original = await boundsFor(picture);
  await view.dblclick();
  const detailWidth = await picture.evaluate((element: HTMLImageElement) => element.naturalWidth * 2);
  await expect.poll(async () => (await boundsFor(picture)).width).toBeCloseTo(detailWidth, 0);
  const zoomedWidth = (await boundsFor(picture)).width;
  await workspace.getByRole("button", { name: "局部修改", exact: true }).click();
  await workspace.getByLabel("局部修改说明").fill("袖口");
  await workspace.getByLabel("局部修改说明").press("f");
  await expect(workspace.getByLabel("局部修改说明")).toHaveValue("袖口f");
  expect((await boundsFor(picture)).width).toBeCloseTo(zoomedWidth, 0);
  await workspace.getByRole("button", { name: "收起工具", exact: true }).click();
  await view.press("f");
  await expect.poll(async () => Math.abs((await boundsFor(picture)).width - original.width)).toBeLessThan(1);
  await expect(download).toBeEnabled();
  expect(state.commands).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("设计过程一次展开版本分支，预览和对比返回原视野与焦点", async ({ page }) => {
  const state = await prepareImageComparison(page);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const trigger = workspace.getByRole("button", { name: "设计过程", exact: true });
  await expect(workspace.getByRole("button", { name: /^(来源|版本与对比)$/ })).toHaveCount(0);
  await trigger.click();
  const process = page.getByRole("dialog", { name: "设计过程", exact: true });
  const canvas = process.getByRole("region", { name: "设计过程画布", exact: true });
  await expect(canvas.getByText("藏蓝色，保留面料纹理")).toBeVisible();
  await expect(canvas.getByText("同一创作")).toBeVisible();
  await expect(canvas.locator('[data-process-node^="image:"]')).toHaveCount(4);
  await expect(canvas.locator('[data-process-node="image:look-a"]')).toHaveAttribute("data-current", "true");
  await expect(canvas.locator('[data-process-node="image:older"]')).toHaveAttribute("data-path", "true");
  await expect(canvas.locator('[data-process-node="image:historic"]')).toHaveAttribute("data-path", "false");
  const version = canvas.locator('[data-process-node="image:look-b"]').getByRole("button", { name: /^查看/ });
  await expect(version).toBeInViewport();
  await process.screenshot({ path: `${output}/design-process.png`, animations: "disabled" });
  await process.getByRole("button", { name: "放大画布" }).click();
  const scale = await process.getByLabel("画布缩放比例").textContent();
  await version.click();
  const preview = process.getByRole("region", { name: "设计图片预览", exact: true });
  await expect(preview.getByRole("img").first()).toHaveAttribute("src", "/api/design-assets/look-b/content");
  await preview.getByRole("button", { name: "与当前图对比", exact: true }).click();
  const comparison = process.getByRole("region", { name: "比较方案", exact: true });
  await expect(comparison.getByRole("region", { name: "当前图片" }).getByRole("img").first()).toHaveAttribute("src", "/api/design-assets/look-a/content");
  await expect(comparison.getByRole("region", { name: "对比图片" }).getByRole("img").first()).toHaveAttribute("src", "/api/design-assets/look-b/content");
  await expect(comparison.getByRole("button", { name: /继续编辑|恢复/ })).toHaveCount(0);
  await process.screenshot({ path: `${output}/design-process-comparison.png`, animations: "disabled" });
  await comparison.getByRole("button", { name: "返回设计过程", exact: true }).click();
  await expect(version).toBeFocused();
  await expect(process.getByLabel("画布缩放比例")).toHaveText(scale ?? "");
  await process.getByRole("button", { name: "定位当前图片", exact: true }).click();
  await expect(canvas.getByRole("button", { name: "查看当前图片", exact: true })).toBeInViewport();
  await process.getByRole("button", { name: "查看全图", exact: true }).click();
  await process.getByRole("button", { name: "返回图片", exact: true }).click();
  await expect(trigger).toBeFocused();
  expect(state.commands).toHaveLength(0);
  expect(state.restores).toHaveLength(0);
});
