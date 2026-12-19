import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { assistantTool, elementBox, loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { canvasAction } from "./canvas-workspace-controls";
import { PROJECT, NOW } from "../visual/fixtures";

test.setTimeout(90_000);
test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });
test.afterEach(async ({ page }, info) => {
  if (!process.env.REFERENCE_DEMO || info.status !== "passed") return;
  const video = page.video();
  await page.close();
  await video?.saveAs(`output/playwright/canvas-assistant-references/${info.title.includes("320px") ? "mobile" : "desktop"}.webm`);
});

const composer = (page: Page) =>
  page.getByRole("textbox", { name: "描述设计需求", exact: true });
const discussion = (page: Page) => page.getByLabel("正在讨论", { exact: true });
const shape = (page: Page, index: number) => page.locator(`.tl-shape[data-shape-id="shape:canvas-material-${index}"]`);
async function clickShape(page: Page, index: number) {
  const image = shape(page, index);
  await expect(image).toBeVisible();
  const box = await image.boundingBox();
  if (!box) throw new Error("画布图片尚未布局");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function selectPair(page: Page, first: number, second: number) {
  await clickShape(page, first);
  await page.keyboard.down("Shift");
  try { await clickShape(page, second); }
  finally { await page.keyboard.up("Shift"); }
}

async function pick(page: Page, title: string) {
  await page.getByRole("button", { name: "添加素材", exact: true }).click();
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "添加引用", exact: true });
  await picker.getByRole("checkbox", { name: new RegExp(title) }).check();
  await picker.getByRole("button", { name: "使用所选引用", exact: true }).click();
  await expect(picker).toBeHidden();
}

