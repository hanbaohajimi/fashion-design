import { mkdir } from "node:fs/promises";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { prepareImageOrientation } from "./image-orientation-fixture";
import { emptyCanvasCreationDraft, type CanvasCreation } from "../../packages/shared/src";
import { NOW, PROJECT } from "../visual/fixtures";

const output = "output/playwright/image-editor";
const editor = (page: Page) => page.getByRole("dialog", { name: "图片工作区", exact: true });
const view = (page: Page) => editor(page).getByLabel("图片查看区域", { exact: true });
const picture = (page: Page) => view(page).locator('img[src$="/content"][alt]:not([alt=""])');
const zoom = (page: Page) => editor(page).getByRole("button", { name: "缩放比例" });
const thumb = (page: Page, index: number) => editor(page).getByRole("navigation", { name: "本次生成结果" }).getByRole("button").nth(index);
const artworkTitle = (page: Page) => editor(page).locator("[data-image-artwork-name]");
const artworkField = (page: Page) => editor(page).locator("[data-artwork-name-editor]");
const artworkInfo = (page: Page) => page.getByRole("group", { name: "图片信息选项", exact: true });
async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("控件尚未显示");
  return rect;
}
async function selectZoom(page: Page, label: string) {
  await zoom(page).click();
  await page.getByRole("menuitemradio", { name: label, exact: true }).click();
}
async function group(page: Page, state: Awaited<ReturnType<typeof prepareImageOrientation>>) {
  const graph = state.getGraph();
  state.replaceGraph({ ...graph, nodes: graph.nodes.map(node => ({ ...node, payload: { ...node.payload, executionId: "batch" } })) });
  await page.reload();
  await state.open();
}
async function stroke(page: Page, x: number, y: number) {
  const r = await box(picture(page));
  await page.mouse.move(r.x + r.width * x, r.y + r.height * y);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * x + 18, r.y + r.height * y + 9, { steps: 5 });
  await page.mouse.up();
}
async function switchTo(page: Page, index: number) {
  await thumb(page, index).click();
  await expect(picture(page)).toHaveAttribute("src", new RegExp("look-" + index + "/content$"));
}

test.beforeAll(async () => { await mkdir(output, { recursive: true }); });
test.setTimeout(65_000);

test("图片编辑器双击作品名原位改名，回车同步白板并保留草稿", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1440, 900, 2);
  await group(page, state);
  const ws = editor(page);
  const newTitle = "雾蓝风衣";
  await ws.getByRole("button", { name: "局部修改", exact: true }).click();
  await selectZoom(page, "50%");
  await stroke(page, .62, .49);
  const prompt = ws.getByLabel("局部修改说明");
  await prompt.fill("保留袖口明线");
  await artworkTitle(page).click();
  await expect(artworkField(page)).toHaveCount(0);
  const original = await box(artworkTitle(page));
  await artworkTitle(page).dblclick();
  const name = artworkField(page).getByRole("textbox", { name: "作品名", exact: true });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("藏蓝通勤外套");
  await expect.poll(() => name.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, "藏蓝通勤外套".length]);
  const field = await box(name);
  expect(field.x).toBeCloseTo(original.x, 0);
  expect(field.y + field.height / 2).toBeCloseTo(original.y + original.height / 2, 0);
  await expect(page.getByRole("dialog", { name: "重命名作品", exact: true })).toHaveCount(0);
  await expect(artworkInfo(page)).toBeHidden();
  await name.fill(`  ${newTitle}  `);
  await name.dispatchEvent("compositionstart");
  await name.press("Enter");
  await name.press("Escape");
  await expect(name).toBeFocused();
  expect(state.renames).toHaveLength(0);
  await name.dispatchEvent("compositionend");
  await name.press("ArrowRight");
  await page.screenshot({ path: `${output}/editor-rename-inline.png`, animations: "disabled" });
  await name.press("Enter");
  await expect(artworkField(page)).toBeHidden();
  await expect(artworkTitle(page)).toHaveText(newTitle);
  await expect(artworkTitle(page)).toBeFocused();
  await expect(zoom(page)).toHaveText("50%");
  await expect(ws.locator("[data-mark-id]")).toHaveCount(1);
  await expect(prompt).toHaveValue("保留袖口明线");
  await switchTo(page, 1);
  await expect(artworkTitle(page)).toHaveText("参考素材 1");
  await switchTo(page, 0);
  await expect(artworkTitle(page)).toHaveText(newTitle);
  await expect(prompt).toHaveValue("保留袖口明线");
  await page.screenshot({ path: `${output}/renamed-editor.png`, animations: "disabled" });
  await ws.getByRole("button", { name: "关闭图片工作区" }).click();
  const caption = page.getByRole("group", { name: newTitle, exact: true }).locator("[data-image-caption]");
  await expect(caption.getByText(newTitle)).toBeVisible();
  await page.screenshot({ path: `${output}/renamed-board.png`, animations: "disabled" });
  await page.reload();
  await expect(caption.getByText(newTitle)).toBeVisible();
  await state.open(newTitle);
  await expect(artworkTitle(page)).toHaveText(newTitle);
  await expect(prompt).toHaveValue("保留袖口明线");
  expect(state.renames).toHaveLength(1);
  expect(state.commands).toHaveLength(0);
});

