import { mkdir } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import { prepareImageEditing } from "./image-editing-fixture";

const output = "output/playwright/image-toolbar-comments";
test.beforeAll(async () => { await mkdir(output, { recursive: true }); });
test.setTimeout(60_000);

async function clickImage(workspace: Locator, x: number, y: number) {
  const image = workspace.getByRole("img", { name: "藏蓝通勤外套", exact: true });
  const box = await image.boundingBox();
  if (!box) throw new Error("原图尚未就绪");
  await workspace.page().mouse.click(box.x + x * box.width, box.y + y * box.height);
}

test("主工具栏直接点评论，在原图多处填写、编辑并一次发送", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 900);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const bar = editor.getByRole("navigation", { name: "图片工具" });
  const names = await bar.getByRole("button").allTextContents();
  expect(names.filter(Boolean).slice(0, 5)).toEqual(["局部修改", "评论", "移除背景", "擦除", "调整大小"]);
  await editor.screenshot({ path: `${output}/main.png` });
  await bar.getByRole("button", { name: "评论", exact: true }).click();
  const send = bar.getByRole("button", { name: "发送评论" });
  await expect(send).toBeDisabled();
  await expect(editor.getByRole("complementary", { name: "图片工具参数" })).toHaveCount(0);
  await clickImage(editor, .50, .25);
  const first = editor.getByRole("textbox", { name: "评论 1 的内容" });
  await expect(first).toBeFocused();
  await first.fill("收窄领口");
  await first.press("Enter");
  await clickImage(editor, .72, .51);
  const second = editor.getByRole("textbox", { name: "评论 2 的内容" });
  await second.fill("保留袖口的原有宽度");
  await second.press("Escape");
  await editor.getByRole("button", { name: "评论 1", exact: true }).click();
  await expect(first).toHaveValue("收窄领口");
  await first.fill("把领口改成窄驳领");
  await expect(send).toBeEnabled();
  await editor.screenshot({ path: `${output}/comments.png` });
  expect(state.commands).toHaveLength(0);
  await send.click();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]?.parameters).toMatchObject({ intent: "feedback", taskType: "i2i", pointComments: [
    { text: "把领口改成窄驳领", point: { x: expect.closeTo(.50, 2), y: expect.closeTo(.25, 2) } },
    { text: "保留袖口的原有宽度", point: { x: expect.closeTo(.72, 2), y: expect.closeTo(.51, 2) } },
  ] });
  await expect(editor.getByRole("button", { name: "查看编辑结果" })).toBeVisible();
  await bar.getByRole("button", { name: "评论", exact: true }).click();
  await expect(send).toBeDisabled();
  await expect(editor.getByRole("button", { name: "评论 1", exact: true })).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("评论靠边仍可输入，删除和取消清除草稿，丢失回执后刷新只重试同一任务", async ({ page }) => {
  const state = await prepareImageEditing(page, 600, 740);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const bar = editor.getByRole("navigation", { name: "图片工具" });
  const open = () => bar.getByRole("button", { name: "评论", exact: true }).click();
  const input = editor.getByRole("textbox", { name: "评论 1 的内容" });
  await expect(bar.getByRole("button", { name: "更多", exact: true })).toBeInViewport({ ratio: 1 });
  expect(await bar.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await open(); await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "评论", exact: true })).toBeFocused();
  await open(); await editor.getByLabel("图片查看区域", { exact: true }).press("f");
  await clickImage(editor, .98, .96);
  await input.fill("换扣");
  await expect(input).toBeInViewport({ ratio: 1 });
  await editor.getByRole("button", { name: "删除评论 1" }).click();
  await expect(bar.getByRole("button", { name: "发送评论" })).toBeDisabled();
  await editor.getByLabel("图片查看区域", { exact: true }).press("Enter");
  await input.fill("草稿");
  await bar.getByRole("button", { name: "取消评论" }).click();
  await open();
  await expect(bar.getByRole("button", { name: "发送评论" })).toBeDisabled();
  await clickImage(editor, .45, .4); await input.fill("保留双排扣");
  await editor.getByRole("button", { name: "关闭图片工作区" }).click();
  await state.open();
  await expect(editor.getByRole("button", { name: "评论 1", exact: true })).toBeVisible();
  state.loseNextResponse();
  await bar.getByRole("button", { name: "发送评论" }).click();
  await expect(editor.getByRole("alert")).toContainText("暂未收到任务确认");
  await page.reload(); await state.open();
  const retry = bar.getByRole("button", { name: "重试发送评论" });
  await expect(retry).toBeEnabled(); await retry.click();
  await expect.poll(() => state.commands.length).toBe(2);
  expect(state.commands[1]).toEqual(state.commands[0]);
  expect(state.receipts.size).toBe(1);
  await expect(editor.getByRole("button", { name: "查看编辑结果" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("主工具栏擦除可直接涂抹和发送，标注橡皮在原工具栏内操作", async ({ page }) => {
  const state = await prepareImageEditing(page, 960, 780);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const bar = editor.getByRole("navigation", { name: "图片工具" });
  const erase = () => bar.getByRole("button", { name: "擦除", exact: true }).click();
  const send = bar.getByRole("button", { name: "提交擦除" });
  const brush = editor.getByLabel("涂选区域", { exact: true });
  await erase(); await expect(send).toBeDisabled();
  await brush.click(); await expect(send).toBeEnabled();
  await bar.getByRole("button", { name: "退出擦除" }).click();
  await expect(bar.getByRole("button", { name: "擦除", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "局部修改", exact: true }).click();
  const markEraser = bar.getByRole("button", { name: "擦除标注线条", exact: true });
  await markEraser.click();
  await expect(markEraser).toHaveAttribute("aria-pressed", "true");
  await expect(brush).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await bar.getByRole("button", { name: "收起工具" }).click();
  await erase(); await brush.click(); await editor.screenshot({ path: `${output}/erase.png` });
  await send.click();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]?.parameters).toMatchObject({ taskType: "inpaint", intent: "erase", mask: { fileAssetId: "edit-mask" } });
  expect(state.masks).toHaveLength(1);
  expect(state.errors).toEqual([]);
});
