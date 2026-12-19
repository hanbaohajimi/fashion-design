import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import sharp from "../../apps/worker/node_modules/sharp";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { workspaceFixture } from "../visual/workspace-fixture";
import { PROJECT } from "../visual/fixtures";
import type { CollectionDetail } from "../../apps/web/src/modules/board/generation/collection-types";

async function openCollection(page: Page, width = 1440) {
  await prepareZhiya(page, { count: 1, realClock: true, viewport: { width, height: width === 1440 ? 900 : 680 } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const trigger = page.getByRole("button", { name: "从图取色", exact: true });
  await expect(trigger).toBeVisible();
  return { trigger, writes, asset: data.assets[0]?.id };
}

test("核心款按原像素取色、命名并一次加入系列，重复像素与取消不会改动色板", async ({ page }) => {
  const { trigger, writes, asset } = await openCollection(page);
  const file = await sharp("apps/web/public/prototype-assets/impeccable/coat-original.png")
    .resize(256, 256, { fit: "contain", background: "#FFFFFF" }).removeAlpha().png().toBuffer();
  const pixels = await sharp(file).raw().toBuffer();
  let reads = 0;
  await page.route(`**/api/design-assets/${asset}/content?inline=1`, route => { reads++; return route.fulfill({ body: file, contentType: "image/png" }); });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "从图取色" });
  const picture = dialog.getByRole("button", { name: "取色图像" });
  await expect(picture).toBeEnabled();
  const point = async (x: number, y: number) => {
    const box = await picture.boundingBox();
    if (!box) throw new Error("取色画面未显示");
    // MouseEvent client coordinates are integer CSS pixels in Chromium.
    await page.mouse.click(Math.ceil(box.x + x * box.width / 256 + .01), Math.ceil(box.y + y * box.height / 256 + .01));
    const offset = 3 * (256 * y + x);
    return "#" + pixels.subarray(offset, offset + 3).toString("hex").toUpperCase();
  };
  const first = await point(124, 80);
  await expect(dialog.getByLabel("待加入色样").getByText(first)).toBeVisible();
  await point(124, 80);
  await expect(dialog.getByRole("status")).toContainText("已在待加入色样中");
  await dialog.getByRole("textbox", { name: "色样 1 名称" }).fill("领面深蓝");
  const second = await point(137, 161);
  expect(first).not.toBe(second);
  await dialog.getByRole("textbox", { name: "色样 2 名称" }).fill("衣身藏蓝");
  expect(writes).toEqual([]);
  await mkdir("output/playwright/palette", { recursive: true });
  await dialog.screenshot({ path: "output/playwright/palette/core-samples.png", animations: "disabled" });
  await dialog.getByRole("button", { name: "加入色板（2）" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]?.body.palette).toEqual([{ name: "藏蓝", hex: "#263950" }, { name: "领面深蓝", hex: first }, { name: "衣身藏蓝", hex: second }]);
  expect(reads).toBe(1);
  await trigger.click();
  await expect(picture).toBeEnabled();
  await point(124, 80);
  await expect(dialog.getByRole("status")).toContainText("系列色板已有");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(writes).toHaveLength(1);
});

test("原图失败可明确选择预览，本机透明图可用键盘逐像素取色且始终不上传", async ({ page }) => {
  const { trigger, writes, asset } = await openCollection(page, 960);
  const patch = await sharp(Buffer.from([0,0,0,0, 17,34,51,255, 68,85,102,255, 187,204,221,255]),
    { raw: { width: 4, height: 1, channels: 4 } }).png().toBuffer();
  const uploads: string[] = [];
  page.on("request", request => { if (/\/api\/files/u.test(request.url()) && request.method() !== "GET") uploads.push(request.url()); });
  await page.route(`**/api/design-assets/${asset}/content?inline=1`, route => route.fulfill({ status: 503 }));
  await page.route(`**/api/design-assets/${asset}/thumbnail?inline=1`, route => route.fulfill({ body: patch, contentType: "image/png" }));
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "从图取色" });
  const picture = dialog.getByRole("button", { name: "取色图像" });
  await expect(dialog.getByRole("alert")).toContainText("核心款原图");
  await dialog.getByRole("button", { name: "使用预览图取色" }).click();
  await expect(dialog.getByText("正在使用预览图取色。")).toBeVisible();
  await expect(picture).toBeEnabled();
  await picture.focus(); await picture.press("Enter");
  await expect(dialog.getByLabel("待加入色样").getByText("核心款预览图")).toBeVisible();
  await dialog.getByLabel("本机取色图片").setInputFiles({ name: "针织罗纹.png", mimeType: "image/png", buffer: patch });
  await expect(picture).toBeEnabled();
  await picture.focus(); await picture.press("Shift+ArrowLeft"); await picture.press("Enter");
  await expect(dialog.getByRole("status")).toContainText("透明背景");
  await picture.press("ArrowRight"); await picture.press("Enter");
  await expect(dialog.getByLabel("待加入色样").getByText("#112233")).toBeVisible();
  await expect(dialog.getByLabel("待加入色样").getByText("针织罗纹.png")).toBeVisible();
  await dialog.getByRole("button", { name: "移除色样 1" }).press("Enter");
  await expect(dialog.getByRole("textbox", { name: "色样 1 名称" })).toBeFocused();
  await dialog.getByRole("button", { name: "移除色样 1" }).press("Enter");
  await expect(picture).toBeFocused();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(trigger).toBeFocused();
  expect(uploads).toEqual([]);
  expect(writes).toEqual([]);
});

