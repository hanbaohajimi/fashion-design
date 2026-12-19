import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { canvasAction } from "./canvas-workspace-controls";
import { openCanvasFunction } from "./canvas-function-navigation";
import { canvasCreationDraftSchema, emptyCanvasCreationDraft, type CanvasCreation, type CanvasCreationDraft, type CreateCanvasCreationInput, type UpdateCanvasCreationInput } from "../../packages/shared/src/canvas-creations";
import { elementBox, loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";
import { PROJECT, NOW } from "../visual/fixtures";
import { studioFixture } from "../../apps/web/src/modules/studio/studio-test-fixtures";

test.setTimeout(90_000);
function required<T>(value: T | null | undefined): T { if (value === null || value === undefined) throw new Error("缺少预期测试记录"); return value; }
async function prepare(page: Page, width = 1440, canEdit = true, count = 2) {
  const state = await prepareZhiya(page, { count, canEdit, realClock: true, viewport: { width, height: width < 700 ? 844 : 900 } });
  const items: CanvasCreation[] = [];
  const runs: string[] = [];
  const runKeys: string[] = [];
  const receipts = new Set<string>();
  let completeRuns = false, loseResponse = false;
  let updateGate: Promise<void> | undefined;
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) => {
    const data = studioFixture();
    return route.fulfill({ json: { ...data, capabilities: { ...data.capabilities, edit: canEdit }, assets: [...data.assets, { id: "look-0", url: "/visual-garment.svg", thumbnailUrl: null }, { id: "look-1", url: "/visual-garment.svg", thumbnailUrl: null }] } });
  });
  await page.route(`**/api/projects/${PROJECT}/experiments`, (route) => route.fulfill({ json: [] }));
  await page.route(`**/api/projects/${PROJECT}/canvas/creations**`, async (route) => {
    const url = new URL(route.request().url()); const parts = url.pathname.split("/");
    if (route.request().method() === "GET") return route.fulfill({ json: { items, canEdit } });
    if (route.request().method() === "POST" && parts.at(-1) === "creations") {
      const input = route.request().postDataJSON() as CreateCanvasCreationInput;
      const existing = items.find((item) => item.id === input.id); if (existing) return route.fulfill({ json: existing });
      const item: CanvasCreation = { ...input, revision: 0, projectId: PROJECT, position: input.position ?? null, currentResult: null, currentResultNodeId: null, runs: [], resource: null, removed: false, createdAt: NOW, updatedAt: NOW };
      items.push(item); return route.fulfill({ json: item });
    }
    const id = parts.at(-1) === "runs" ? parts.at(-2) : parts.at(-1);
    const index = items.findIndex((item) => item.id === id); const item = items[index];
    if (!item) return route.fulfill({ status: 404, json: { message: "不存在" } });
    if (route.request().method() === "PATCH") {
      const gate = updateGate; updateGate = undefined; if (gate) await gate;
      const input = route.request().postDataJSON() as UpdateCanvasCreationInput;
      if (input.expectedRevision !== item.revision) return route.fulfill({ status: 409, json: { message: "创作要求已更新" } });
      const adoptedRun = item.runs.find((run) => run.results.some((result) => result.nodeId === input.currentResultNodeId));
      items[index] = { ...item, revision: item.revision + 1, draft: canvasCreationDraftSchema.parse((input.restoreRunDraft ? adoptedRun?.draft : undefined) ?? input.draft ?? item.draft),
        ...(adoptedRun ? { currentResultNodeId: input.currentResultNodeId ?? null, currentResult: adoptedRun.results.find((result) => result.nodeId === input.currentResultNodeId) ?? null } : {}) };
    } else {
      const { mutationId } = route.request().postDataJSON() as { mutationId: string };
      runKeys.push(mutationId);
      if (!receipts.has(mutationId)) {
        receipts.add(mutationId); runs.push(item.id);
        const results = completeRuns ? Array.from({ length: item.draft.parameters.count }, (_, ordinal) => ({ nodeId: `result-${runs.length}-${ordinal}`, assetId: `generated-${runs.length}-${ordinal}`, imageUrl: "/visual-garment.svg", title: `第${runs.length}轮结果${ordinal + 1}`, text: null, width: 768, height: 1024 })) : [];
        Object.assign(state.graph, { revision: state.graph.revision + 1, nodes: [...state.graph.nodes, ...results.map((result) => ({ id: result.nodeId, kind: "asset", type: "candidate", title: result.title, status: "completed", payload: { assetId: result.assetId, imageUrl: result.imageUrl, canvasCreationId: item.id, canvasPlacement: "manual" }, x: 0, y: 0, createdAt: NOW, updatedAt: NOW }))] });
        items[index] = { ...item, currentResult: results[0] ?? null, currentResultNodeId: results[0]?.nodeId ?? null, runs: [{ id: `run-${runs.length}`, creationId: item.id, executionId: null, toolNodeId: null, conversationId: null, status: completeRuns ? "completed" : "queued", draft: structuredClone(item.draft), inputSnapshot: structuredClone(item.draft.inputs), results, error: null, createdAt: NOW }, ...item.runs] };
      }
      if (loseResponse) { loseResponse = false; return route.abort("connectionfailed"); }
    }
    return route.fulfill({ json: items[index] });
  });
  return { ...state, items, runs, runKeys, completeRuns: () => { completeRuns = true; }, loseNextResponse: () => { loseResponse = true; }, holdNextUpdate: () => { let resume!: () => void; updateGate = new Promise<void>((resolve) => { resume = resolve; }); return resume; } };
}
async function selectImage(page: Page) {
  const image = page.getByRole("group", { name: "通勤外套 1", exact: true });
  const box = await image.boundingBox(); if (!box) throw new Error("没有图片");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("region", { name: "图片创作框" })).toBeVisible();
}