test("单击、取消与框选同步助手草稿，在框选结束后加入且不自动提交", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await composer(page).fill("先整理想法，保留这一份草稿。");
  await clickShape(page, 0);
  const references = discussion(page).locator("[data-assistant-reference-id]");
  await expect(references).toHaveCount(1);
  await expect(references.first()).toHaveAttribute("data-assistant-reference-id", "material-0");
  await expect(page.getByRole("button", { name: /引用选中对象/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(references).toHaveCount(0);

  const [first, second] = await Promise.all([elementBox(shape(page, 0)), elementBox(shape(page, 1))]);
  await page.mouse.move(Math.min(first.x, second.x) - 12, Math.min(first.y, second.y) - 20);
  await page.mouse.down();
  await page.mouse.move(Math.max(first.x + first.width, second.x + second.width) + 12,
    Math.max(first.y + first.height, second.y + second.height) + 12, { steps: 8 });
  await expect(references).toHaveCount(0);
  await page.mouse.up();
  await expect(references).toHaveCount(2);
  expect(await references.evaluateAll(elements => elements.map(element => element.getAttribute("data-assistant-reference-id")))).toEqual(["material-0", "material-1"]);
  await expect(composer(page)).toHaveValue("先整理想法，保留这一份草稿。");
  expect(state.mutations).toEqual([]);
  expect(state.saves).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("换选区后撤销直接回退图片编辑，助手输入框可单独撤销文字", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await canvasAction(page, "查看全图");
  const first = shape(page, 0);
  const position = () => first.evaluate(element => (element as HTMLElement).style.transform);
  const original = await position();
  const box = await elementBox(first);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 40, { steps: 8 });
  await page.mouse.up();
  await expect.poll(position).not.toBe(original);
  const moved = await position();

  await openZhiya(page);
  const field = composer(page);
  await expect(field).toBeEditable();
  await field.press("x");
  await expect(field).toHaveValue("x");
  await field.press("ControlOrMeta+z");
  await expect(field).toHaveValue("");
  expect(await position()).toBe(moved);

  await clickShape(page, 1);
  const references = discussion(page).locator("[data-assistant-reference-id]");
  await expect(references.first()).toHaveAttribute("data-assistant-reference-id", "material-1");
  const [left, right] = await Promise.all([elementBox(first), elementBox(shape(page, 1))]);
  await page.mouse.move(Math.min(left.x, right.x) - 12, Math.min(left.y, right.y) - 20);
  await page.mouse.down();
  await page.mouse.move(Math.max(left.x + left.width, right.x + right.width) + 12,
    Math.max(left.y + left.height, right.y + right.height) + 12, { steps: 8 });
  await page.mouse.up();
  await expect(references).toHaveCount(2);
  const selected = () => references.evaluateAll(elements => elements.map(element => element.getAttribute("data-assistant-reference-id")));
  const beforeUndo = await selected();
  expect(beforeUndo).toEqual(expect.arrayContaining(["material-0", "material-1"]));
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(position).toBe(original);
  expect(await selected()).toEqual(beforeUndo);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(position).toBe(moved);
  expect(state.mutations).toEqual([]);
});

test("手动引用保留顺序与输入光标，Shift 多选自动合并并去重", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "通勤外套 1");
  const field = composer(page);
  await field.fill("参考两件外套，保留领口。");
  await expect(field).toHaveValue("参考两件外套，保留领口。");
  await expect(field).toBeFocused();
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(3, 6));
  const input = await field.elementHandle();
  await selectPair(page, 0, 1);
  await expect(page.getByRole("toolbar", { name: "所选对象操作", exact: true })).toHaveCount(0);
  await expect(discussion(page).getByRole("button", { name: /移除引用/ })).toHaveCount(2);
  expect(await discussion(page).getByRole("button", { name: /移除引用/ }).evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual([
    "移除引用 通勤外套 1", "移除引用 通勤外套 2",
  ]);
  await expect(field).toHaveValue("参考两件外套，保留领口。");
  expect(await input?.evaluate((element) => element.isConnected)).toBe(true);
  expect(await field.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([3, 6]);
  await mkdir("output/playwright/canvas-assistant-references", { recursive: true });
  await page.screenshot({ path: "output/playwright/canvas-assistant-references/desktop.png" });
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("换选区时图 1 仍指原图，发送只提交保留与当前选中的引用", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  const requests: { content: string; referencedNodeIds: string[] }[] = [];
  await page.route("**/api/agent-conversations/visual-chat/workflow-messages", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { message: "测试已记录提交" } });
  });
  await loadZhiya(page);
  await openZhiya(page);
  const references = discussion(page).locator("[data-assistant-reference-id]");
  await clickShape(page, 0);
  await expect(references.first()).toHaveAttribute("data-assistant-reference-id", "material-0");
  await composer(page).fill("保留图 1 的版型");
  await clickShape(page, 1);
  await expect(references).toHaveCount(2);
  await expect(references.last()).toHaveAttribute("data-assistant-reference-id", "material-1");
  await expect(references.first()).toHaveAttribute("data-assistant-reference-id", "material-0");
  await expect(composer(page)).toHaveValue("保留图 1 的版型");
  expect(requests).toEqual([]);
  expect(state.mutations).toEqual([]);

  await page.getByRole("button", { name: "发送需求", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ content: "保留图 1 的版型", referencedNodeIds: ["material-0", "material-1"] });
});