test("两处同时改同一色名时由设计师选择，未冲突的面料与新版本一起保存", async ({ page }) => {
  const firstRead = page.waitForResponse(response => new URL(response.url()).pathname === "/api/collections/collection-1" && response.ok());
  await openCollection(page);
  const initial = await (await firstRead).json() as CollectionDetail;
  const remoteDna = { ...initial.dna, fabrics: ["洗水棉"], palette: [{ hex: "#263950", name: "另一处的墨蓝" }],
    updatedAt: "2026-11-24T05:10:00.000Z" };
  await page.route("**/api/collections/collection-1", route => route.fulfill({ json: { ...initial, dna: remoteDna } }));
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/collections/collection-1/dna", route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return body.expectedUpdatedAt !== remoteDna.updatedAt
      ? route.fulfill({ status: 409, json: { code: "COLLECTION_DNA_VERSION_CONFLICT", message: "系列版本已更新" } })
      : route.fulfill({ json: { ...remoteDna, ...body, updatedAt: "2026-11-24T05:10:01.000Z" } });
  });
  await page.getByRole("textbox", { name: "颜色 1 名称" }).fill("本页的靛蓝");
  const review = page.getByRole("region", { name: "核对设计方向冲突" });
  await expect(review).toContainText("本页的靛蓝");
  await expect(review).toContainText("另一处的墨蓝");
  await expect(review.getByRole("button", { name: "采用选择并保存" })).toBeDisabled();
  expect(requests).toHaveLength(1);
  await review.getByRole("radio", { name: "色板：本页修改" }).check();
  await review.getByRole("button", { name: "采用选择并保存" }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" })).toHaveValue("洗水棉");
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({ expectedUpdatedAt: remoteDna.updatedAt,
    palette: [{ hex: "#263950", name: "本页的靛蓝" }], fabrics: ["洗水棉"] });
});

test("保存时系列被归档，本页色名可先导出，明确放弃后才恢复已读版本", async ({ page }) => {
  await openCollection(page);
  let attempts = 0;
  await page.route("**/api/collections/collection-1/dna", route => {
    attempts++;
    return route.fulfill({ status: 403, json: { code: "PROJECT_ARCHIVED", message: "系列所在项目已归档" } });
  });
  const name = page.getByRole("textbox", { name: "颜色 1 名称" });
  await name.fill("需要留存的试样色");
  await expect(page.getByRole("dialog", { name: "系列工作台" }).getByRole("alert")).toContainText("不允许保存");
  const received = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载本页副本" }).click();
  const file = await (await received).path();
  if (!file) throw new Error("未收到设计要点副本");
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ collectionId: "collection-1",
    dna: { palette: [{ name: "需要留存的试样色", hex: "#263950" }] } });
  const discard = page.getByRole("button", { name: "放弃本页修改", exact: true });
  await discard.click();
  await page.getByRole("button", { name: "保留修改", exact: true }).click();
  await expect(name).toHaveValue("需要留存的试样色");
  await discard.click();
  await page.getByRole("button", { name: "确认放弃", exact: true }).click();
  await expect(name).toHaveValue("藏蓝");
  expect(attempts).toBe(1);
});