test("作品名支持取消、失败重试、处理并发改名和只读浏览", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  await state.open();
  await artworkTitle(page).press("Enter");
  const input = artworkField(page).getByRole("textbox", { name: "作品名", exact: true });
  const error = artworkField(page).getByRole("alert");
  await input.fill("   ");
  await input.press("Enter");
  await expect(error).toHaveText("请输入作品名。");
  await input.press("Escape");
  await expect(artworkField(page)).toBeHidden();
  await expect(artworkTitle(page)).toBeFocused();
  expect(state.renames).toHaveLength(0);
  await editor(page).getByRole("button", { name: "图片信息", exact: true }).click();
  await artworkInfo(page).getByRole("button", { name: "重命名作品", exact: true }).click();
  await expect(input).toBeFocused();
  const newTitle = "晨雾风衣".repeat(40);
  await input.fill(newTitle);
  const attempts: string[] = [];
  page.on("request", request => {
    if (request.url().endsWith("/canvas/commands")) attempts.push(request.postDataJSON().mutationId);
  });
  await page.route("**/canvas/commands", route => route.fulfill({ status: 503, json: { message: "暂时无法保存，请重试。" } }), { times: 1 });
  await input.press("Enter");
  await expect(error).toHaveText("暂时无法保存，请重试。");
  await expect(input).toHaveValue(newTitle);
  const graph = state.getGraph();
  state.replaceGraph({ ...graph, revision: graph.revision + 1, nodes: graph.nodes.map(node => ({ ...node, title: "其他窗口的新名称" })) });
  await input.press("Enter");
  await expect(error).toContainText("其他窗口的新名称");
  await expect(input).toHaveValue(newTitle);
  await input.press("Enter");
  await expect(artworkField(page)).toBeHidden();
  expect(attempts).toHaveLength(3);
  expect(attempts[1]).toBe(attempts[0]);
  expect(attempts[2]).not.toBe(attempts[0]);
  await expect(artworkTitle(page)).toHaveText(newTitle);
  expect(await artworkTitle(page).evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const titleBox = await box(artworkTitle(page));
  expect(titleBox.x + titleBox.width).toBeLessThan((await box(zoom(page))).x);
  state.setCanEdit(false);
  await page.reload();
  await state.open(newTitle);
  await artworkTitle(page).dblclick();
  await expect(artworkField(page)).toHaveCount(0);
  await editor(page).getByRole("button", { name: "图片信息", exact: true }).click();
  const info = artworkInfo(page);
  await expect(info.getByRole("heading")).toHaveText(newTitle);
  await expect(info.getByText("仅查看")).toBeVisible();
  await expect(info.getByRole("button", { name: "重命名作品" })).toHaveCount(0);
});