function designTarget(module: "text" | "image", draft: CanvasCreationDraft): CanvasCreation {
  return { id: crypto.randomUUID(), projectId: PROJECT, title: module === "text" ? "设计说明" : "外套创作", module, draft,
    position: { x: 0, y: 0 }, revision: 1, currentResult: null, currentResultNodeId: null, runs: [],
    resource: null, removed: false, createdAt: NOW, updatedAt: NOW };
}

async function selectTarget(page: Page, id: string) {
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  const row = objects.locator(`[data-canvas-object-id="shape:creation-${id}"]`);
  await row.getByRole("button", { name: /^选择/ }).click();
  await expect(row).toHaveAttribute("data-selected", "true");
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
}

test("图号跟随素材重排，移除正文引用后须补选才能生成", async ({ page }) => {
  const state = await prepare(page, 1440, true, 3);
  state.setCanvasDocument({ ...state.getCanvasDocument(), bindings: [] });
  const inputs = state.graph.nodes.map((node, i) => ({ id: `ref-${i}`, nodeId: node.id, assetId: String(node.payload.assetId) }));
  const item = designTarget("image", { ...emptyCanvasCreationDraft(), inputs });
  state.items.push(item);
  await loadZhiya(page);
  await page.getByRole("button", { name: "描述画面" }).click();
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("保留");
  await page.getByRole("button", { name: "图2 通勤外套 2", exact: true }).hover();
  await page.getByRole("button", { name: "插入图2引用" }).click();
  await prompt.press("End");
  await prompt.pressSequentially("的领型");
  await page.getByRole("button", { name: "图1 通勤外套 1", exact: true }).hover();
  await page.getByRole("button", { name: "移除图1" }).click();
  await expect(prompt).toHaveValue("保留图1的领型");
  await expect(page.getByRole("button", { name: "图1 通勤外套 2", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存要求" }).click();
  await expect.poll(() => state.items[0]?.draft.promptReferences).toEqual({ 图1: "ref-1" });
  await page.reload();
  await page.getByRole("button", { name: "描述画面" }).click();
  await expect(prompt).toHaveValue("保留图1的领型");
  await page.getByRole("button", { name: "图1 通勤外套 2", exact: true }).hover();
  await page.getByRole("button", { name: "移除图1" }).click();
  await expect(prompt).toHaveValue("保留【待补引用】的领型");
  const generate = page.getByRole("button", { name: "生成", exact: true });
  await expect(generate).toBeDisabled();
  const field = page.getByRole("region", { name: "图片创作框" });
  await expect.poll(async () => {
    const bounds = required(await field.boundingBox()), tool = required(await page.getByRole("button", { name: "选择工具", exact: true }).boundingBox());
    return bounds.y + bounds.height <= tool.y;
  }).toBe(true);
  await mkdir("output/playwright/system-design-fixes", { recursive: true });
  await field.screenshot({ path: "output/playwright/system-design-fixes/reference-repair.png" });
  await page.getByRole("button", { name: "补选引用" }).click();
  await page.getByRole("option", { name: /通勤外套 3/ }).click();
  await expect(prompt).toHaveValue("保留图1的领型");
  await generate.click();
  await expect.poll(() => state.runs.length).toBe(1);
  expect(state.items[0]?.runs[0]?.draft).toMatchObject({ prompt: "保留图1的领型", promptReferences: { 图1: "ref-2" }, inputs: [{ nodeId: "material-2" }] });
});

test("历史采用保留已存和本机草稿，只有显式恢复才替换要求", async ({ page }) => {
  const state = await prepare(page, 1440, true, 0);
  const item = designTarget("text", { ...emptyCanvasCreationDraft(), prompt: "服务端的第三轮", textMode: "ai" });
  const runs: CanvasCreation["runs"] = [2, 1].map(i => ({ id: `run-${i}`, creationId: item.id, executionId: null, toolNodeId: null, conversationId: null, status: "completed",
    draft: { ...item.draft, prompt: `第${i}轮的要求` }, inputSnapshot: [], error: null, createdAt: NOW,
    results: [{ nodeId: `words-${i}`, assetId: null, title: "设计说明", text: `第${i}版正文`, imageUrl: null, width: null, height: null }] }));
  state.items.push({ ...item, runs, currentResult: required(required(runs[0]).results[0]), currentResultNodeId: "words-2" });
  await loadZhiya(page);
  const target = page.getByRole("group", { name: "设计说明", exact: true });
  await expect(target).toBeVisible();
  await selectTarget(page, item.id);
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("保留未提交的铜扣草稿");
  const history = page.getByRole("dialog", { name: "创作历史" });
  await page.getByRole("button", { name: "历史", exact: true }).click();
  const adopt = page.waitForRequest(request => request.method() === "PATCH" && new URL(request.url()).pathname.endsWith(`/canvas/creations/${item.id}`));
  await history.getByRole("button", { name: "采用此结果" }).click();
  expect((await adopt).postDataJSON()).not.toHaveProperty("conversationId");
  await expect.poll(() => state.items[0]?.currentResultNodeId).toBe("words-1");
  await history.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(prompt).toHaveValue("保留未提交的铜扣草稿");
  expect(state.items[0]?.draft.prompt).toBe("服务端的第三轮");
  await page.reload();
  await expect(target).toBeVisible();
  await selectTarget(page, item.id);
  await expect(prompt).toHaveValue("保留未提交的铜扣草稿");
  await page.getByRole("button", { name: "历史", exact: true }).click();
  await history.getByRole("checkbox", { name: /同时恢复/ }).check();
  const resume = state.holdNextUpdate();
  await mkdir("output/playwright/system-design-fixes", { recursive: true });
  await history.screenshot({ path: "output/playwright/system-design-fixes/history-options.png" });
  await history.locator("section").filter({ hasText: "第1轮的要求" }).getByRole("button", { name: "采用并恢复本轮要求" }).click();
  await history.getByRole("button", { name: "关闭", exact: true }).click();
  await prompt.fill("确认恢复后又输入的新要求");
  resume();
  await expect.poll(() => state.items[0]?.draft.prompt).toBe("第1轮的要求");
  await expect(prompt).toHaveValue("确认恢复后又输入的新要求");
  await page.getByRole("button", { name: "历史", exact: true }).click();
  await history.getByRole("checkbox", { name: /同时恢复/ }).check();
  await history.locator("section").filter({ hasText: "第1轮的要求" }).getByRole("button", { name: "采用并恢复本轮要求" }).click();
  await expect(history.getByRole("checkbox", { name: /同时恢复/ })).not.toBeChecked();
  await history.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(prompt).toHaveValue("第1轮的要求");
});

test("选区可单独下载 PNG，范围外的未完成节点不会阻断", async ({ page }) => {
  const state = await prepare(page, 1440, true, 0);
  const text = designTarget("text", { ...emptyCanvasCreationDraft(), textMode: "ai" });
  state.items.push({ ...text, currentResultNodeId: "finished-text", currentResult: {
    nodeId: "finished-text", assetId: null, title: "设计说明", text: "已完成的交付文字", imageUrl: null, width: null, height: null,
  } }, { ...designTarget("image", emptyCanvasCreationDraft()), position: { x: 600, y: 0 } });
  await loadZhiya(page);
  const target = page.getByRole("group", { name: "设计说明", exact: true });
  await expect(target).toBeVisible();
  await selectTarget(page, text.id);
  await openCanvasFunction(page, "导出画布 PNG");
  const options = page.getByRole("dialog", { name: "导出画布 PNG", exact: true });
  await expect(options.getByRole("alert")).toContainText("尚未产生结果");
  await expect(options.getByRole("radio")).toHaveCount(2);
  await expect(options.getByRole("radio", { name: "画框", exact: true })).toHaveCount(0);
  await options.getByRole("radio", { name: "所选对象", exact: true }).click();
  await expect(options.getByRole("status")).toContainText("1 个可见对象");
  await mkdir("output/playwright/system-design-fixes", { recursive: true });
  await options.screenshot({ path: "output/playwright/system-design-fixes/export-所选对象.png" });
  const file = page.waitForEvent("download");
  await options.getByRole("button", { name: "下载 PNG" }).click();
  const data = await readFile(required(await (await file).path()));
  expect(data.subarray(1, 4).toString()).toBe("PNG");
  await expect(page.getByRole("group", { name: "外套创作", exact: true })).toBeAttached();
});

for (const width of [1440, 1280, 390]) test(`${width}px 单一画布、图下创作框与功能目录`, async ({ page }) => {
  const state = await prepare(page, width); await useCanvasPhotograph(page); await loadZhiya(page); await selectImage(page);
  await expect(page.getByRole("toolbar", { name: "常用图片工具" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "抓手工具", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "文本工具", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "固定素材", exact: true })).toHaveCount(0);
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("保留图1版型，将主色改为墨绿");
  const image = page.locator('.tl-shape[data-shape-id="shape:canvas-material-0"]'); const before = await image.boundingBox();
  await page.getByRole("switch", { name: /显示连接关系/ }).click();
  await expect(page.getByRole("switch", { name: /显示连接关系/ })).toHaveAttribute("aria-checked", "false");
  expect(await image.boundingBox()).toEqual(before); await expect(prompt).toHaveValue("保留图1版型，将主色改为墨绿");
  await mkdir("output/unified-canvas", { recursive: true });
  await page.screenshot({ path: `output/unified-canvas/selected-${width}.png` });
  if (process.env.CANVAS_CLIP_AUDIT_SCRIPT) {
    const audit = await readFile(process.env.CANVAS_CLIP_AUDIT_SCRIPT, "utf8");
    const result = await page.evaluate(`(${audit})({ root: '[aria-label="无限白板"]', max: 200, hover: true })`) as { cut: number; issues: { el: string; level: string }[] };
    const controls = result.issues.filter((issue) => issue.level === "cut" && /composer|imageToolbar/u.test(issue.el));
    await writeFile(`output/unified-canvas/clip-audit-${width}.json`, JSON.stringify({ ...result, controls }, null, 2));
    expect(controls).toEqual([]);
  }
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "全部功能模块", exact: true }); await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /系列工作台/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /时尚趋势/ })).toHaveCount(0);
  await page.screenshot({ path: `output/unified-canvas/catalog-${width}.png` });
  await dialog.getByRole("button", { name: "关闭全部功能" }).click();
  await expect(prompt).toHaveValue("保留图1版型，将主色改为墨绿");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(state.runs).toEqual([]); expect(state.errors).toEqual([]);
});

