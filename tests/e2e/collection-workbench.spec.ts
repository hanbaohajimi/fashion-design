import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { elementBox, prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { workspaceFixture } from "../visual/workspace-fixture";
import { NOW, PROJECT } from "../visual/fixtures";
import { chooseValue, valueControl } from "./choice-control";
import { emptyCanvasCreationDraft, type CanvasCreation } from "../../packages/shared/src/canvas-creations";
import { prepareNodeEntry } from "./node-entry-fixture";

const output = "output/collection-workbench";
async function setup(page: Page, width = 1440) {
  const state = await prepareZhiya(page, {
    count: 1,
    realClock: true,
    viewport: { width, height: width < 768 ? 844 : 900 },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await useCanvasPhotograph(page);
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    route.fulfill({ json: data }),
  );
  const collections = await seedCollectionWorkbench(page, PROJECT, data);
  await mkdir(output, { recursive: true });
  return {
    ...state,
    data,
    collections,
  };
}

test("选中已有系列结果可在图下修改并生成新节点", async ({ page }) => {
  const state = await prepareNodeEntry(page);
  state.setCanvasDocument({ ...state.getCanvasDocument(), bindings: [] });
  const id = "collection-creation";
  const runId = "collection-run";
  const title = "系列企划｜通勤配色";
  const draft = emptyCanvasCreationDraft();
  const result = {
    nodeId: "material-0",
    assetId: "look-0",
    title,
    imageUrl: "/visual-garment.svg",
    text: null,
    width: 1536,
    height: 1024,
  };
  // The creations API reads the result name and dimensions from its workflow node.
  const artwork = state.graph.nodes.find(node => node.id === result.nodeId);
  if (!artwork) throw new Error("缺少系列结果节点");
  Object.assign(artwork, {
    title: result.title,
    payload: {
      assetId: result.assetId,
      imageUrl: result.imageUrl,
      width: result.width,
      height: result.height,
      canvasCreationId: id,
      canvasCreationRunId: runId,
      canvasPlacement: "manual",
    },
  });
  const item: CanvasCreation = {
    id,
    projectId: PROJECT,
    title,
    module: "collections",
    draft,
    revision: 1,
    position: null,
    currentResult: result,
    currentResultNodeId: result.nodeId,
    resource: { kind: "collection", id: "collection-1" },
    runs: [{
      id: runId,
      creationId: id,
      executionId: null,
      toolNodeId: null,
      conversationId: null,
      status: "completed",
      draft,
      inputSnapshot: [],
      results: [result],
      error: null,
      createdAt: NOW,
    }],
    removed: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.items.push(structuredClone(item));
  await loadZhiya(page);
  const node = page.getByRole("group", { name: title, exact: true });
  const image = node.getByRole("img", { name: title, exact: true });
  await expect(image).toBeVisible();
  const { x, y, width, height } = await elementBox(image);
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(node.locator('[data-selected="true"]')).toBeVisible();
  await expect(image).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "打开工作界面", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看成果", exact: true })).toHaveCount(0);

  const composer = page.getByRole("region", { name: "图片创作框", exact: true });
  await expect(composer.getByRole("button", { name: `图1 原图 ${title}`, exact: true })).toBeVisible();
  await expect(composer.getByRole("button", { name: "生成参数", exact: true })).toContainText("1536×1024");
  await expect.poll(async () => {
    const currentImage = await elementBox(image);
    return (await elementBox(composer)).y - currentImage.y - currentImage.height;
  }).toBeGreaterThanOrEqual(0);
  const submit = composer.getByRole("button", { name: "修改图片", exact: true });
  await expect(submit).toBeDisabled();
  expect(state.imageCalls()).toBe(0);

  const prompt = "把短风衣改成炭灰色，保留半裙和面料";
  await composer.getByRole("textbox", { name: "本次创作要求" }).fill(prompt);
  await submit.click();
  await expect.poll(() => state.items.length).toBe(2);
  await expect.poll(() => state.imageCalls()).toBe(1);
  const edit = state.items[1];
  expect(edit?.module).toBe("image");
  expect(edit?.runs[0]?.draft).toMatchObject({
    prompt,
    basedOnInputId: result.nodeId,
    inputs: [{ id: result.nodeId, nodeId: result.nodeId, assetId: result.assetId, creationId: id }],
    parameters: { width: result.width, height: result.height },
  });
  expect(state.items[0]).toEqual(item);
  await expect(page.getByRole("img", { name: "图片修改", exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

for (const width of [1440, 832]) {
  test(`${width}px 系列工作台只有设计方向和系列扩展，重开保留当前系列和分区`, async ({ page }) => {
    const state = await setup(page, width);
    await loadZhiya(page);
    await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
    const catalog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
    await expect(catalog.getByRole("button", { name: "系列规划", exact: true })).toHaveCount(0);
    await expect(catalog.getByRole("button", { name: "款式档案", exact: true })).toHaveCount(0);
    await expect(catalog.getByRole("button", { name: "商品展示", exact: true })).toHaveCount(0);
    await catalog.getByRole("searchbox", { name: "搜索功能" }).fill("系列规划");
    await catalog.getByRole("button", { name: "系列工作台", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
    const tabs = dialog.getByRole("tablist", { name: "系列工作区" });
    const direction = tabs.getByRole("tab", { name: "设计方向", exact: true });
    const looks = tabs.getByRole("tab", { name: "系列扩展", exact: true });
    const title = dialog.getByRole("heading", { name: "城市漫步 · 秋冬", exact: true });
    await expect(tabs.getByRole("tab")).toHaveText(["设计方向", "系列扩展"]);
    await expect(direction).toHaveAttribute("aria-selected", "true");
    await expect(title).toBeVisible();
    await page.screenshot({ path: `${output}/direction-${width}.png`, animations: "disabled" });

    await looks.click();
    await expect(title).toBeVisible();
    await expect(dialog.getByRole("button", { name: "生成", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "导出 PDF", exact: true })).toBeVisible();
    await page.screenshot({ path: `${output}/looks-${width}.png`, animations: "disabled" });

    await dialog.getByRole("button", { name: "返回画布", exact: true }).click();
    await expect(dialog).toBeHidden();
    await openCanvasFunction(page, "系列工作台");
    await expect(looks).toHaveAttribute("aria-selected", "true");
    await expect(title).toBeVisible();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
    expect(state.mutations).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test("第十三个面料关键词完整留在字段中，修正后才保存十二项", async ({ page }) => {
  const state = await setup(page);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  const field = dialog.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
  const terms = Array.from({ length: 13 }, (_, index) => `面料样本${index + 1}`);
  await field.fill(terms.join("，"));
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("status").filter({ hasText: /^保存失败$/u })).toBeVisible();
  await expect(field).toHaveValue(terms.join("，"));
  expect(state.collections.writes).toHaveLength(0);
  const corrected = terms.slice(0, 12);
  await field.fill(corrected.join("，"));
  await expect.poll(() => state.collections.writes.length).toBe(1);
  expect(state.collections.writes[0]?.body.fabrics).toEqual(corrected);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
});

test("系列交付先保存设计方向，下载失败保留现场且失效后可重新导出", async ({ page }) => {
  await setup(page);
  let saveBlocked = true;
  let palette = "藏蓝";
  const submitted: { palette: string; key: string | undefined }[] = [];
  let downloadMode: "offline" | "ready" | "missing" = "offline";
  await page.route("**/api/collections/*/dna", route => {
    if (saveBlocked) return route.fulfill({ status: 503, json: { message: "系列色板尚未保存" } });
    const body = route.request().postDataJSON();
    palette = body.palette[0].name;
    return route.fulfill({ json: { ...body, extractionStatus: "ready", updatedAt: new Date().toISOString() } });
  });
  await page.route("**/api/exports/capabilities", route => route.fulfill({ json: { downloadLinkHours: 24 } }));
  await page.route("**/api/exports?**", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/exports", route => {
    submitted.push({ palette, key: route.request().headers()["idempotency-key"] });
    return route.fulfill({ json: { id: `delivery-${submitted.length}`, status: "succeeded", format: "pdf",
      quality: "standard", aspect: "original", fileName: "春季提案.pdf", sizeBytes: 20480,
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString() } });
  });
  await page.route("**/api/exports/*/download", route => {
    if (downloadMode === "offline") return route.fulfill({ status: 503, json: { code: "EXPORT_STORAGE_UNAVAILABLE", message: "文件暂时无法读取" } });
    if (downloadMode === "missing") return route.fulfill({ status: 410, json: { code: "EXPORT_FILE_UNAVAILABLE", message: "文件已失效" } });
    return route.fulfill({ json: { url: "/fixture-lookbook.pdf" } });
  });
  await page.route("**/fixture-lookbook.pdf", route => route.fulfill({
    contentType: "application/pdf", headers: { "Content-Disposition": 'attachment; filename="lookbook.pdf"' },
    body: "%PDF-1.4\n% download handoff fixture\n%%EOF",
  }));
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const workbench = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await workbench.getByRole("textbox", { name: "颜色 1 名称" }).fill("雾青");
  await workbench.getByRole("button", { name: "导出 PDF", exact: true }).click();
  const start = page.getByRole("button", { name: "开始导出", exact: true });
  await start.click();
  await expect(page.getByRole("alert").filter({ hasText: "系列色板尚未保存" })).toBeVisible();
  expect(submitted).toHaveLength(0);
  saveBlocked = false;
  await start.click();
  const download = page.getByRole("button", { name: "下载 PDF", exact: true });
  await expect(download).toBeVisible();
  await page.screenshot({ path: `${output}/lookbook-delivery-1440.png`, animations: "disabled" });
  await download.click();
  await expect(page.getByRole("alert").filter({ hasText: "文件暂时无法读取" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  expect(submitted.map(item => item.palette)).toEqual(["雾青"]);
  downloadMode = "ready";
  const received = page.waitForEvent("download");
  await page.getByRole("button", { name: "重试下载" }).click();
  expect((await received).suggestedFilename()).toMatch(/\.pdf$/);
  await expect(page.getByText("已交给浏览器下载", { exact: true })).toBeVisible();
  downloadMode = "missing";
  await download.click();
  await expect(page.getByText("交付文件已失效", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重新导出", exact: true }).click();
  await expect(download).toBeVisible();
  expect(submitted).toHaveLength(2);
  expect(submitted[0]?.key).toBeTruthy();
  expect(submitted[1]?.key).not.toBe(submitted[0]?.key);
});

test("扩展款回执丢失后复用原请求，进度断线后只刷新已受理任务", async ({ page }) => {
  await setup(page);
  const submissions: { key: string | undefined; slot: string }[] = [];
  let complete = false;
  await page.route("**/api/collections/*/looks", async (route) => {
    submissions.push({
      key: route.request().headers()["idempotency-key"],
      slot: route.request().postDataJSON().slotKey,
    });
    if (submissions.length === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 202, json: { task_id: "look-recovery" } });
  });
  await page.route("**/api/generations/look-recovery", (route) =>
    complete
      ? route.fulfill({ json: {
        id: "look-recovery", status: "succeeded", taskType: "i2i",
        request: { projectId: PROJECT, taskType: "i2i", width: 768, height: 1024, prompt: "扩展款" },
        output: null, error: null, createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:01Z",
      } })
      : route.fulfill({ status: 503, json: { message: "任务服务重连中" } }));
  await page.route("**/api/collections/*/consistency?view=looks", (route) => complete
    ? route.fulfill({ json: { referenceLabel: "参考相似度", similarities: [], looks: [{
      assetId: "recovered-look", analysisStatus: "pending", isHero: false, ordinal: 1,
      garmentType: { code: "jacket", label: "恢复的夹克" }, slotKey: submissions[0]?.slot,
      url: "/visual-garment.svg", thumbnailUrl: null, variationAxis: "garmentType",
      warningIgnored: false, similarityScore: null,
    }] } }) : route.fallback());

  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await dialog.getByRole("tab", { name: "系列扩展", exact: true }).click();
  await dialog.getByRole("button", { name: "生成", exact: true }).click();
  await dialog.getByRole("button", { name: "重试提交", exact: true }).click();
  await expect(dialog.getByText(/扩展款任务已受理/)).toBeVisible();
  expect(submissions).toHaveLength(2);
  expect(submissions[0]?.key).toBeTruthy();
  expect(submissions[1]).toEqual(submissions[0]);
  complete = true;
  await dialog.getByRole("button", { name: "刷新生成结果" }).click();
  await expect(dialog.getByRole("img", { name: "恢复的夹克" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "生成", exact: true })).toBeEnabled();
  expect(submissions).toHaveLength(2);
});

test("重新打开系列时自动读取已受理的非默认扩展款，不查询项目历史或再次生图", async ({ page }) => {
  await setup(page);
  let detailReads = 0, submitted = 0, unrelatedReads = 0;
  let finished = false;
  let slot: string | undefined;
  await page.route("**/api/generations?**", route => {
    unrelatedReads++;
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.route("**/api/generations/*/events", route => {
    unrelatedReads++;
    return route.abort();
  });
  await page.route("**/api/collections/*/looks", route => {
    submitted++;
    const body = route.request().postDataJSON();
    expect(body.garmentType).toEqual({ code: "vest", label: "背心" });
    slot = body.slotKey;
    return route.fulfill({ status: 202, json: { task_id: "persisted-vest" } });
  });
  await page.route("**/api/generations/persisted-vest", route => {
    detailReads++;
    return route.fulfill({ json: {
      id: "persisted-vest", status: finished ? "succeeded" : "running", taskType: "i2i", error: null, output: null,
      request: { projectId: PROJECT, taskType: "i2i", width: 768, height: 1024, prompt: "背心" },
      createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:01Z",
    } });
  });
  await page.route("**/api/collections/*/consistency?view=looks", route => finished
    ? route.fulfill({ json: { referenceLabel: "参考相似度", looks: [{
      assetId: "restored-vest", analysisStatus: "ready", isHero: false, ordinal: 2,
      garmentType: { code: "vest", label: "已恢复的背心" }, slotKey: slot,
      url: "/visual-garment.svg", thumbnailUrl: null, variationAxis: "garmentType", warningIgnored: false, similarityScore: 0.61,
    }] } }) : route.fallback());

  const open = async () => {
    await openCanvasFunction(page, "系列工作台");
    await page.getByRole("tab", { name: "系列扩展", exact: true }).click();
  };
  await loadZhiya(page);
  await open();
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await chooseValue(valueControl(dialog, "服装类型"), "vest");
  await dialog.getByRole("button", { name: "生成", exact: true }).click();
  await expect.poll(() => detailReads).toBeGreaterThan(0);
  await page.reload();
  const beforeReopen = detailReads;
  finished = true;
  await open();
  await expect(dialog.getByRole("img", { name: "已恢复的背心", exact: true })).toBeVisible();
  await expect.poll(() => detailReads).toBeGreaterThan(beforeReopen);
  expect(submitted).toBe(1);
  expect(unrelatedReads).toBe(0);
});

test("切换系列后在同一工作台显示所选系列的设计方向", async ({ page }) => {
  const state = await setup(page);
  state.data.collections.push({ id: "collection-2", name: "海岸系列" });
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(dialog.getByRole("heading", { name: "城市漫步 · 秋冬", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "切换系列", exact: true }).click();
  await dialog.getByRole("button", { name: "海岸系列", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "海岸系列", exact: true })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "设计方向", exact: true })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "切换系列", exact: true }).click();
  await dialog.getByRole("button", { name: "城市漫步 · 秋冬", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "城市漫步 · 秋冬", exact: true })).toBeVisible();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});
test("旧规划链接打开设计方向并保留只读权限", async ({ page }) => {
  const state = await setup(page);
  state.data.capabilities.edit = false;
  state.data.role = "VIEWER";
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const tabs = page.getByRole("tablist", { name: "系列工作区" });
  await expect(tabs.getByRole("tab")).toHaveText(["设计方向", "系列扩展"]);
  await expect(tabs.getByRole("tab", { name: "设计方向", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: /面料关键词/ })).toBeDisabled();
  await tabs.getByRole("tab", { name: "系列扩展", exact: true }).click();
  await expect(page.getByRole("button", { name: "生成", exact: true })).toBeDisabled();
  await expect(page).toHaveURL(/tab=planning/);
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("空系列可从已有核心图创建并进入设计方向", async ({ page }) => {
  const state = await setup(page);
  state.data.collections = [];
  state.data.slots = [];
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(dialog.getByRole("button", { name: "选择本机图片" })).toBeVisible();
  await dialog.getByRole("button", { name: "建立系列", exact: true }).click();
  await expect(dialog.getByRole("tab", { name: "设计方向", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(state.collections.writes).toEqual([
    { path: "/api/collections", body: { heroAssetId: "asset-front", projectId: PROJECT } },
  ]);
  expect(state.errors).toEqual([]);
});