test("双击白板作品名原位编辑，回车保存后图片编辑器显示新名", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  const oldTitle = "藏蓝通勤外套";
  const newTitle = "雨青风衣";
  const nameButton = (title: string) => page.getByRole("button", { name: `重命名作品 ${title}`, exact: true });
  const dialog = page.getByRole("dialog", { name: "重命名作品", exact: true });
  const caption = page.locator("[data-image-caption]");
  const input = caption.getByRole("textbox", { name: "作品名", exact: true });
  const name = nameButton(oldTitle);

  await state.open();
  await expect(artworkTitle(page)).toHaveText(oldTitle);
  const closeEditor = editor(page).getByRole("button", { name: "关闭图片工作区" });
  await closeEditor.click();
  await name.click();
  await expect(input).toBeHidden();
  const original = await box(name);

  await name.dblclick();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(oldTitle);
  const field = await box(input);
  expect(field.x).toBeCloseTo(original.x, 0);
  expect(field.y + field.height / 2).toBeCloseTo(original.y + original.height / 2, 0);
  await expect.poll(() => input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, oldTitle.length]);
  await expect(dialog).toHaveCount(0);
  await expect(editor(page)).toBeHidden();
  await input.fill("临时名称");
  await input.press("Escape");
  await expect(name).toBeFocused();
  expect(state.renames).toHaveLength(0);

  await name.dblclick();
  await input.fill("放弃的名称");
  await input.blur();
  await expect(name).toBeVisible();
  expect(state.renames).toHaveLength(0);

  await name.dblclick();
  await input.press("Backspace");
  await input.press("Enter");
  await expect(caption.getByRole("alert")).toHaveText("请输入作品名。");
  await expect(input).toBeFocused();

  await input.dispatchEvent("compositionstart");
  await input.fill(newTitle);
  await input.press("Enter");
  await input.press("Escape");
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expect(input).toBeFocused();
  expect(state.renames).toHaveLength(0);
  await input.press("ArrowRight");

  await page.screenshot({ path: `${output}/board-rename-inline.png`, animations: "disabled" });
  let retryMutationId: string | undefined;
  await page.route("**/canvas/commands", route => {
    retryMutationId = route.request().postDataJSON().mutationId;
    return route.fulfill({ status: 503, json: { message: "暂时无法保存，请重试。" } });
  }, { times: 1 });
  await input.press("Enter");
  await expect(caption.getByRole("alert")).toHaveText("暂时无法保存，请重试。");
  await expect(input).toHaveValue(newTitle);
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(nameButton(newTitle)).toBeFocused();
  expect(state.renames).toHaveLength(1);
  expect(state.renames[0]).toMatchObject({ nodeId: "material-0", title: newTitle, mutationId: retryMutationId });
  await state.open(newTitle);
  await expect(artworkTitle(page)).toHaveText(newTitle);
  await closeEditor.click();

  state.setCanEdit(false);
  await page.reload();
  const savedName = caption.getByText(newTitle, { exact: true });
  await expect(savedName).toBeVisible();
  await expect(nameButton(newTitle)).toHaveCount(0);
  await savedName.dblclick();
  await expect(input).toBeHidden();
  await state.open(newTitle);
  await expect(artworkTitle(page)).toHaveText(newTitle);
  expect(state.commands).toHaveLength(0);
});

test("同一作品的白板图片与创作节点都显示当前结果的作品名", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  const graph = state.getGraph();
  state.replaceGraph({ ...graph, nodes: graph.nodes.map(node => ({ ...node, title: "候选 A" })) });
  const result = { nodeId: "material-0", assetId: "look-0", title: "候选 A", imageUrl: "/api/design-assets/look-0/content", width: 600, height: 800, text: null };
  const creation: CanvasCreation = { id: "coat-creation", projectId: PROJECT, module: "image", title: "服装设计", draft: emptyCanvasCreationDraft(),
    revision: 1, position: { x: 480, y: 0 }, currentResult: result, currentResultNodeId: result.nodeId, removed: false, resource: null, runs: [], createdAt: NOW, updatedAt: NOW };
  await page.route(`**/api/projects/${PROJECT}/canvas/creations`, route => route.fulfill({ json: { items: [creation], canEdit: true } }));
  await page.reload();
  const placed = page.locator('[data-canvas-image="plain"][data-canvas-node-id="material-0"]');
  await expect(placed).toHaveCount(2);
  await expect(placed.locator("[data-image-caption]").getByText("生成图 A", { exact: true })).toHaveCount(2);
  const ordinary = placed.and(page.locator(":not([data-creation-id])"));
  const rect = await box(ordinary);
  await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await artworkTitle(page).dblclick();
  const name = artworkField(page).getByRole("textbox", { name: "作品名", exact: true });
  await expect(name).toHaveValue("生成图 A");
  await name.fill("候选 A");
  const refresh = Promise.withResolvers<undefined>();
  await page.route(`**/api/projects/${PROJECT}/canvas`, async route => {
    if (route.request().method() === "GET") await refresh.promise;
    await route.fallback();
  });
  try {
    await name.press("Enter");
    await expect(artworkTitle(page)).toHaveText("候选 A");
    await editor(page).getByRole("button", { name: "关闭图片工作区" }).click();
    await expect(placed.locator("[data-image-caption]").getByText("候选 A", { exact: true })).toHaveCount(2);
  } finally { refresh.resolve(undefined); }
  await page.reload();
  await expect(placed.locator("[data-image-caption]").getByText("候选 A", { exact: true })).toHaveCount(2);
  const creationCaption = placed.and(page.locator("[data-creation-id]")).locator("[data-image-caption]");
  await creationCaption.getByRole("button", { name: "重命名作品 候选 A", exact: true }).dblclick();
  const inlineName = creationCaption.getByRole("textbox", { name: "作品名", exact: true });
  await inlineName.fill("春季风衣");
  await inlineName.press("Enter");
  await expect(placed.locator("[data-image-caption]").getByText("春季风衣", { exact: true })).toHaveCount(2);
  expect(state.renames).toHaveLength(2);
});