test("图片创作框避让浮动助手，收起助手后恢复原宽并保留草稿", async ({ page }, testInfo) => {
  const state = await prepare(page, 1440, true, 1);
  await loadZhiya(page);
  await openZhiya(page);
  const assistant = page.locator('dialog[data-floating="true"][open]');
  const image = page.getByRole("group", { name: "通勤外套 1", exact: true });
  const before = await elementBox(image);
  await selectImage(page);
  const composer = page.getByRole("region", { name: "图片创作框", exact: true });
  const prompt = composer.getByRole("textbox", { name: "本次创作要求", exact: true });
  await prompt.fill("把袖口改成深蓝色");
  const submit = composer.getByRole("button", { name: "生成", exact: true });
  const expectClear = async () => {
    await expect.poll(async () => {
      const panel = await elementBox(composer);
      return Math.round((await elementBox(assistant)).x - panel.x - panel.width);
    }).toBeGreaterThanOrEqual(16);
    await submit.click({ trial: true });
  };
  await expectClear();
  const artwork = await elementBox(image);
  const panel = await elementBox(composer);
  expect(artwork.x + artwork.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
  expect(panel.x + panel.width / 2).toBeCloseTo(artwork.x + artwork.width / 2, 0);
  expect(panel.y - artwork.y - artwork.height).toBeCloseTo(16, 0);
  await page.screenshot({ path: testInfo.outputPath("image-composer-with-assistant.png") });
  await composer.getByRole("button", { name: "展开创作框" }).click();
  await expectClear();
  await composer.getByRole("button", { name: "收起创作框" }).click();
  await expectClear();
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect.poll(async () => (await elementBox(composer)).width).toBe(660);
  await openZhiya(page);
  await expectClear();
  const header = assistant.locator('header[aria-label="移动设计助手"]');
  await header.focus();
  await header.press("ArrowLeft");
  await header.press("Enter");
  await expectClear();
  for (const width of [1280, 1024, 900, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const box = await elementBox(image);
      return Math.abs(box.x + box.width / 2 - (await elementBox(page.getByLabel("无限白板", { exact: true }))).width / 2);
    }).toBeLessThan(3);
    await expect.poll(async () => {
      const control = await elementBox(submit);
      return (await elementBox(assistant)).x - control.x - control.width;
    }).toBeGreaterThanOrEqual(16);
    await submit.click({ trial: true });
    expect((await elementBox(submit)).width).toBe(38);
    await composer.getByRole("button", { name: "展开创作框" }).click({ trial: true });
    await composer.getByRole("button", { name: "生成参数" }).click();
    const settings = await elementBox(composer.getByRole("group", { name: "生成参数" }));
    expect(settings.x + settings.width).toBeLessThanOrEqual((await elementBox(assistant)).x);
    await page.keyboard.press("Escape");
    await page.screenshot({ path: testInfo.outputPath(`image-composer-with-assistant-${width}.png`) });
  }
  await expect(prompt).toHaveValue("把袖口改成深蓝色");
  expect(state.runs).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("图片创作框在拖动、平移和缩放时跟随图片并可移出可视区", async ({ page }, testInfo) => {
  const state = await prepare(page, 1440, true, 1);
  await useCanvasPhotograph(page);
  await loadZhiya(page);
  await selectImage(page);
  const image = page.getByRole("group", { name: "通勤外套 1", exact: true });
  const composer = page.getByRole("region", { name: "图片创作框", exact: true });
  const prompt = composer.getByRole("textbox", { name: "本次创作要求", exact: true });
  await prompt.fill("保留移动前的修改要求");

  const expectAttached = async () => {
    await expect.poll(async () => {
      const artwork = await image.boundingBox();
      const panel = await composer.boundingBox();
      if (!artwork || !panel) return null;
      return {
        centerOffset: Math.round(Math.abs(panel.x + panel.width / 2 - artwork.x - artwork.width / 2)),
        gap: Math.round(panel.y - artwork.y - artwork.height),
      };
    }).toEqual({ centerOffset: 0, gap: 16 });
  };
  await expectAttached();
  const instance = required(await composer.elementHandle());
  const start = required(await image.boundingBox());
  const canvas = required(await page.getByLabel("无限白板", { exact: true }).boundingBox());
  const edge = { x: canvas.x + canvas.width - 100, y: canvas.y + canvas.height - start.height / 2 + 20 };

  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x, edge.y - 115, { steps: 12 });
  await expect.poll(async () => required(await image.boundingBox()).x).toBeGreaterThan(start.x + 100);
  await expectAttached();
  await expect(composer).toBeInViewport();
  const partial = required(await composer.boundingBox());
  expect(partial.y + partial.height).toBeGreaterThan(canvas.y + canvas.height);
  await page.screenshot({ path: testInfo.outputPath("image-composer-at-edge.png") });

  await page.mouse.move(edge.x, edge.y, { steps: 6 });
  await page.mouse.up();
  await expectAttached();
  await expect(composer).not.toBeInViewport();

  await page.keyboard.down("Space");
  await page.mouse.move(canvas.x + canvas.width * 0.65, canvas.y + canvas.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.17, { steps: 12 });
  await expect(composer).toBeInViewport();
  await expectAttached();
  await page.mouse.up();
  await page.keyboard.up("Space");

  const beforeZoom = required(await image.boundingBox()).width;
  await canvasAction(page, "缩小画布");
  await expect.poll(async () => required(await image.boundingBox()).width).toBeLessThan(beforeZoom);
  await expectAttached();
  await expect(prompt).toHaveValue("保留移动前的修改要求");
  expect(await instance.evaluate(element => element.isConnected)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("image-composer-after-pan-and-zoom.png") });
  expect(state.runs).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("空创作节点不执行，中文组合输入和快速连续提交只产生一次请求", async ({ page }) => {
  const state = await prepare(page); await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  await expect.poll(() => state.items.length).toBe(1); expect(state.runs).toEqual([]);
  const prompt = page.getByRole("textbox", { name: "本次创作要求" }); await expect(prompt).toBeVisible();
  const empty = page.locator(`[data-creation-id="${state.items[0]?.id}"]`);
  const emptyBox = required(await empty.boundingBox()); expect(emptyBox.width / emptyBox.height).toBeCloseTo(16 / 9, 2);
  await expect(page.getByRole("toolbar", { name: "常用图片工具" })).toHaveCount(0);
  await page.screenshot({ path: "output/add-nodes/empty-image-1440.png", animations: "disabled" });
  await empty.getByRole("button", { name: "描述画面", exact: true }).click();
  await expect(prompt).toBeFocused();
  await empty.getByRole("button", { name: "选择画布参考", exact: true }).click();
  await expect(page.getByRole("listbox", { name: "可引用素材" })).toBeVisible();
  await page.getByRole("button", { name: "关闭素材选择" }).click();
  await prompt.fill("生成一件棉质通勤外套");
  await prompt.dispatchEvent("compositionstart"); await prompt.press("Control+Enter");
  expect(state.runs).toEqual([]); await prompt.dispatchEvent("compositionend"); await prompt.press("Control+Enter"); expect(state.runs).toEqual([]);
  await prompt.press("ArrowLeft");
  await page.getByRole("button", { name: "生成", exact: true }).click();
  await expect.poll(() => state.runs.length).toBe(1);
  await expect(page.locator(`[data-creation-id="${state.items[0]?.id}"]`)).toBeVisible();
  expect(state.items[0]?.draft.parameters).toEqual({ ...emptyCanvasCreationDraft().parameters, width: 1536, height: 864 });
  expect(state.errors).toEqual([]);
});

test("直接修改选中的成品图，重新生成沿用原目标和要求", async ({ page }) => {
  const state = await prepare(page); state.completeRuns(); await useCanvasPhotograph(page); await loadZhiya(page); await selectImage(page);
  const createdConversations: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/agent-conversations")) createdConversations.push(request.url());
  });
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("生成藏蓝色立领夹克");
  const run = page.waitForRequest(request => request.method() === "POST" && /\/canvas\/creations\/[^/]+\/runs$/u.test(new URL(request.url()).pathname));
  await page.getByRole("button", { name: "生成", exact: true }).click();
  expect((await run).postDataJSON()).not.toHaveProperty("conversationId");
  await expect.poll(() => state.runs.length).toBe(1);
  expect(createdConversations).toEqual([]);
  const id = required(state.items[0]).id, first = required(required(state.items[0]).currentResult);
  const initialDraft = structuredClone(required(state.items[0]).draft);
  const shape = page.locator(`[data-creation-id="${id}"]`); const position = required(state.items[0]).position;
  await expect(shape).toBeVisible();
  await expect(page.getByText("新的设计方案已到达", { exact: true })).toHaveCount(0);
  await expect(prompt).toHaveValue("");
  await page.getByRole("button", { name: "重新生成", exact: true }).click();
  await expect.poll(() => state.runs.length).toBe(2); expect(state.items).toHaveLength(1); expect(required(state.items[0]).position).toEqual(position);
  expect(state.items[0]?.runs[0]?.draft).toEqual(initialDraft);
  const current = required(state.items[0]).currentResultNodeId;
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeEnabled();
  await prompt.fill("只用于第二张成品图的修改要求");
  await openCanvasFunction(page, "创作历史");
  const history = page.getByRole("dialog", { name: "创作历史", exact: true });
  await expect(history.getByRole("heading", { name: /的历史$/ })).toBeVisible();
  await page.screenshot({ path: "output/unified-canvas/history-initial-1440.png" });
  await history.getByRole("img", { name: first.title, exact: true }).click();
  await expect(page.getByRole("dialog", { name: "图片预览", exact: true })).toBeVisible(); expect(required(state.items[0]).currentResultNodeId).toBe(current);
  await page.getByRole("button", { name: "关闭预览" }).click();
  await history.getByRole("button", { name: "采用此结果", exact: true }).click();
  await expect.poll(() => required(state.items[0]).currentResultNodeId).toBe(first.nodeId);
  await page.screenshot({ path: "output/unified-canvas/history-1440.png" });
  await history.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(prompt).toHaveValue("");
  await expect(page.getByRole("button", { name: "基于此图继续", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "更多图片操作", exact: true })).toHaveCount(0);

  const submit = await page.getByRole("button", { name: "重新生成", exact: true }).elementHandle();
  await prompt.fill("保留领口和颜色，把袖口再收窄一点");
  await expect(page.getByRole("button", { name: "修改图片", exact: true })).toBeEnabled();
  expect(await submit?.getAttribute("aria-label")).toBe("修改图片");
  await page.screenshot({ path: "output/unified-canvas/result-edit-1440.png" });
  expect(state.runs).toHaveLength(2);
  state.loseNextResponse();
  await prompt.press("Control+Enter");
  const confirm = page.getByRole("button", { name: "确认上次提交", exact: true });
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect.poll(() => state.runKeys.length).toBe(4);
  await expect.poll(() => state.runs.length).toBe(3);
  expect(state.runKeys[3]).toBe(state.runKeys[2]);
  expect(state.items).toHaveLength(2);
  const edit = required(state.items[1]);
  const [base] = edit.runs[0]?.inputSnapshot ?? [];
  expect(edit.runs[0]?.draft.prompt).toBe("保留领口和颜色，把袖口再收窄一点");
  expect(edit.runs[0]?.draft.basedOnInputId).toBe(base?.id);
  expect(base).toMatchObject({ creationId: id, nodeId: first.nodeId, assetId: first.assetId });
  expect(state.runs).toEqual([id, id, edit.id]);
  expect(state.items[0]?.draft).toEqual(initialDraft);
  await expect(page.locator(`[data-creation-id="${edit.id}"][data-canvas-node-id="${edit.currentResultNodeId}"]`)).toBeVisible();
  await expect(page.getByText("新的设计方案已到达", { exact: true })).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("390px 横向空图片节点自动打开创作框，推荐入口只准备草稿", async ({ page }) => {
  const state = await prepare(page, 390); await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  await expect.poll(() => state.items.length).toBe(1);
  const node = page.locator(`[data-creation-id="${state.items[0]?.id}"]`);
  const box = required(await node.boundingBox()); expect(box.width / box.height).toBeCloseTo(16 / 9, 2);
  await node.getByRole("button", { name: "描述画面", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "本次创作要求" })).toBeFocused();
  await expect(page.getByRole("button", { name: "生成", exact: true })).toBeInViewport();
  await page.screenshot({ path: "output/add-nodes/empty-image-390.png", animations: "disabled" });
  expect(state.runs).toEqual([]); expect(state.errors).toEqual([]);
});

test("创作副本同步同一目标，点击副本仍选中当前摆放", async ({ page }) => {
  const state = await prepare(page, 1440, true, 0);
  await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  await expect.poll(() => state.items.length).toBe(1);
  const item = required(state.items[0]);
  const originalId = `shape:creation-${item.id}`;
  await canvasAction(page, "复制所选对象");
  const copies = page.locator('.tl-shape[data-shape-type="fashion-creation"]');
  await expect(copies).toHaveCount(2);
  const copy = page.locator(`.tl-shape[data-shape-type="fashion-creation"]:not([data-shape-id="${originalId}"])`);
  await copy.getByRole("button", { name: "描述画面", exact: true }).click();
  await expect(copy.locator("[data-selected]")).toHaveAttribute("data-selected", "true");
  state.items[0] = { ...item, title: "副本共用的新标题", revision: item.revision + 1 };
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-creations:refresh")));
  await expect(page.getByRole("group", { name: "副本共用的新标题", exact: true })).toHaveCount(2);
});

test("受理前的生成冲突保留输入，核对后可重新生成", async ({ page }) => {
  const state = await prepare(page, 1440, true, 0);
  await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("我的短款外套要求");
  let declinedId: string | undefined;
  await page.route("**/canvas/creations/*/runs", route => {
    const item = required(state.items[0]);
    declinedId = (route.request().postDataJSON() as { mutationId: string }).mutationId;
    state.items[0] = { ...item, revision: item.revision + 1, draft: { ...item.draft, prompt: "另一个窗口的要求" } };
    return route.fulfill({ status: 409, json: { code: "CANVAS_CREATION_RUN_NOT_ACCEPTED", message: "创作要求已变化，请重新核对后生成" } });
  }, { times: 1 });
  const submit = page.getByRole("button", { name: "生成", exact: true });
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: "请重新核对后生成" }).first()).toBeVisible();
  await expect(prompt).toHaveValue("我的短款外套要求");
  await expect(page.getByRole("button", { name: "确认上次提交" })).toHaveCount(0);
  await submit.click();
  await expect.poll(() => state.runs.length).toBe(1);
  expect(state.runKeys[0]).not.toBe(declinedId);
  expect(state.items[0]?.runs[0]?.draft.prompt).toBe("我的短款外套要求");
});

