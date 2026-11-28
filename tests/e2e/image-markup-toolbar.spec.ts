import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { prepareImageEditing } from "./image-editing-fixture";
import { elementBox } from "./zhiya-fixture";
import { expectImageFact, returnToSourceImage } from "./image-workspace-controls";

type Position = { x: number; y: number };
async function center(locator: Locator): Promise<Position> {
  const { x, y, width, height } = await elementBox(locator);
  return { x: x + width / 2, y: y + height / 2 };
}

async function drag(page: Page, from: Position, to: Position) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

test("线笔、形状、墨色、文字和指针使用同一张大图，工具栏可以移开", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 900);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const bar = editor.getByRole("navigation", { name: "图片工具" });
  const button = (name: string) => bar.getByRole("button", { name, exact: true });
  await expect(button("添加评论")).toHaveCount(0);
  await expect(button("评论")).toBeVisible();
  await expect(button("擦除")).toBeVisible();
  const tooltip = page.getByRole("tooltip");
  await button("更多").hover();
  await expect(tooltip).toHaveText("更多");
  await expect(button("评论")).not.toHaveAttribute("title");
  await expect(button("评论")).not.toHaveAttribute("data-warm-tooltip-trigger");
  await mkdir("output/playwright/image-markup", { recursive: true });
  await editor.screenshot({ path: "output/playwright/image-markup/hover-tooltip.png" });
  await button("局部修改").hover();
  await expect(tooltip).toHaveCount(0);
  await button("局部修改").click();
  const surface = editor.getByRole("application", { name: "画面标记" });
  const input = editor.getByRole("textbox", { name: "局部修改说明" });
  expect(await input.getAttribute("placeholder")).toBeNull();
  await expect(button("线笔")).toHaveAttribute("aria-pressed", "true");
  await expect(button("撤销")).toBeDisabled();
  await button("撤销").hover();
  await expect(tooltip).toHaveText("撤销");
  const tooltipId = await tooltip.getAttribute("id");
  expect(tooltipId).toBeTruthy();
  await button("形状").hover();
  await expect(tooltip).toHaveText("形状", { timeout: 300 });
  expect(await tooltip.getAttribute("id")).toBe(tooltipId);
  await button("形状").click();
  const shapes = bar.getByRole("dialog", { name: "选择形状" });
  await expect(shapes.getByRole("button")).toHaveCount(8);
  await shapes.getByRole("button", { name: "椭圆" }).click();
  await button("墨色").click();
  const colors = bar.getByRole("dialog", { name: "选择墨色" });
  await expect(colors.getByRole("button")).toHaveCount(13);
  await colors.getByRole("button", { name: "蓝色" }).click();
  const brushSize = editor.getByRole("slider", { name: "笔画粗细" });
  await brushSize.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  const box = await surface.boundingBox();
  if (!box) throw new Error("画面还未加载");
  const position = (x: number, y: number) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  await drag(page, position(.24, .32), position(.49, .55));
  const ellipse = surface.locator("ellipse");
  await expect(ellipse).toHaveAttribute("stroke", "#2878df");
  await expect(ellipse).toHaveAttribute("stroke-width", "2");
  await expect(button("选择")).toHaveAttribute("aria-pressed", "true");
  await expect(surface.getByRole("button", { name: /^调整椭圆/ })).toHaveCount(8);

  const rx = () => ellipse.getAttribute("rx").then(Number);
  const originalRadius = await rx();
  await drag(page, await center(surface.getByRole("button", { name: "调整椭圆右下角" })), position(.59, .63));
  await expect.poll(rx).toBeGreaterThan(originalRadius + 25);
  const newRadius = await rx();
  await button("撤销").click();
  expect(await rx()).toBeCloseTo(originalRadius);
  await button("重做").click();
  expect(await rx()).toBeCloseTo(newRadius);

  const before = Number(await ellipse.getAttribute("cx"));
  await drag(page, position(.415, .475), position(.515, .475));
  await expect.poll(async () => Number(await ellipse.getAttribute("cx"))).toBeGreaterThan(before + 45);
  await button("撤销").click();
  expect(Number(await ellipse.getAttribute("cx"))).toBeCloseTo(before);
  await button("重做").click();
  await button("文字").click();
  await surface.click({ position: { x: box.width * .36, y: box.height * .31 } });
  const text = editor.getByRole("textbox", { name: "图上文字" });
  await text.fill("纽扣");
  await text.press("Enter");
  await expect(surface.locator("text")).toHaveText("纽扣");
  await expect(surface).toHaveAttribute("data-stroke-count", "2");
  const grip = await button("移动工具栏").boundingBox();
  if (!grip) throw new Error("找不到工具栏手柄");
  await drag(page, { x: grip.x + 8, y: grip.y + 10 }, { x: grip.x + 100, y: grip.y - 92 });
  expect((await button("移动工具栏").boundingBox())?.y).toBeLessThan(grip.y - 60);
  await button("移动工具栏").press("Home");
  await input.fill("把圈中的纽扣换成哑光银色");
  await button("形状").click();
  await editor.screenshot({ path: "output/playwright/image-markup/toolbar.png" });
  await page.keyboard.press("Escape");
  await expect(surface).toBeVisible();
  await input.press("Enter");
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]?.parameters).toMatchObject({ intent: "markup", prompt: "把圈中的纽扣换成哑光银色",
    annotations: [expect.objectContaining({ kind: "ellipse" }), expect.objectContaining({ kind: "text", text: "纽扣" })] });
  expect(state.masks).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("矩形画完可就地改色和调整边角，箭头可单独调整端点", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 900);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const toolbar = editor.getByRole("navigation", { name: "图片工具" });
  const click = (name: string) => toolbar.getByRole("button", { name, exact: true }).click();
  await click("局部修改");
  const surface = editor.getByRole("application", { name: "画面标记" });
  const box = await elementBox(surface);
  const point = (x: number, y: number) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  await click("形状");
  await click("矩形");
  await drag(page, point(.65, .56), point(.25, .32));
  const rect = surface.locator('g[aria-label="矩形"] rect');
  const dimensions = () => rect.evaluate((element: SVGRectElement) => ({
    x: element.x.baseVal.value, y: element.y.baseVal.value,
    width: element.width.baseVal.value, height: element.height.baseVal.value,
  }));
  const original = await dimensions();
  const right = surface.getByRole("button", { name: "调整矩形右边", exact: true });
  await expect(right).toBeVisible();
  await click("墨色");
  await click("蓝色");
  await expect(rect).toHaveAttribute("stroke", "#2878df");
  await mkdir("output/playwright/image-markup", { recursive: true });
  await editor.screenshot({ path: "output/playwright/image-markup/shape-selected.png" });

  const grab = await center(right);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  const outside = point(1.04, .49);
  await page.mouse.move(outside.x, outside.y, { steps: 5 });
  await expect.poll(async () => (await dimensions()).width).toBeCloseTo(600 - original.x);
  expect(await dimensions()).toMatchObject({ x: original.x, y: original.y, height: original.height });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await dimensions()).toEqual(original);
  await expect(right).toBeFocused();
  await right.press("Shift+ArrowRight");
  await expect.poll(async () => (await dimensions()).width).toBeCloseTo(original.width + 10);
  await click("撤销");
  expect(await dimensions()).toEqual(original);

  await click("形状");
  await click("箭头");
  await drag(page, point(.67, .3), point(.83, .42));
  await expect(surface.getByRole("button", { name: /^调整箭头/ })).toHaveCount(2);
  const endpoint = surface.getByRole("button", { name: "调整箭头终点" });
  await drag(page, await center(endpoint), point(.77, .52));
  const arrow = surface.locator('g[aria-label="箭头"] path');
  const path = await arrow.getAttribute("d");
  const coordinates = path?.match(/^M([\d.]+),([\d.]+) L([\d.]+),([\d.]+) /u)?.slice(1).map(Number);
  expect(coordinates).toHaveLength(4);
  for (const [index, coordinate] of [.67 * 600, .3 * 800, .77 * 600, .52 * 800].entries()) {
    expect(Math.abs((coordinates?.[index] ?? Infinity) - coordinate)).toBeLessThan(2);
  }
  const handleWidth = (await elementBox(endpoint)).width;
  await page.mouse.wheel(0, -120);
  await expect.poll(async () => (await elementBox(surface)).width).toBeGreaterThan(box.width);
  expect((await elementBox(endpoint)).width).toBeCloseTo(handleWidth, 1);
  await expect(arrow).toHaveAttribute("d", path ?? "");
  expect(state.commands).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("标注橡皮只覆盖笔刷经过的墨迹，一次撤销后可再次应用", async ({ page }) => {
  const state = await prepareImageEditing(page, 1206, 900);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const bar = editor.getByRole("navigation", { name: "图片工具" });
  const button = (name: string) => bar.getByRole("button", { name, exact: true });
  await button("局部修改").click();
  const surface = editor.getByRole("application", { name: "画面标记" });
  const input = editor.getByRole("textbox", { name: "局部修改说明" });
  const box = await elementBox(surface);
  const point = (x: number, y: number) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  await input.fill("沿保留的线条增加缝线");
  await drag(page, point(.2, .42), point(.8, .42));
  await button("形状").click();
  await button("矩形").click();
  await drag(page, point(.33, .37), point(.67, .58));
  const pen = surface.locator('g[aria-label="线笔"] polyline[stroke="#dc2828"]');
  const mask = surface.locator('g[aria-label="线笔"] mask');
  const rectangle = surface.locator('g[aria-label="矩形"] rect');
  const original = await pen.getAttribute("points");
  await button("擦除标注线条").click();
  await expect(editor.getByRole("slider", { name: "标注橡皮大小" })).toBeEnabled();
  await drag(page, point(.5, .28), point(.5, .63));
  await expect(mask).toHaveCount(1);
  await expect(pen).toHaveCount(1);
  await expect(pen).toHaveAttribute("points", original ?? "");
  await expect(rectangle).toHaveCount(1);
  await expect(input).toHaveValue("沿保留的线条增加缝线");
  await expect(editor.getByLabel("涂选区域", { exact: true })).toHaveCount(0);
  expect(state.commands).toHaveLength(0);
  await button("撤销").click();
  await expect(mask).toHaveCount(0);
  await expect(pen).toHaveAttribute("points", original ?? "");
  await button("重做").click();
  await expect(mask.locator("g")).toHaveCount(1);
  const first = point(.3, .28);
  const last = point(.3, .6);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(last.x, last.y, { steps: 5 });
  await expect(mask.locator("g")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(mask.locator("g")).toHaveCount(1);
  await input.press("Enter");
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]?.parameters).toMatchObject({ intent: "markup",
    annotations: [{ kind: "pen", erasures: [{ width: expect.any(Number) }] }, { kind: "rectangle" }] });
  expect(state.masks).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("主工具栏点移除背景直接提交当前图片", async ({ page }) => {
  const state = await prepareImageEditing(page);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  await editor.getByRole("navigation", { name: "图片工具" }).getByRole("button", { name: "移除背景", exact: true }).click();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]).toMatchObject({ toolKey: "edit_design", inputs: [{ nodeId: "material-0", port: "source" }],
    parameters: { taskType: "i2i", intent: "remove_background" } });
  await expect(editor.getByRole("toolbar", { name: "图片工具参数" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "查看编辑结果" })).toBeVisible();
});