for (const [width, height] of [[1366, 768], [1440, 900], [2548, 1302]] as const) {
  test(`${width} × ${height} 原图、同批视野与适合窗口`, async ({ page }) => {
    const state = await prepareImageOrientation(page, width, height, 3);
    await state.open();
    const buttons = editor(page);
    await expect(zoom(page)).toHaveText("100%");
    await expect.poll(async () => (await box(picture(page))).height).toBe(800);
    const single = await box(view(page));
    expect(single.height).toBeGreaterThanOrEqual(height - 2);
    await expect(thumb(page, 0)).toHaveCount(0);
    await group(page, state);
    await expect(thumb(page, 0)).toHaveAttribute("aria-current", "true");
    const viewport = await box(view(page));
    expect(viewport).toEqual(single);
    const native = await box(picture(page));
    expect(native.width).toBe(600);
    expect(native.height).toBe(800);
    expect(native.x + 300).toBeCloseTo(viewport.x + viewport.width / 2, 0);
    expect(native.y + 400).toBeCloseTo(viewport.y + viewport.height / 2, 0);
    await page.mouse.click(width - 180, 80);
    await page.screenshot({ path: `${output}/view-${width}x${height}.png`, animations: "disabled" });
    await buttons.getByRole("button", { name: "图片信息", exact: true }).click();
    const info = artworkInfo(page);
    await expect(info.getByRole("heading")).toHaveText("藏蓝通勤外套");
    await expect(info.getByText("600 × 800")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(info).toBeHidden();
    await buttons.getByRole("button", { name: "局部修改", exact: true }).click();
    await expect(buttons.getByRole("slider", { name: "笔画粗细" })).toBeEnabled();
    const lastThumb = await box(thumb(page, 2));
    expect((await box(buttons.getByRole("slider"))).y).toBeGreaterThan(lastThumb.y + lastThumb.height);
    await stroke(page, .72, .49);
    await expect(buttons.locator("[data-mark-id]")).toHaveCount(1);
    await buttons.getByRole("textbox", { name: "局部修改说明" }).fill("收窄标记处的袖口，保留原有面料。");
    await page.mouse.move(width - 180, 80);
    await page.screenshot({ path: `${output}/edit-${width}x${height}.png` });
    await selectZoom(page, "适合窗口");
    const fit = await box(picture(page));
    const bar = await box(buttons.getByRole("navigation", { name: "图片工具" }));
    expect(fit.y).toBeGreaterThan((await box(zoom(page))).y + (await box(zoom(page))).height);
    expect(fit.y + fit.height).toBeLessThan(bar.y);
    expect(fit.width * 4 / 3).toBeCloseTo(fit.height, 1);
    await expect(zoom(page)).toHaveText(Math.round(fit.height / 8) + "%");
    for (const x of [fit.x + 1, fit.x + fit.width - 1]) for (const y of [fit.y + 1, fit.y + fit.height - 1]) {
      expect(await view(page).evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y })).toBe(true);
    }
    await page.setViewportSize({ width, height: height - 160 });
    await expect.poll(async () => (await box(picture(page))).height).toBeLessThanOrEqual(fit.height);
    await expect.poll(async () => (await box(picture(page))).y + (await box(picture(page))).height)
      .toBeLessThan((await box(buttons.getByRole("navigation", { name: "图片工具" }))).y);
    expect(state.commands).toHaveLength(0);
  });
}

