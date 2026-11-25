import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test("长项目按同名编号与来源检索，确认前按引用顺序核对原图和文字", async ({ page }) => {
  const state = await prepareZhiya(page, { count: 100, realClock: true, viewport: { width: 1440, height: 900 } });
  const originals: string[] = [];
  for (const [index, fileId, sourceName, name] of [
    [90, "reference-review-a", "冬装样片-A17.png", "coat-original.png"],
    [91, "reference-review-b", "冬装细节-B23.png", "coat-cuff.png"],
  ] as const) {
    const node = state.graph.nodes[index];
    if (!node) throw new Error("引用测试缺少图片节点");
    Object.assign(node, { type: "reference_image", title: "藏蓝长外套",
      payload: { fileAssetId: fileId, sourceName, imageUrl: `/api/files/${fileId}/thumbnail/1024` } });
    const path = "apps/web/public/prototype-assets/impeccable/" + name;
    await page.route(`**/api/files/${fileId}/thumbnail/1024`, route => route.fulfill({ path, contentType: "image/png" }));
    await page.route(`**/api/files/${fileId}/content`, route => {
      originals.push(fileId);
      return route.fulfill({ path, contentType: "image/png" });
    });
  }
  const note = state.graph.nodes[96];
  if (!note) throw new Error("引用测试缺少文字节点");
  Object.assign(note, { title: "样衣核对", payload: { text: "保留袖口的滚边与明线。" } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loadZhiya(page);
  await openZhiya(page);
  const composer = page.getByRole("textbox", { name: "描述设计需求" });
  await composer.fill("比较两种袖口处理。");
  const picker = page.getByRole("dialog", { name: "添加引用", exact: true });
  const open = async () => {
    await page.getByRole("button", { name: "添加素材", exact: true }).click();
    await page.getByRole("button", { name: "添加引用", exact: true }).click();
    await expect(picker).toBeVisible();
  };
  await open();
  const search = picker.getByRole("textbox", { name: "搜索项目对象" });
  await expect(search).toBeFocused();
  await expect(picker.getByRole("checkbox")).toHaveCount(40);
  await search.fill("B23 参考图片");
  await picker.getByRole("checkbox", { name: "藏蓝长外套（2） 参考图片", exact: true }).check();
  await search.fill("藏蓝长外套(1)");
  await picker.getByRole("checkbox", { name: "藏蓝长外套（1） 参考图片", exact: true }).check();
  await search.fill("明线 文字素材");
  await picker.getByRole("checkbox", { name: "样衣核对 文字素材" }).check();
  await picker.getByRole("button", { name: "已选引用 3" }).click();
  const order = ["material-91", "material-90", "material-96"];
  expect(await picker.getByRole("checkbox").evaluateAll(rows => rows.map(row => row.getAttribute("data-reference-choice")))).toEqual(order);
  const noteTrigger = picker.getByRole("button", { name: "查看样衣核对" });
  await noteTrigger.press("Enter");
  const text = page.getByRole("dialog", { name: "查看样衣核对" });
  await expect(text.getByText("保留袖口的滚边与明线。")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(noteTrigger).toBeFocused();
  await picker.locator("img:visible").evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await mkdir("output/playwright/assistant-reference-review", { recursive: true });
  await page.screenshot({ path: "output/playwright/assistant-reference-review/selected-1440.png", animations: "disabled" });
  expect(originals).toEqual([]);
  const inspect = picker.getByRole("button", { name: "查看藏蓝长外套（2）", exact: true });
  await inspect.press("Enter");
  const large = page.getByRole("dialog", { name: /^查看大图/ });
  await expect(large.getByRole("img", { name: "藏蓝长外套（2）" })).toHaveAttribute("src", "/api/files/reference-review-b/content");
  await page.keyboard.press("ArrowRight");
  await expect(large.getByRole("img", { name: "藏蓝长外套（1）" })).toHaveAttribute("src", "/api/files/reference-review-a/content");
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await picker.getByRole("button", { name: "使用所选引用" }).click();
  const discussion = page.getByLabel("正在讨论", { exact: true });
  const references = discussion.locator("[data-assistant-reference-id]");
  await expect(references).toHaveCount(3);
  expect(await references.evaluateAll(rows => rows.map(row => row.getAttribute("data-assistant-reference-id")))).toEqual(order);
  await open();
  await picker.getByRole("button", { name: "已选引用 3" }).click();
  const remove = picker.getByRole("checkbox", { name: "藏蓝长外套（2） 参考图片" });
  await remove.focus();
  await remove.press("Space");
  await expect(remove).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "已选引用 2" })).toHaveAttribute("aria-pressed", "true");
  await expect(picker.getByRole("checkbox", { name: "藏蓝长外套（1） 参考图片" })).toBeFocused();
  await picker.getByRole("button", { name: "取消", exact: true }).click();
  await expect(references).toHaveCount(3);
  await expect(composer).toHaveValue("比较两种袖口处理。");
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});