test("画幅生成期间可返回原图继续编辑，迟到的结果留在版本入口", async ({ page }) => {
  const state = await prepareImageEditing(page, 760, 700);
  state.deferNextResult();
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  await editor.getByRole("button", { name: "调整大小", exact: true }).click();
  await editor.getByRole("menuitem", { name: /横幅/ }).click();
  const preview = editor.getByRole("region", { name: "画幅生成预览" });
  await preview.getByRole("button", { name: "返回原图" }).click();
  const input = editor.getByRole("textbox", { name: "局部修改说明" });
  await input.fill("保留衣领");
  state.finishResult();
  await expect(editor.getByRole("button", { name: "查看编辑结果" })).toBeVisible();
  await expect(input).toHaveValue("保留衣领");
  await expect(editor.getByRole("img", { name: "藏蓝通勤外套", exact: true })).toBeVisible();
  expect(state.commands).toHaveLength(1);
});

test("停止生成只取消本次画幅任务，可从原图重新生成", async ({ page }) => {
  const state = await prepareImageEditing(page, 680, 720);
  let stopped = false;
  await page.route("**/api/generations/job-edit-tool-1", route => {
    expect(route.request().method()).toBe("DELETE");
    stopped = true;
    const graph = state.getGraph();
    state.replaceGraph({ ...graph, revision: graph.revision + 1,
      nodes: graph.nodes.map(node => node.id === "edit-tool-1" ? { ...node, status: "failed" } : node) });
    return route.fulfill({ json: { id: "job-edit-tool-1", status: "canceled" } });
  });
  await page.route("**/workflow/nodes/edit-tool-1/history", route => stopped
    ? route.fulfill({ json: { items: [{ id: "attempt-1", ordinal: 1, generationTaskId: "job-edit-tool-1", status: "canceled", error: null }] } })
    : route.fallback());
  state.deferNextResult();
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  await editor.getByRole("button", { name: "调整大小", exact: true }).click();
  await editor.getByRole("menuitem", { name: /竖幅/ }).click();
  const preview = editor.getByRole("region", { name: "画幅生成预览" });
  await preview.getByRole("button", { name: "停止生成" }).click();
  await expect(preview.getByRole("status")).toHaveText("已停止调整画幅");
  await preview.getByRole("button", { name: "重试调整画幅" }).click();
  await expect(editor.getByRole("img", { name: "局部编辑新版本", exact: true })).toBeVisible();
  await expectImageFact(editor, "768 × 1024");
  expect(state.commands).toHaveLength(2);
  expect(state.commands[0]?.mutationId).not.toBe(state.commands[1]?.mutationId);
});