test("局部修改跨图保存笔迹、输入、缩放与平移，空格临时拖动，输入法保留快捷键", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1366, 768, 3);
  await group(page, state);
  const ws = editor(page);
  await ws.getByRole("button", { name: "局部修改", exact: true }).click();
  await expect(ws.getByRole("slider")).toBeEnabled();
  await selectZoom(page, "150%");
  await stroke(page, .72, .49);
  const marks = ws.locator("[data-mark-id]");
  await expect(marks).toHaveCount(1);
  const mark = await marks.innerHTML();
  await view(page).focus();
  const before = await box(picture(page));
  await page.keyboard.down("Space");
  await stroke(page, .52, .52);
  await page.keyboard.up("Space");
  const a = await box(picture(page));
  expect(a.y).toBeCloseTo(before.y + 9, 0);
  expect(await marks.innerHTML()).toBe(mark);
  const input = ws.getByLabel("局部修改说明");
  await input.fill("袖口改窄");
  await input.dispatchEvent("keydown", { key: "Escape", isComposing: true, keyCode: 229 });
  await view(page).dispatchEvent("keydown", { key: "f", isComposing: true, keyCode: 229 });
  await expect(zoom(page)).toHaveText("150%");
  await ws.getByRole("button", { name: "文字", exact: true }).click();
  await switchTo(page, 1);
  await expect(input).toHaveValue("");
  await expect(zoom(page)).toHaveText("100%");
  await expect(marks).toHaveCount(0);
  await expect(ws.getByRole("button", { name: "文字", exact: true })).toHaveAttribute("aria-pressed", "true");
  await ws.getByRole("button", { name: "线笔" }).click();
  await stroke(page, .36, .47);
  await input.fill("保留领口");
  const bMark = await marks.innerHTML();
  expect(bMark).not.toBe(mark);
  await switchTo(page, 0);
  await expect(input).toHaveValue("袖口改窄");
  await expect(zoom(page)).toHaveText("150%");
  expect(await box(picture(page))).toEqual(a);
  await expect(ws.getByRole("button", { name: "文字", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await marks.innerHTML()).toBe(mark);
  await switchTo(page, 1);
  await expect(input).toHaveValue("保留领口");
  expect(await marks.innerHTML()).toBe(bMark);
  await expect(ws.getByRole("button", { name: "线笔" })).toHaveAttribute("aria-pressed", "true");
  await ws.getByRole("button", { name: "关闭图片工作区" }).click();
  await expect(ws).toBeHidden();
  await state.open();
  await expect(zoom(page)).toHaveText("100%");
  await expect(input).toHaveValue("袖口改窄");
  await page.reload();
  await state.open();
  await expect(input).toHaveValue("袖口改窄");
  await expect(marks).toHaveCount(1);
  expect(await marks.innerHTML()).toBe(mark);
  await expect(zoom(page)).toHaveText("100%");
  expect(state.commands).toHaveLength(0);
});

test("擦除蒙版和未发送评论独立保存，返回时恢复各自工具", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1440, 900, 3);
  await group(page, state);
  const ws = editor(page);
  await ws.getByRole("button", { name: "擦除", exact: true }).click();
  await expect(ws.getByRole("slider")).toBeEnabled();
  const submit = ws.getByRole("button", { name: "提交擦除" });
  await view(page).focus();
  await page.keyboard.down("Space");
  await stroke(page, .53, .51);
  await page.keyboard.up("Space");
  await expect(submit).toBeDisabled();
  await stroke(page, .67, .57);
  await expect(submit).toBeEnabled();
  await switchTo(page, 1);
  await expect(submit).toBeDisabled();
  await ws.getByRole("button", { name: "退出擦除" }).click();
  await ws.getByRole("button", { name: "评论", exact: true }).click();
  const original = await box(picture(page));
  await page.mouse.click(original.x + 340, original.y + 280);
  const note = ws.getByRole("textbox", { name: "评论 1 的内容" });
  await note.fill("请保留袖口明线");
  await switchTo(page, 0);
  await expect(submit).toBeEnabled();
  await expect(ws.locator("[data-pin-id]")).toHaveCount(0);
  await switchTo(page, 1);
  await expect(note).toHaveValue("请保留袖口明线");
  await expect(ws.getByRole("button", { name: "发送评论" })).toBeEnabled();
  expect(state.commands).toHaveLength(0);
});