test("助手移除前一张素材后正文图号随实际引用更新", async ({ page }) => {
  await prepareZhiya(page, { count: 3, realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "通勤外套 1");
  await pick(page, "通勤外套 2");
  await composer(page).fill("保留");
  await discussion(page).getByRole("button", { name: "通勤外套 2", exact: true }).hover();
  await discussion(page).getByRole("button", { name: "插入图2引用" }).click();
  await expect(composer(page)).toHaveValue("保留图2");
  await page.mouse.move(0, 0);
  const remove = discussion(page).getByRole("button", { name: "移除引用 通勤外套 1" });
  await expect(remove).toHaveCSS("opacity", "0");
  await discussion(page).getByRole("button", { name: "通勤外套 1", exact: true }).hover();
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.click();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("保留图1");
  await discussion(page).getByRole("button", { name: "通勤外套 2", exact: true }).hover();
  await discussion(page).getByRole("button", { name: "移除引用 通勤外套 2" }).click();
  await expect(composer(page)).toHaveValue("保留【待补引用】");
  await expect(page.getByRole("button", { name: "发送需求" })).toBeDisabled();
});

test("缩略图右上角可移除当前对话的讨论素材，保存失败时可重试", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  let focusNodeIds = ["material-0", "material-1"];
  let summaryRevision = 1;
  let attempts = 0;
  await page.route("**/api/agent-conversations/visual-chat/context", async route => {
    if (route.request().method() === "PATCH") {
      const patch = route.request().postDataJSON() as { summaryRevision: number; focusNodeIds: string[] };
      expect(patch.summaryRevision).toBe(summaryRevision);
      expect(patch.focusNodeIds).toEqual(focusNodeIds.slice(1));
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { message: "讨论素材保存失败，请重试。" } });
      focusNodeIds = patch.focusNodeIds;
      summaryRevision++;
    }
    return route.fulfill({ json: { revision: 1, summaryRevision, focusNodeIds } });
  });
  await loadZhiya(page);
  await openZhiya(page);
  const references = discussion(page);
  const firstThumb = references.getByRole("button", { name: "通勤外套 1", exact: true });
  const removeFirst = references.getByRole("button", { name: "移除引用 通勤外套 1", exact: true });
  const removeSecond = references.getByRole("button", { name: "移除引用 通勤外套 2", exact: true });
  await expect(removeFirst).toBeEnabled();
  await expect(removeFirst).toHaveCSS("opacity", "0");
  await expect(removeFirst).toHaveCSS("pointer-events", "none");
  await firstThumb.hover();
  await expect(removeFirst).toHaveCSS("opacity", "1");
  await expect(removeSecond).toHaveCSS("opacity", "0");
  await page.mouse.move(0, 0);
  await expect(removeFirst).toHaveCSS("opacity", "0");
  await firstThumb.press("Tab");
  await expect(removeFirst).toHaveCSS("opacity", "1");
  const corner = await firstThumb.evaluate(preview => {
    const button = preview.closest("[data-assistant-reference-id]")?.querySelector('button[aria-label^="移除引用"]');
    if (!button) throw new Error("引用缩略图缺少移除按钮");
    const thumb = preview.getBoundingClientRect();
    const remove = button.getBoundingClientRect();
    return { right: remove.left > thumb.left + thumb.width / 2, above: remove.bottom < thumb.top + thumb.height / 2 };
  });
  expect(corner).toEqual({ right: true, above: true });

  await composer(page).fill("对照图2的面料");
  await firstThumb.hover();
  await page.locator("[data-discussion-references]").screenshot({ path: "output/playwright/canvas-assistant-references/remove-reference.png" });
  await removeFirst.click();
  const failure = page.getByRole("alert").filter({ hasText: "讨论素材保存失败，请重试。" });
  await expect(failure).toBeVisible();
  expect(attempts).toBe(1);
  await expect(removeFirst).toBeEnabled();
  await expect(removeSecond).toBeEnabled();
  await expect(composer(page)).toHaveValue("对照图2的面料");
  await firstThumb.hover();
  await removeFirst.click();
  await expect(firstThumb).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  expect(attempts).toBe(2);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("对照图1的面料");

  await references.getByRole("button", { name: "通勤外套 2", exact: true }).press("Delete");
  await expect(references).toHaveAttribute("data-has-references", "false");
  await expect(composer(page)).toHaveValue("对照【待补引用】的面料");
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/visual-chat/context") && response.request().method() === "GET" && response.ok()),
    page.reload(),
  ]);
  await expect(references).toHaveAttribute("data-has-references", "false");
  await expect(page.getByRole("group", { name: "通勤外套 1", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "通勤外套 2", exact: true })).toBeVisible();
  expect(state.mutations).toEqual(Array(3).fill("PATCH /api/agent-conversations/visual-chat/context"));
});

test("发送结果未知时同一素材可重试，改变引用必须产生新请求身份", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  const requests: { clientRequestId: string; content: string; referencedNodeIds: string[] }[] = [];
  await page.route("**/api/agent-conversations/visual-chat/workflow-messages", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { message: "本轮结果尚未确认，请重试。" } });
  });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "通勤外套 1");
  await composer(page).fill("分析这件外套的廓形，不生成图片");
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await send.click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]?.clientRequestId).toBe(requests[0]?.clientRequestId);
  await expect(send).toBeEnabled();
  await discussion(page).getByRole("button", { name: "通勤外套 1", exact: true }).hover();
  await discussion(page).getByRole("button", { name: "移除引用 通勤外套 1", exact: true }).click();
  await pick(page, "通勤外套 2");
  await send.click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests[2]?.referencedNodeIds).toEqual(["material-1"]);
  expect(requests[2]?.clientRequestId).not.toBe(requests[0]?.clientRequestId);
});