test("调整大小在原图上展开五档比例，选择后使用母图重构画幅并保留输入草稿", async ({ page }) => {
  const state = await prepareImageEditing(page, 960, 780);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const image = editor.getByRole("img", { name: "藏蓝通勤外套", exact: true });
  const input = editor.getByRole("textbox", { name: "局部修改说明" });
  await input.fill("换色");
  const before = await image.boundingBox();
  const resize = editor.getByRole("button", { name: "调整大小", exact: true });
  await resize.click();
  const ratios = editor.getByRole("menu", { name: "画幅比例" });
  await expect(ratios.getByRole("menuitem")).toHaveText(["方形1:1", "竖幅3:4", "故事9:16", "横幅4:3", "宽屏16:9"]);
  await expect(editor.getByRole("complementary", { name: "图片工具参数" })).toHaveCount(0);
  expect(await image.boundingBox()).toEqual(before);
  const audit = await readFile("scripts/manual/clip-audit.js", "utf8");
  const shadows = await page.evaluate(source => (0, eval)(source)({ root: '[aria-label="图片工具"]' }) as { cut: number; issues: unknown[] }, audit);
  expect(shadows.cut, JSON.stringify(shadows.issues)).toBe(0);
  await editor.screenshot({ path: "output/playwright/image-markup/resize-ratios.png" });
  await page.keyboard.press("Escape");
  await expect(resize).toBeFocused();
  expect(state.commands).toHaveLength(0);
  await resize.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(ratios.getByRole("menuitem", { name: /故事/ })).toBeFocused();
  state.deferNextResult();
  await page.keyboard.press("Enter");
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]).toMatchObject({ toolKey: "edit_design", inputs: [{ port: "source" }],
    parameters: { taskType: "i2i", intent: "reframe", width: 864, height: 1536, prompt: expect.stringContaining("9:16") } });
  const preview = editor.getByRole("region", { name: "画幅生成预览" });
  await expect(preview.getByRole("status")).toContainText("排队");
  await expect(preview.getByRole("textbox", { name: "局部修改说明" })).toHaveValue("换色");
  await expect(preview.getByRole("button", { name: "停止生成" })).toBeEnabled();
  const frame = await preview.getByRole("status").locator("..").boundingBox();
  if (!frame) throw new Error("画幅预览尚未显示");
  expect(frame.width / frame.height).toBeCloseTo(9 / 16, 2);
  await editor.screenshot({ path: "output/playwright/image-markup/resize-progress.png" });
  await page.reload();
  await state.open();
  await expect(preview).toBeVisible();
  state.finishResult();
  await expect(editor.getByRole("img", { name: "局部编辑新版本", exact: true })).toBeVisible();
  await expectImageFact(editor, "864 × 1536");
  await expect(editor.getByRole("group", { name: "图片编辑版本", exact: true })).toHaveCount(0);
  await returnToSourceImage(editor);
  await expect(editor).toHaveAttribute("data-canvas-image-tool", "view");
  await expect(input).toHaveValue("换色");
  await editor.getByRole("button", { name: "发送修改" }).click();
  await expect.poll(() => state.commands.length).toBe(2);
  expect(state.commands[1]?.parameters).toMatchObject({ taskType: "i2i", prompt: "换色" });
  expect(state.commands[1]?.parameters).not.toHaveProperty("annotations");
  expect(state.errors).toEqual([]);
});

test("画幅操作丢失回执后继续同一任务", async ({ page }) => {
  const state = await prepareImageEditing(page, 600, 740);
  await state.open();
  const editor = page.getByRole("dialog", { name: "图片工作区", exact: true });
  const resize = editor.getByRole("button", { name: "调整大小", exact: true });
  await resize.click();
  state.loseNextResponse();
  await editor.getByRole("menuitem", { name: /宽屏/ }).click();
  await expect(editor.getByRole("alert")).toContainText("暂未收到任务确认");
  await expect(resize).toBeDisabled();
  await page.reload(); await state.open();
  await editor.getByRole("button", { name: "重试原操作" }).click();
  await expect.poll(() => state.commands.length).toBe(2);
  expect(state.commands[1]).toEqual(state.commands[0]);
  expect(state.receipts.size).toBe(1);
  await expect(editor.getByRole("img", { name: "局部编辑新版本", exact: true })).toBeVisible();
  await expectImageFact(editor, "1536 × 864");
});
