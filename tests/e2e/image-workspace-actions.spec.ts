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
test.beforeAll(async () => { await mkdir(output, { recursive: true }); });

test("预览不可用时按原图像素导出标注，解码失败可重试，普通下载保留原文件", async ({ page }) => {
  await prepareImageOrientation(page);
  const original = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#ffffff" } }).png().toBuffer();
  let corrupt = true;
  await page.route("**/api/design-assets/look-0/content", route => route.fulfill({ status: 503 }));
  await page.route("**/api/design-assets/look-0/file", route => route.fulfill({
    contentType: "image/png", body: corrupt ? Buffer.from("incomplete PNG") : original,
  }));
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
  const trigger = workspace.getByRole("button", { name: "导出", exact: true });
  await trigger.click();
  const menu = workspace.getByRole("group", { name: "导出选项" });
  const annotate = menu.getByRole("checkbox", { name: "包含标注" });
  const download = menu.getByRole("button", { name: "下载图片" });
  const filenames: string[] = [];
  page.on("download", file => filenames.push(file.suggestedFilename()));
  await annotate.check();
  await download.click();
  await expect(menu.getByRole("alert")).toHaveText("原图解码失败，请重试下载标注图片。");
  await expect(annotate).toBeChecked();
  expect(filenames).toEqual([]);

  corrupt = false;
  const annotatedEvent = page.waitForEvent("download");
  await download.click();
  const annotatedPath = await (await annotatedEvent).path();
  if (!annotatedPath) throw new Error("缺少标注下载文件");
  const { data, info } = await sharp(annotatedPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  expect([info.width, info.height]).toEqual([120, 80]);
  const center = (40 * info.width + 60) * info.channels;
  expect([...data.subarray(center, center + 3)]).toEqual([230, 42, 42]);
  expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);

  await trigger.click();
  await annotate.uncheck();
  const plainEvent = page.waitForEvent("download");
  await download.click();
  const plainPath = await (await plainEvent).path();
  if (!plainPath) throw new Error("缺少原图下载文件");
  expect((await readFile(plainPath)).equals(original)).toBe(true);
  expect(filenames).toEqual(["藏蓝通勤外套-标注.png", "藏蓝通勤外套.png"]);
});

for (const width of [1440, 320]) test(`${width}px 私有图片下载与键盘复位`, async ({ page }) => {
  const state = await prepareImageOrientation(page, width);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const view = workspace.getByLabel("图片查看区域", { exact: true });
  await expect(workspace.getByLabel("缩放比例", { exact: true })).toHaveCount(0);
  await expect(workspace.getByRole("button", { name: /适合窗口/ })).toHaveCount(0);
  await expect(workspace.getByRole("link", { name: /款式|试穿|衣架/ })).toHaveCount(0);
  await workspace.screenshot({ path: `${output}/workspace-${width}.png` });
  await workspace.getByRole("button", { name: "版本与对比", exact: true }).click();
  await expect(workspace.getByRole("group", { name: "版本与对比选项" }).getByRole("button")).toHaveText(["版本历史"]);
  await page.keyboard.press("Escape");
  await expect(workspace.getByRole("button", { name: "版本与对比", exact: true })).toBeFocused();
  await workspace.getByRole("button", { name: "导出", exact: true }).click();
  const menu = workspace.getByRole("group", { name: "导出选项" });
  await expect(menu.getByRole("button")).toHaveText(["下载图片"]);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await workspace.screenshot({ path: `${output}/download-${width}.png` });
  const downloaded = page.waitForEvent("download");
  await menu.getByRole("button", { name: "下载图片", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("藏蓝通勤外套.png");
  await expect(menu).toBeHidden();
  await expect(workspace.getByRole("button", { name: "导出", exact: true })).toBeFocused();
  const picture = view.getByRole("img").first();
  const original = await boundsFor(picture);
  await view.dblclick();
  const detailWidth = await picture.evaluate((element: HTMLImageElement) => element.naturalWidth * 2);
  await expect.poll(async () => (await boundsFor(picture)).width).toBeCloseTo(detailWidth, 0);
  const zoomedWidth = (await boundsFor(picture)).width;
  await workspace.getByRole("button", { name: "添加评论", exact: true }).click();
  await workspace.getByLabel("图片评论").fill("袖口");
  await workspace.getByLabel("图片评论").press("f");
  await expect(workspace.getByLabel("图片评论")).toHaveValue("袖口f");
  expect((await boundsFor(picture)).width).toBeCloseTo(zoomedWidth, 0);
  await workspace.getByRole("button", { name: "收起工具", exact: true }).click();
  await view.press("f");
  await expect.poll(async () => Math.abs((await boundsFor(picture)).width - original.width)).toBeLessThan(1);
  await workspace.getByRole("button", { name: "标注", exact: true }).click();
  await workspace.getByRole("button", { name: "导出", exact: true }).click();
  await expect(menu.getByRole("checkbox", { name: "包含标注" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const box = await boundsFor(view);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 30, { steps: 3 });
  await page.mouse.up();
  await workspace.getByRole("button", { name: "导出", exact: true }).click();
  await menu.getByRole("checkbox", { name: "包含标注" }).check();
  const annotated = page.waitForEvent("download");
  await menu.getByRole("button", { name: "下载图片", exact: true }).click();
  expect((await annotated).suggestedFilename()).toBe("藏蓝通勤外套-标注.png");
  expect(state.commands).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("可对比时只保留一个入口，关闭对比返回触发按钮", async ({ page }) => {
  const state = await prepareImageComparison(page);
  await state.open();
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const sourceTrigger = workspace.getByRole("button", { name: "来源", exact: true });
  await sourceTrigger.click();
  const source = page.getByRole("dialog", { name: "图片来源", exact: true });
  await expect(source.getByRole("region", { name: "设计路径", exact: true })).toBeVisible();
  await expect(source.getByText("设计师决定", { exact: true })).toHaveCount(0);
  await expect(source.getByRole("button", { name: "选定此方案", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(source).toBeHidden();
  await expect(sourceTrigger).toBeFocused();
  const trigger = workspace.getByRole("button", { name: "版本与对比", exact: true });
  await trigger.click();
  await expect(workspace.getByRole("button", { name: "对比图片", exact: true })).toHaveCount(1);
  await workspace.getByRole("button", { name: "对比图片", exact: true }).click();
  await expect(workspace.getByRole("region", { name: "比较方案", exact: true })).toBeVisible();
  await workspace.getByRole("button", { name: "返回图片", exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await workspace.getByRole("button", { name: "版本历史", exact: true }).click();
  await expect(workspace.getByRole("region", { name: "版本时间线" })).toBeVisible();
});