test("合并上限计入正文引用，超限保留全部原引用且不截断", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, count: 20 });
  await loadZhiya(page);
  await openZhiya(page);
  await page.getByRole("button", { name: "添加素材", exact: true }).click();
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "添加引用", exact: true });
  for (let index = 3; index < 18; index++) await picker.getByRole("checkbox").nth(index).check();
  await picker.getByRole("button", { name: "使用所选引用", exact: true }).click();
  await expect(picker).toBeHidden();
  await composer(page).fill("比较 @通勤外套 1，与这些素材的关系。");
  await expect(discussion(page).getByRole("button", { name: /移除引用/ })).toHaveCount(16);
  const before = await discussion(page).locator("[data-assistant-reference-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-assistant-reference-id")));
  await clickShape(page, 1);
  const limit = page.getByRole("status").filter({ hasText: "当前引用 17 项，最多 16 项" });
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await expect(limit).toBeVisible();
  await expect(send).toBeDisabled();
  expect(await discussion(page).locator("[data-assistant-reference-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-assistant-reference-id")))).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(limit).toHaveCount(0);
  await expect(send).toBeEnabled();
  await expect(composer(page)).toHaveValue("比较 @通勤外套 1，与这些素材的关系。");
  expect(state.mutations).toEqual([]);
});

test("已保存素材快速换选只保留最新选择，无须保存画布", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await composer(page).fill("试试另一件外套");
  await clickShape(page, 0);
  await clickShape(page, 1);
  const references = discussion(page).locator("[data-assistant-reference-id]");
  await expect(references).toHaveCount(1);
  await expect(references.first()).toHaveAttribute("data-assistant-reference-id", "material-1");
  await expect(composer(page)).toHaveValue("试试另一件外套");
  expect(state.saves).toEqual([]);
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("只读设计对话拒绝画布批量引用，不更改现有草稿", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await page.route(`**/api/projects/${PROJECT}/workflow/tools`, route => route.fulfill({ json: { agentVersion: 1, tools: [] } }));
  await loadZhiya(page);
  await selectPair(page, 0, 1);
  const paused = page.getByRole("button", { name: "恢复设计助手", exact: true });
  if (!(await paused.isVisible())) await assistantTool(page).click();
  await expect(paused).toBeVisible();
  await expect(discussion(page).getByRole("button", { name: /移除引用/ })).toHaveCount(0);
  expect(state.mutations).toEqual([]);
});