test("未知生成回执复用原编号，后来输入的要求在刷新后保留", async ({ page }) => {
  const state = await prepare(page); state.completeRuns(); state.loseNextResponse(); await loadZhiya(page); await selectImage(page);
  await page.getByRole("textbox", { name: "本次创作要求" }).fill("第一轮要求");
  await page.getByRole("button", { name: "生成", exact: true }).click();
  const confirm = page.getByRole("button", { name: "确认上次提交", exact: true }); await expect(confirm).toBeVisible();
  await page.getByRole("textbox", { name: "本次创作要求" }).fill("尚未提交的下一轮要求");
  await confirm.click(); await expect.poll(() => state.runKeys.length).toBe(2);
  expect(state.runKeys[0]).toBe(state.runKeys[1]); expect(state.runs).toHaveLength(1);
  await expect(page.getByRole("textbox", { name: "本次创作要求" })).toHaveValue("尚未提交的下一轮要求");
  await page.reload(); await expect(page.getByRole("textbox", { name: "本次创作要求" })).toHaveValue("尚未提交的下一轮要求");
  expect(state.runs).toHaveLength(1); expect(state.errors).toEqual([]);
});

test("端口连接只修改真实输入，隐藏关系不改变连接或素材位置", async ({ page }) => {
  const state = await prepare(page); await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  await expect.poll(() => state.items.length).toBe(1);
  await canvasAction(page, "查看全图");
  await selectImage(page);
  await page.getByRole("button", { name: "从此素材连接", exact: true }).first().press("Enter");
  const resume = state.holdNextUpdate();
  await page.getByRole("button", { name: "连接到图片创作", exact: true }).click();
  const target = page.locator(`[data-creation-id="${required(state.items[0]).id}"]`);
  const targetBox = required(await target.boundingBox());
  await page.mouse.click(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  await prompt.fill("连线保存期间继续输入的要求");
  resume();
  await expect.poll(() => state.items[0]?.draft.inputs.length).toBe(1);
  await expect(prompt).toHaveValue("连线保存期间继续输入的要求");
  expect(state.items[0]?.draft.inputs[0]?.nodeId).toBe("material-0"); expect(state.runs).toEqual([]);
  const snapshot = structuredClone(required(state.items[0]).draft);
  await page.getByRole("switch", { name: /显示连接关系/ }).click();
  expect(required(state.items[0]).draft).toEqual(snapshot); await expect(page.getByRole("button", { name: "从此素材连接" })).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("服务端拒绝连线后撤回引用，保留等待期间的要求并允许重新连接", async ({ page }) => {
  const state = await prepare(page);
  await loadZhiya(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: /图片创作/ }).click();
  await expect.poll(() => state.items.length).toBe(1);
  await canvasAction(page, "查看全图");
  const item = required(state.items[0]);
  let rejectConnection!: () => void;
  const gate = new Promise<void>(resolve => { rejectConnection = resolve; });
  await page.route(`**/api/projects/${PROJECT}/canvas/creations/${item.id}`, async route => {
    await gate;
    await route.fulfill({ status: 400, json: { message: "该连接会形成循环" } });
  }, { times: 1 });
  const connect = async () => {
    await selectImage(page);
    await page.getByRole("button", { name: "从此素材连接", exact: true }).first().press("Enter");
    await page.getByRole("button", { name: "连接到图片创作", exact: true }).click();
  };
  await connect();
  const box = required(await page.locator(`[data-creation-id="${item.id}"]`).boundingBox());
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const prompt = page.getByRole("textbox", { name: "本次创作要求" });
  const reference = page.getByRole("button", { name: "图1 通勤外套 1", exact: true });
  await expect(reference).toBeVisible();
  await prompt.fill("沿用图1的袖口");
  rejectConnection();
  await expect(prompt).toHaveValue("沿用【待补引用】的袖口");
  await expect(reference).toHaveCount(0);
  expect(state.items[0]?.draft.inputs).toHaveLength(0);
  await connect();
  await expect.poll(() => state.items[0]?.draft.inputs.map(input => input.nodeId)).toEqual(["material-0"]);
  expect(state.items[0]?.draft.prompt).toBe("沿用【待补引用】的袖口");
  expect(state.runs).toEqual([]);
});

for (const width of [1440, 390]) test(`${width}px 图片创作引用当前图片并等待设计要求`, async ({ page }) => {
  const state = await prepare(page, width);
  await loadZhiya(page);
  await selectImage(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  await page.getByRole("dialog", { name: "全部功能模块" }).getByRole("button", { name: "图片创作", exact: true }).click();
  await expect.poll(() => state.items.length).toBe(1);
  const draft = required(state.items[0]).draft;
  expect(draft.inputs[0]?.nodeId).toBe("material-0");
  expect(draft.basedOnInputId).toBe(draft.inputs[0]?.id);
  expect(draft.prompt).toBe("");
  expect(state.runs).toEqual([]);
  expect(state.errors).toEqual([]);
});