test("保存失败保留原图，重试成功，连续选择只打开最后一张", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1366, 768, 3);
  await group(page, state);
  const input = editor(page).getByLabel("局部修改说明");
  await expect(input).toBeEnabled();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      const request = put.call(this, value, key);
      if (this.name === "drafts" && value.key.includes("image-tools:look-0") && sessionStorage.getItem("fail-image-draft"))
        this.transaction.abort();
      return request;
    };
    sessionStorage.setItem("fail-image-draft", "1");
  });
  await input.fill("保存后再离开");
  await thumb(page, 1).click();
  await expect(editor(page).getByRole("alert").filter({ hasText: "草稿保存失败" })).toBeVisible();
  await expect(input).toHaveValue("保存后再离开");
  await expect(thumb(page, 0)).toHaveAttribute("aria-current", "true");
  await page.evaluate(() => sessionStorage.removeItem("fail-image-draft"));
  await editor(page).getByRole("button", { name: "重试切图" }).click();
  await expect(thumb(page, 1)).toHaveAttribute("aria-current", "true");
  await switchTo(page, 0);
  await expect(input).toHaveValue("保存后再离开");
  await input.fill("保留新的修改");
  const opened: string[] = [];
  page.on("request", r => { if (r.url().endsWith("/feedback")) opened.push(r.url()); });
  await editor(page).getByRole("navigation", { name: "本次生成结果" }).evaluate(async nav => {
    const [, lastTarget, intermediate] = nav.querySelectorAll("button");
    if (!lastTarget || !intermediate) throw new Error("需要三张同批图片");
    intermediate.click();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    lastTarget.click();
  });
  await expect(thumb(page, 1)).toHaveAttribute("aria-current", "true");
  expect(opened.some(url => url.includes("look-2/feedback"))).toBe(false);
  expect(state.commands).toHaveLength(0);
});

test("只读同批图支持五档缩放、指针缩放、窗口自适应和下载", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1366, 768, 3);
  state.setCanEdit(false);
  await group(page, state);
  await expect(editor(page).getByRole("navigation", { name: "图片工具" })).toHaveCount(0);
  await switchTo(page, 1);
  for (const percent of [25, 50, 100, 150, 200]) {
    await selectZoom(page, percent + "%");
    await expect.poll(async () => (await box(picture(page))).width).toBeCloseTo(6 * percent, 0);
  }
  await selectZoom(page, "100%");
  const native = await box(picture(page));
  const x = native.x + 420, y = native.y + 360;
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -120);
  await expect(zoom(page)).toHaveText("110%");
  const magnified = await box(picture(page));
  expect((x - magnified.x) / magnified.width).toBeCloseTo(.7, 3);
  expect((y - magnified.y) / magnified.height).toBeCloseTo(.45, 3);
  await view(page).press("f");
  await expect.poll(async () => (await box(picture(page))).height).toBeLessThan(768);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(zoom(page)).toHaveText("100%");
  await zoom(page).click();
  await expect(page.getByRole("menuitemradio", { name: "适合窗口" })).toBeChecked();
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await editor(page).getByRole("button", { name: "下载图片" }).click();
  expect((await download).suggestedFilename()).toBe("参考素材 1.png");
  expect(state.commands).toHaveLength(0);
});

test("多张缩略图独立滚动，当前图与粗细滑杆都可见", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1366, 768, 23);
  await group(page, state);
  const ws = editor(page);
  await ws.getByRole("button", { name: "局部修改", exact: true }).click();
  const rail = ws.getByRole("navigation", { name: "本次生成结果" });
  const brush = ws.getByRole("slider", { name: "笔画粗细" });
  await expect(brush).toBeEnabled();
  const original = await box(brush);
  expect(await rail.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const last = rail.getByRole("button").last();
  await last.scrollIntoViewIfNeeded();
  expect(await box(brush)).toEqual(original);
  await last.click();
  await expect(last).toHaveAttribute("aria-current", "true");
  await expect(last).toBeInViewport({ ratio: 1 });
  expect((await box(last)).y + (await box(last)).height).toBeLessThan(original.y);
  expect(state.commands).toHaveLength(0);
});
