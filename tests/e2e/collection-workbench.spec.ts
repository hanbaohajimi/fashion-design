import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { workspaceFixture } from "../visual/workspace-fixture";
import { PROJECT } from "../visual/fixtures";
import { chooseValue, valueControl } from "./choice-control";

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
  let fail = false;
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    fail
      ? route.fulfill({ status: 503, json: { message: "模拟规划读取失败" } })
      : route.fulfill({ json: data }),
  );
  const collections = await seedCollectionWorkbench(page, PROJECT, data);
  await mkdir(output, { recursive: true });
  return {
    ...state,
    data,
    collections,
    setFail: (value: boolean) => {
      fail = value;
    },
  };
}

for (const width of [1440, 390]) {
  test(`${width}px统一入口，三个分区共享系列并在切换和重开后保留草稿`, async ({
    page,
  }) => {
    const state = await setup(page, width);
    await loadZhiya(page);
    await page
      .getByRole("button", { name: "全部功能模块", exact: true })
      .click();
    const catalog = page.getByRole("dialog", {
      name: "全部功能模块",
      exact: true,
    });
    await expect(
      catalog.getByRole("button", { name: "系列规划", exact: true }),
    ).toHaveCount(0);
    await expect(
      catalog.getByRole("button", { name: "款式档案", exact: true }),
    ).toHaveCount(0);
    await expect(
      catalog.getByRole("button", { name: "商品展示", exact: true }),
    ).toHaveCount(0);
    await catalog.getByRole("searchbox", { name: "搜索功能" }).fill("系列规划");
    await catalog
      .getByRole("button", { name: "系列工作台", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "系列工作台",
      exact: true,
    });
    for (const name of ["设计方向", "款式规划", "系列扩展"])
      await expect(
        dialog.getByRole("tab", { name, exact: true }),
      ).toBeVisible();
    await expect(
      dialog.getByText("城市漫步 · 秋冬", { exact: true }).first(),
    ).toBeVisible();
    await page.screenshot({
      path: `${output}/direction-${width}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
    await dialog.getByRole("button", { name: /轻薄外套主推款/ }).click();
    const name = dialog.getByRole("textbox", { name: "位置名称", exact: true });
    await name.fill("合并后的规划草稿");
    const identity = await name.elementHandle();
    await dialog.getByRole("tab", { name: "系列扩展", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "生成", exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "导出 PDF", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `${output}/looks-${width}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
    await expect(name).toHaveValue("合并后的规划草稿");
    expect(await identity?.evaluate((element) => element.isConnected)).toBe(
      true,
    );
    await dialog.getByRole("button", { name: "返回画布", exact: true }).click();
    await expect(dialog).toBeHidden();
    await openCanvasFunction(page, "系列工作台");
    await expect(name).toHaveValue("合并后的规划草稿");
    await page.screenshot({
      path: `${output}/planning-${width}.png`,
      animations: "disabled",
    });
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    if (width < 768)
      expect(
        await name.evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).fontSize),
        ),
      ).toBeGreaterThanOrEqual(16);
    await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
    expect(state.mutations).toEqual([]);
    expect(state.errors).toEqual([]);
    await name.scrollIntoViewIfNeeded();
    const inputBox = await name.boundingBox();
    const tabsBox = await dialog.getByRole("tablist", { name: "系列工作区" }).boundingBox();
    if (!inputBox || !tabsBox) throw new Error("无法读取规划表单和标签栏位置");
    expect(inputBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height);
    await page.screenshot({ path: `${output}/planning-editor-${width}.png`, animations: "disabled" });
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

test("切换系列只显示对应位置，切回原系列恢复未保存内容", async ({ page }) => {
  const state = await setup(page);
  state.data.collections.push({ id: "collection-2", name: "海岸系列" });
  const first = state.data.slots[0];
  if (!first) throw new Error("缺少首个系列位置");
  const second = structuredClone(first);
  second.id = "slot-second";
  Object.assign(second.currentRevision.payload, {
    name: "海岸衬衫",
    collectionId: "collection-2",
  });
  state.data.slots.push(second);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await dialog.getByRole("button", { name: /轻薄外套主推款/ }).click();
  await dialog.getByLabel("位置名称", { exact: true }).fill("城市系列待继续");
  await dialog.getByRole("button", { name: "切换系列", exact: true }).click();
  await page
    .getByRole("button", { name: "保留草稿并切换", exact: true })
    .click();
  await dialog.getByRole("button", { name: "海岸系列", exact: true }).click();
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: /轻薄外套主推款/ }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: /海岸衬衫/ }).click();
  await expect(dialog.getByLabel("位置名称", { exact: true })).toHaveValue(
    "海岸衬衫",
  );
  await dialog.getByRole("button", { name: "切换系列", exact: true }).click();
  await dialog
    .getByRole("button", { name: "城市漫步 · 秋冬", exact: true })
    .click();
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await dialog.getByRole("button", { name: /轻薄外套主推款/ }).click();
  await expect(dialog.getByLabel("位置名称", { exact: true })).toHaveValue(
    "城市系列待继续",
  );
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("规划保存失败可重试，原文档身份与关联图片保持且旧列表不撤回保存结果", async ({
  page,
}) => {
  const state = await setup(page);
  const requests: Record<string, unknown>[] = [];
  await page.route(`**/api/projects/${PROJECT}/studio/documents`, (route) => {
    const input = route.request().postDataJSON();
    requests.push(input);
    if (requests.length === 1)
      return route.fulfill({
        status: 503,
        json: { message: "模拟规划保存失败" },
      });
    const first = state.data.slots[0];
    if (!first) throw new Error("缺少待保存的系列位置");
    const saved = structuredClone(first);
    saved.version = 2;
    saved.currentRevision = {
      ...saved.currentRevision,
      id: "slot-r2",
      revision: 2,
      payload: input.payload,
    };
    saved.revisions.push(saved.currentRevision);
    return route.fulfill({ json: saved });
  });
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await dialog.getByRole("button", { name: /轻薄外套主推款/ }).click();
  await dialog.getByLabel("位置名称", { exact: true }).fill("已确认的主推款");
  await dialog.getByRole("button", { name: "保存修订", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("模拟规划保存失败");
  await expect(dialog.getByLabel("位置名称", { exact: true })).toHaveValue(
    "已确认的主推款",
  );
  await dialog.getByRole("button", { name: "保存修订", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: /已确认的主推款/ }),
  ).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[1]).toMatchObject({
    documentId: "collection_slot",
    expectedVersion: 1,
    type: "COLLECTION_SLOT",
    payload: {
      name: "已确认的主推款",
      collectionId: "collection-1",
      assetId: "asset-front",
    },
  });
  await dialog.getByRole("tab", { name: "设计方向", exact: true }).click();
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await expect(dialog.getByLabel("位置名称", { exact: true })).toHaveValue(
    "已确认的主推款",
  );
  expect(state.errors).toEqual([]);
});

test("旧规划链接进入合并工作台，保留规划记录与只读权限", async ({ page }) => {
  const state = await setup(page);
  state.data.capabilities.edit = false;
  state.data.role = "VIEWER";
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  await expect(
    page.getByRole("tab", { name: "款式规划", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: /轻薄外套主推款/ }).click();
  await expect(page.getByLabel("位置名称", { exact: true })).toHaveValue(
    "轻薄外套主推款",
  );
  await expect(page.getByLabel("位置名称", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "新增计划位置", exact: true }),
  ).toBeDisabled();
  await page.getByRole("tab", { name: "系列扩展", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "生成", exact: true }),
  ).toBeDisabled();
  await expect(page).toHaveURL(/tab=planning/);
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("空系列保留从已有核心图创建的能力，创建后直接安排位置", async ({
  page,
}) => {
  const state = await setup(page);
  state.data.collections = [];
  state.data.slots = [];
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(dialog.getByRole("button", { name: "选择本机图片" })).toBeVisible();
  await dialog
    .getByRole("button", { name: "建立系列", exact: true })
    .click();
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await dialog
    .getByRole("button", { name: "新增计划位置", exact: true })
    .click();
  await expect(dialog.getByLabel("位置名称", { exact: true })).toHaveValue("");
  expect(state.collections.writes).toEqual([
    { path: "/api/collections", body: { heroAssetId: "asset-front", projectId: PROJECT } },
  ]);
  expect(state.errors).toEqual([]);
});

test("规划读取失败保留系列方向与扩展，可在当前分区重试", async ({ page }) => {
  const state = await setup(page);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(
    dialog.getByRole("tab", { name: "设计方向", exact: true }),
  ).toBeVisible();
  state.setFail(true);
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("模拟规划读取失败");
  await dialog.getByRole("tab", { name: "系列扩展", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "生成", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "款式规划", exact: true }).click();
  state.setFail(false);
  await dialog
    .getByRole("button", { name: "重新读取规划", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: /轻薄外套主推款/ }),
  ).toBeVisible();
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});