test("旧素材失效后追加新素材仍保留失效提示并阻止发送", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "通勤外套 1");
  await composer(page).fill("保留尚未发送的设计要求");
  state.graph.nodes = state.graph.nodes.filter(node => node.id !== "material-0");
  state.graph.revision++;
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh")));
  await expect(page.getByRole("button", { name: "清除失效引用", exact: true })).toBeVisible();
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await objects.getByRole("button", { name: "选择 通勤外套 2", exact: true }).click();
  await objects.getByRole("button", { name: "选择 通勤外套 3", exact: true }).click({ modifiers: ["Shift"] });
  await objects.getByRole("button", { name: "关闭画布对象", exact: true }).click();
  await expect(discussion(page)).toContainText("通勤外套 2");
  await expect(page.getByRole("button", { name: "清除失效引用", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送需求", exact: true })).toBeDisabled();
  await expect(composer(page)).toHaveValue("保留尚未发送的设计要求");
  expect(state.mutations).toEqual([]);
});

for (const width of [1440, 320]) test(`${width}px 同名素材可辨认，刷新保留引用且发送内容一致`, async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, viewport: { width, height: 900 } });
  for (const node of state.graph.nodes.slice(0, 2)) node.title = "同名通勤外套";
  const requests: { clientRequestId: string; content: string; referencedNodeIds: string[]; focusNodeIds: string[] }[] = [];
  const messages: unknown[] = [];
  await page.route("**/api/agent-conversations/visual-chat/messages*", route => route.fulfill({ json: { items: messages, nextCursor: null } }));
  await page.route("**/api/agent-conversations/visual-chat/workflow-messages", route => {
    const input = route.request().postDataJSON();
    requests.push(input);
    const userMessage = { id: `user-${requests.length}`, conversationId: "visual-chat", role: "user", status: "completed", ...input, createdAt: NOW, updatedAt: NOW };
    const assistantMessage = { id: `assistant-${requests.length}`, conversationId: "visual-chat", role: "assistant", status: "completed", content: "已收到两件参考，先比较廓形。", referencedNodeIds: input.referencedNodeIds, createdAt: NOW, updatedAt: NOW };
    messages.push(userMessage, assistantMessage);
    return route.fulfill({ json: { userMessage, assistantMessage } });
  });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "同名通勤外套（2）");
  await composer(page).fill("保留草稿，比较两件同名外套的领口。");
  await page.getByRole("button", { name: /^(收起设计助手|返回画布)$/, exact: true }).click();
  await clickShape(page, 0);
  await openZhiya(page);
  await pick(page, "同名通勤外套（1）");
  await expect(discussion(page).locator("[data-assistant-reference-id]")).toHaveCount(2);
  await expect(discussion(page).locator("img")).toHaveCount(2);
  await expect.poll(() => discussion(page).locator("img").evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  for (const button of await discussion(page).locator("[data-reference-preview]").all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(((await button.boundingBox())?.width ?? 0) + 0.001).toBeGreaterThanOrEqual(width < 768 ? 44 : 32);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "发送需求", exact: true })).toBeInViewport({ ratio: 1 });
  await mkdir("output/playwright/canvas-assistant-references", { recursive: true });
  await page.screenshot({ path: `output/playwright/canvas-assistant-references/preview-${width}.png` });
  if (process.env.REFERENCE_DEMO) await page.waitForTimeout(1500);
  await page.waitForTimeout(400);
  await page.reload();
  await expect(composer(page)).toHaveValue("保留草稿，比较两件同名外套的领口。");
  expect(await discussion(page).locator("[data-assistant-reference-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-assistant-reference-id")))).toEqual(["material-1", "material-0"]);
  await page.getByRole("button", { name: "发送需求", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.referencedNodeIds).toEqual(["material-1", "material-0"]);
  expect(requests[0]?.focusNodeIds).toEqual(["material-1", "material-0"]);
  await expect(composer(page)).toHaveValue("");
  if (process.env.REFERENCE_DEMO) await page.waitForTimeout(1500);
  expect(state.errors).toEqual([]);
});

test("系统深色偏好的短屏下长名称与图片读取失败仍可辨认和移除引用", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, viewport: { width: 390, height: 650 } });
  const title = "秋冬通勤长款外套双层翻领与手工面料肌理的完整设计参考";
  if (state.graph.nodes[0]) state.graph.nodes[0].title = title;
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.route("**/visual-garment.svg", route => route.fulfill({ status: 404, body: "missing test image" }));
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, title);
  await composer(page).fill("保留版型与材质参考");
  const preview = discussion(page).getByRole("button", { name: title, exact: true });
  await expect(preview).toContainText("设计图");
  await expect(preview.locator("img")).toHaveCount(0);
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "发送需求", exact: true })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "output/playwright/canvas-assistant-references/dark-short.png" });
  await preview.press("Enter");
  await page.getByRole("dialog", { name: "参考图片预览", exact: true }).getByRole("button", { name: "移除引用", exact: true }).click();
  await expect(discussion(page).locator("[data-assistant-reference-id]")).toHaveCount(0);
  await expect(composer(page)).toHaveValue("保留版型与材质参考");
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("对话尚在加载时收到画布引用，恢复旧草稿后再追加", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  await openZhiya(page);
  await pick(page, "通勤外套 1");
  await composer(page).fill("这是刷新前尚未发送的设计要求");
  await page.waitForTimeout(450);
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/agent-conversations/visual-chat/messages*", async route => { await gate; return route.fallback(); });
  await page.reload();
  await expect(shape(page, 1)).toBeVisible();
  await selectPair(page, 0, 1);
  release();
  await expect(composer(page)).toHaveValue("这是刷新前尚未发送的设计要求");
  await expect(discussion(page).locator("[data-assistant-reference-id]")).toHaveCount(2);
  await expect(page.getByText("本机草稿与当前资料存在差异，请核对后继续。", { exact: true })).toHaveCount(0);
});
