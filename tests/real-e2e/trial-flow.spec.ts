import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import sharp from "../../apps/worker/node_modules/sharp";
import { chooseValue, valueControl } from "../e2e/choice-control";
import { canvasAction } from "../e2e/canvas-workspace-controls";
import { openCanvasFunction } from "../e2e/canvas-function-navigation";
import { verifyLookSimilarityRetry } from "./look-similarity-retry";
import { verifyExportDelivery } from "./export-delivery";
import { verifyLookbookSnapshot } from "./lookbook-snapshot";
import { verifyUploadRecovery } from "./upload-recovery";
import { verifyHeifWorkflow } from "./heif-workflow";
import { verifyGenerationProjectDeletion } from "./generation-project-deletion";
import { verifyProjectCopyRecovery } from "./project-copy-recovery";
import type { CanvasCreation, CanvasCreationDraft } from "../../packages/shared/src/canvas-creations";

type Node = { id: string; kind: string; type: string; title: string; status: string; payload: Record<string, unknown>; x: number; y: number };
type Graph = { revision: number; layoutRevision: number; nodes: Node[]; edges: { sourceNodeId: string; targetNodeId: string }[] };

test("真实登录、上传、执行、刷新、副本继续设计、系列扩展和后台导出", async ({ page }, testInfo) => {
  test.skip(process.env.TRIAL_E2E !== "1", "只能通过隔离验收启动器运行");
  if (process.env.TRIAL_VERIFY_SIMILARITY_RETRY === "1" || process.env.TRIAL_VERIFY_EXPORT_DELIVERY === "1" ||
    process.env.TRIAL_VERIFY_LOOKBOOK_SNAPSHOT === "1" || process.env.TRIAL_VERIFY_UPLOAD_RECOVERY === "1" ||
    process.env.TRIAL_VERIFY_HEIF_WORKFLOW === "1" || process.env.TRIAL_VERIFY_GENERATION_LIFECYCLE === "1" ||
    process.env.TRIAL_VERIFY_PROJECT_COPY_RECOVERY === "1") test.setTimeout(300_000);
  // Exercise the new canvas against real auth, DB, queue and private storage.
  const email = `trial-${randomUUID()}@example.com`;
  const password = `Trial-${randomUUID()}`;
  await page.goto("/login");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  await page.getByLabel("邮箱地址").fill(email);
  await page.getByRole("button", { name: "发送注册邮件" }).click();
  const mailOrigin = process.env.TRIAL_MAIL_URL;
  if (!mailOrigin) throw new Error("缺少隔离邮件服务地址");
  let messageId = "";
  await expect.poll(async () => {
    const response = await page.request.get(`${mailOrigin}/api/v1/messages`);
    const data = await response.json() as { messages: { ID: string; To: { Address: string }[] }[] };
    messageId = data.messages.find((message) => message.To.some((to) => to.Address === email))?.ID ?? "";
    return messageId;
  }).not.toBe("");
  const message = await (await page.request.get(`${mailOrigin}/api/v1/message/${messageId}`)).json() as { HTML: string; Text: string };
  const link = (message.HTML + message.Text).match(/http:\/\/localhost:4300\/auth\/confirm#[^\s"<>]+/u)?.[0]?.replaceAll("&amp;", "&");
  expect(link).toBeTruthy();
  if (!link) throw new Error("注册邮件缺少设密链接");
  await page.goto(link);
  await page.getByLabel("新密码", { exact: true }).fill(password);
  await page.getByLabel("确认新密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "保存密码" }).click();
  await page.getByRole("link", { name: "去登录" }).click();
  await page.getByLabel("邮箱地址").fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/u, { timeout: 30_000 });
  const sessionResponse = await page.request.get("/api/me");
  expect(sessionResponse.ok()).toBe(true);
  await page.goto("/");
  const [created] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/projects") && response.request().method() === "POST"),
    page.getByRole("button", { name: /^新建项目创作/u }).click(),
  ]);
  const project = await created.json() as { id: string };
  await page.goto(`/${project.id}`);
  await expect(page.getByRole("complementary", { name: "工具条", exact: true })).toBeVisible();
  const origin = "http://localhost:4300";
  const json = async (path: string, data?: unknown, method = "POST") => {
    const response = await page.request.fetch(`/api${path}`, { method, ...(data ? { data } : {}), headers: { Origin: origin, "Idempotency-Key": randomUUID() } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const graph = async (id: string): Promise<Graph> => json(`/projects/${id}/workflow/sync`, undefined, "GET") as Promise<Graph>;
  const creationsPath = (id: string) => `/projects/${id}/canvas/creations`;
  const generateImage = async (projectId: string, title: string, draft: Partial<CanvasCreationDraft>, x: number) => {
    const creations = creationsPath(projectId);
    const creation = await json(creations, { id: randomUUID(), mutationId: randomUUID(), module: "image", title, draft, position: { x, y: 180 } }) as CanvasCreation;
    const path = `${creations}/${creation.id}`;
    const request = { mutationId: randomUUID(), expectedRevision: creation.revision };
    await json(`${path}/runs`, request);
    await expect.poll(async () => {
      await graph(projectId);
      const current = await json(path, undefined, "GET") as CanvasCreation;
      return { status: current.runs[0]?.status, error: current.runs[0]?.error, hasAsset: Boolean(current.currentResult?.assetId) };
    }, { timeout: 90_000 }).toEqual({ status: "completed", error: null, hasAsset: true });
    const completed = await json(path, undefined, "GET") as CanvasCreation;
    const replay = await json(`${path}/runs`, request) as CanvasCreation;
    expect(replay.runs.map((run) => run.id)).toEqual(completed.runs.map((run) => run.id));
    expect(replay.runs).toHaveLength(1);
    const result = completed.currentResult;
    if (!result?.assetId) throw new Error(`${title}缺少图片结果`);
    return { creation: completed, nodeId: result.nodeId, assetId: result.assetId };
  };
  // Real signed upload from the browser; no platform route interception.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await page.getByRole("button", { name: "添加节点", exact: true }).click();
  await page.getByRole("group", { name: "添加节点选项", exact: true }).getByRole("button", { name: "上传", exact: true }).click();
  await page.getByLabel("选择上传资源", { exact: true }).setInputFiles({ name: "trial-reference.png", mimeType: "image/png", buffer: png });
  await expect.poll(async () => (await graph(project.id)).nodes.filter((node) => node.type === "reference_image").length).toBe(1);
  const reference = (await graph(project.id)).nodes.find((node) => node.type === "reference_image");
  if (!reference) throw new Error("上传未创建参考图片节点");
  await expect(page.getByRole("dialog", { name: "添加资源", exact: true })).toHaveCount(0);
  const beforeLayout = await graph(project.id);
  const material = page.locator(`[data-canvas-node-id="${reference.id}"]`);
  await expect(material).toBeVisible();
  const bounds = await material.boundingBox();
  if (!bounds) throw new Error("上传素材尚未投影到白板");
  const layoutSaved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${project.id}/canvas` && response.request().method() === "PATCH" && response.ok());
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 45, bounds.y + bounds.height / 2 + 30, { steps: 5 }); await page.mouse.up();
  await layoutSaved;
  // Stop the live autosave writer before testing an explicit saved-revision replay.
  await page.goto("/");
  type Canvas = { revision: number; snapshot: { document?: { store: Record<string, { typeName: string; x?: number; y?: number }> } }; bindings: { shapeId: string; nodeId: string; removed: boolean }[] };
  const canvas = async (): Promise<Canvas> => json(`/projects/${project.id}/canvas`, undefined, "GET");
  await expect.poll(async () => Boolean((await canvas()).snapshot.document)).toBe(true);
  const saved = await canvas();
  const layoutRequest = { baseRevision: saved.revision, mutationId: randomUUID(), snapshot: saved.snapshot, bindings: saved.bindings.filter(binding => !binding.removed).map(({ shapeId, nodeId }) => ({ shapeId, nodeId })) };
  await json(`/projects/${project.id}/canvas`, layoutRequest, "PATCH");
  await json(`/projects/${project.id}/canvas`, layoutRequest, "PATCH");
  expect((await canvas()).revision).toBe(saved.revision + 1);
  expect((await graph(project.id)).revision).toBe(beforeLayout.revision);
  const first = await generateImage(project.id, "试用生成", {
    prompt: "藏蓝通勤外套",
    inputs: [{ id: randomUUID(), nodeId: reference.id }],
  }, 520);
  await page.goto(`/${project.id}`);
  await page.reload();
  await expect(page.locator(`[data-creation-id="${first.creation.id}"]`)).toBeVisible();
  const before = await graph(project.id);
  const copy = await json(`/projects/${project.id}/duplicate`, {}) as { id: string };
  await json(`/projects/${copy.id}`, { name: "松影秋冬企划" }, "PATCH");
  const copied = await graph(copy.id);
  expect(copied.nodes).toHaveLength(before.nodes.length);
  expect(copied.edges).toHaveLength(before.edges.length);
  expect(copied.nodes.every((item) => !before.nodes.some((old) => old.id === item.id))).toBe(true);
  const copiedCreations = await json(creationsPath(copy.id), undefined, "GET") as { items: CanvasCreation[] };
  const primaryCreation = copiedCreations.items.find((item) => item.title === first.creation.title);
  if (!primaryCreation?.currentResult?.assetId) throw new Error("副本缺少原候选");
  expect(primaryCreation.id).not.toBe(first.creation.id);
  expect(primaryCreation.currentResult.nodeId).not.toBe(first.nodeId);
  expect(primaryCreation.currentResult.assetId).not.toBe(first.assetId);
  const referenceInput = randomUUID();
  const edited = await generateImage(copy.id, "副本继续生成", {
    prompt: "使用这件藏蓝外套的版型，改为浅米色",
    inputs: [{ id: referenceInput, creationId: primaryCreation.id }],
    basedOnInputId: referenceInput,
  }, 1050);
  expect(edited.creation.runs[0]?.inputSnapshot[0]?.assetId).toBe(primaryCreation.currentResult.assetId);
  const recoveryAsset = edited.assetId;
  const exportBody = { sourceType: "asset", assetId: recoveryAsset, format: "png", quality: "standard" };
  const recoveryKey = randomUUID();
  const recoveryHeaders = { Origin: origin, "Idempotency-Key": recoveryKey };
  let pendingExport;
  // Pause only the explicitly named isolated Redis container. No shared queue is flushed.
  const trialRedis = `${process.env.TRIAL_COMPOSE_PROJECT ?? "fashion-trial"}-redis-1`;
  execFileSync("docker", ["pause", trialRedis]);
  try {
    pendingExport = page.request.post("/api/exports", { data: exportBody, headers: recoveryHeaders });
    await expect.poll(async () => {
      const query = new URLSearchParams({ projectId: copy.id, sourceType: "asset", sourceId: String(recoveryAsset) });
      const response = await page.request.get(`/api/exports?${query}`);
      return (await response.json() as { total: number }).total;
    }).toBe(1);
  } finally { execFileSync("docker", ["unpause", trialRedis]); }
  const admitted = await pendingExport;
  expect(admitted?.ok()).toBe(true);
  const queuedExport = await admitted?.json() as { id: string };
  const replay = await page.request.post("/api/exports", { data: exportBody, headers: recoveryHeaders });
  expect((await replay.json() as { id: string }).id).toBe(queuedExport.id);
  await expect.poll(async () => (await json(`/exports/${queuedExport.id}`, undefined, "GET") as { status: string }).status).toBe("succeeded");
  await page.goto(`/${copy.id}`);
  await canvasAction(page, "查看全图");
  const primaryCard = page.locator(`[data-creation-id="${primaryCreation.id}"]`);
  const openCandidate = async () => {
    await expect(primaryCard).toBeVisible();
    const shapeId = await primaryCard.evaluate(element => element.closest(".tl-shape")?.getAttribute("data-shape-id"));
    if (!shapeId) throw new Error("副本图片缺少摆放实例");
    await openCanvasFunction(page, "画布对象");
    const objects = page.getByRole("region", { name: "画布对象", exact: true });
    await objects.locator(`[data-canvas-object-id="${shapeId}"]`).getByRole("button", { name: /^选择 /u }).click();
    await objects.getByRole("button", { name: "关闭画布对象", exact: true }).click();
    await openCanvasFunction(page, "移除背景");
  };
  await openCandidate();
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true }).filter({ visible: true });
  await expect(workspace).toBeVisible();
  await page.getByRole("button", { name: "关闭图片工作区", exact: true }).click();
  await page.getByRole("button", { name: "添加节点", exact: true }).click();
  await expect(page.getByRole("group", { name: "添加节点选项", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await openCandidate();
  const downloadButton = workspace.getByRole("button", { name: "下载图片", exact: true });
  await expect(downloadButton).toBeInViewport({ ratio: 1 });
  const downloadEvent = page.waitForEvent("download");
  await downloadButton.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.png$/iu);
  await expect(workspace.getByRole("group", { name: "导出选项" })).toHaveCount(0);
  const path = testInfo.outputPath("look.png");
  await download.saveAs(path);
  const downloadedPng = await readFile(path);
  expect(downloadedPng.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const sourceBytes = await page.request.get(`/api/design-assets/${primaryCreation.currentResult.assetId}/content?inline=1`);
  expect(sourceBytes.ok()).toBe(true);
  expect(downloadedPng.equals(await sourceBytes.body()), "下载的图片应与副本所选原图逐字节一致").toBe(true);
  await testInfo.attach("export", { path, contentType: "image/png" });
  await workspace.getByRole("button", { name: "关闭图片工作区", exact: true }).click();
  await openCanvasFunction(page, "系列工作台");
  const series = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(series).toBeVisible();
  const studioAssets = (await json(`/projects/${copy.id}/studio`, undefined, "GET") as { assets: { id: string }[] }).assets;
  const heroNumber = studioAssets.findIndex(asset => asset.id === primaryCreation.currentResult?.assetId) + 1;
  expect(heroNumber).toBeGreaterThan(0);
  await series.getByRole("button", { name: "选择项目设计图" }).click();
  const heroPicker = page.getByRole("dialog", { name: "选择系列核心款" });
  const choice = heroPicker.getByRole("button", { name: `选择图片 ${heroNumber}`, exact: true });
  if (await choice.getAttribute("aria-pressed") !== "true") await choice.click();
  await heroPicker.getByRole("button", { name: "确认选择 1 张" }).click();
  await series.getByRole("textbox", { name: "系列名称（选填）" }).fill("松影初稿");
  await series.getByRole("button", { name: "建立系列", exact: true }).click();
  await expect(series.getByRole("heading", { name: "松影初稿", exact: true })).toBeVisible();
  const finalName = "松影 · 秋冬通勤";
  await series.getByRole("button", { name: "重命名系列" }).click();
  const rename = series.getByRole("textbox", { name: "系列名称", exact: true });
  await rename.fill(finalName); await rename.press("Enter");
  await expect(series.getByRole("heading", { name: finalName, exact: true })).toBeVisible();
  const collection = await json(`/collections/by-hero/${primaryCreation.currentResult.assetId}`, undefined, "GET") as { id: string; name: string };
  expect(collection.name).toBe(finalName);
  const { data: rgba, info } = await sharp(downloadedPng).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const offset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  const sampledHex = "#" + rgba.subarray(offset, offset + 3).toString("hex").toUpperCase();
  const sampledColor = { name: "核心款实取蓝", hex: sampledHex };
  await series.getByRole("button", { name: "从图取色", exact: true }).click();
  const sampler = page.getByRole("dialog", { name: "从图取色" });
  const imageArea = sampler.getByRole("button", { name: "取色图像" });
  await expect(imageArea).toBeEnabled();
  await imageArea.press("Enter");
  await expect(sampler.getByLabel("待加入色样").getByText(sampledHex)).toBeVisible();
  await sampler.getByRole("textbox", { name: "色样 1 名称" }).fill(sampledColor.name);
  await sampler.getByRole("button", { name: "加入色板（1）" }).click();
  await chooseValue(valueControl(series, "服装类型"), "coat");
  await series.getByLabel("廓形关键词，以逗号或换行分隔").fill("宽松直线廓形");
  await series.getByLabel("面料关键词，以逗号或换行分隔").fill("哑光棉布");
  await series.getByLabel("情绪关键词，以逗号或换行分隔").fill("克制通勤");
  await expect(series.getByRole("status").filter({ hasText: /^已保存$/ })).toBeVisible();
  const looksTab = series.getByRole("tab", { name: "系列扩展", exact: true });
  await looksTab.click();
  await expect(series.getByText("还没有扩展款", { exact: true })).toBeVisible();
  await chooseValue(valueControl(series, "服装类型"), "jacket");
  await series.getByRole("button", { name: "生成", exact: true }).click();
  // A running Look continues when the designer edits another series panel.
  await series.getByRole("tab", { name: "设计方向", exact: true }).click();
  await looksTab.click();
  await expect(series.getByRole("img", { name: "夹克", exact: true })).toBeVisible({ timeout: 90_000 });
  // Optional offline CLIP check on hosts provisioned with the local weights.
  if (process.env.TRIAL_VERIFY_SIMILARITY === "1") {
    const scoreLabel = series.getByText(/^最低参考相似度 /u);
    await expect(scoreLabel).toBeVisible({ timeout: 60_000 });
    const full = await json(`/collections/${collection.id}/consistency`, undefined, "GET") as {
      similarities: { leftAssetId: string; rightAssetId: string; score: number }[];
    };
    const summary = await json(`/collections/${collection.id}/consistency?view=looks`, undefined, "GET") as {
      looks: { assetId: string; analysisStatus: string; similarityScore: number | null }[];
    };
    expect(summary).not.toHaveProperty("similarities");
    expect(full.similarities).toHaveLength(1);
    const pair = full.similarities[0];
    if (!pair) throw new Error("两款服装的相似度缺失");
    expect([pair.leftAssetId, pair.rightAssetId].sort()).toEqual(summary.looks.map(look => look.assetId).sort());
    expect(summary.looks.every(look => look.analysisStatus === "ready" && look.similarityScore === pair.score)).toBe(true);
    await expect(scoreLabel).toHaveText(`最低参考相似度 ${pair.score.toFixed(2).replace("-", "−")}`);
    await testInfo.attach("collection-similarity", { body: JSON.stringify({ summary, pairs: full.similarities }), contentType: "application/json" });
  }
  await series.getByRole("button", { name: "导出 PDF", exact: true }).click();
  await page.getByRole("button", { name: "开始导出", exact: true }).click();
  const pdfButton = page.getByRole("button", { name: "下载 PDF", exact: true });
  await expect(pdfButton).toBeVisible();
  const pdfDownload = page.waitForEvent("download");
  await pdfButton.click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toContain(finalName);
  const pdfPath = testInfo.outputPath(pdf.suggestedFilename());
  await pdf.saveAs(pdfPath);
  const pdfBytes = await readFile(pdfPath);
  expect(pdfBytes.subarray(0, 5).toString()).toBe("%PDF-");
  // PDFKit emits plain page dictionaries. This is a format-specific smoke check;
  // the saved sample is also extracted and rendered during delivery review.
  expect([...pdfBytes.toString("latin1").matchAll(/\/Type\s+\/Page\b/gu)]).toHaveLength(2);
  const savedSeries = await json(`/collections/${collection.id}`, undefined, "GET") as { name: string; dna: { silhouettes: string[]; palette: { name: string; hex: string }[] } };
  expect(savedSeries.name).toBe(collection.name);
  expect(savedSeries.dna.silhouettes).toEqual(["宽松直线廓形"]);
  expect(savedSeries.dna.palette).toContainEqual(sampledColor);
  await testInfo.attach("series-pdf", { path: pdfPath, contentType: "application/pdf" });
  await page.screenshot({ path: testInfo.outputPath("completed.png") });

  const libraryQuery = new URLSearchParams({ kind: "document", q: finalName });
  const files = await json(`/assets?${libraryQuery}`, undefined, "GET") as { items: { id: string; title: string; sourceHref: string }[] };
  const delivery = files.items.find(item => item.title === pdf.suggestedFilename());
  if (!delivery) throw new Error("资产库未按系列原文检索到下载的样册");
  expect(delivery.sourceHref).toBe(`/${copy.id}?collectionId=${collection.id}`);
  await page.goto(`/assets?${libraryQuery}`);
  await page.locator(`[data-asset-preview="${delivery.id}"]`).click();
  const libraryDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载原文件", exact: true }).click();
  const originalPdf = await libraryDownload;
  expect(originalPdf.suggestedFilename()).toBe(pdf.suggestedFilename());
  const originalPath = await originalPdf.path();
  if (!originalPath) throw new Error("未收到资产库下载的样册");
  expect(await readFile(originalPath)).toEqual(pdfBytes);

  await page.goto("/assets?kind=image");
  await page.locator(`[data-asset-preview="asset:${primaryCreation.currentResult.assetId}"]`).click();
  await page.getByRole("button", { name: "按规格导出", exact: true }).click();
  const assetDelivery = page.getByRole("dialog", { name: "导出成果", exact: true });
  await assetDelivery.getByRole("button", { name: "WEBP", exact: true }).click();
  await assetDelivery.getByRole("button", { name: "批量导出四种比例" }).click();
  const batch = assetDelivery.getByRole("status", { name: "批量导出进度" });
  await expect(batch.getByRole("button", { name: "下载 WEBP" })).toHaveCount(4, { timeout: 60_000 });
  const imageDownload = page.waitForEvent("download");
  await batch.getByRole("listitem").filter({ hasText: "16:9" }).getByRole("button", { name: "下载 WEBP" }).click();
  const imagePath = testInfo.outputPath("landscape-delivery.webp");
  await (await imageDownload).saveAs(imagePath);
  const metadata = await sharp(imagePath).metadata();
  expect(metadata.format).toBe("webp");
  expect(metadata.width).toBeGreaterThan(0);
  expect(metadata.height).toBe(Math.round((metadata.width ?? 0) * 9 / 16));
  await testInfo.attach("landscape-delivery", { path: imagePath, contentType: "image/webp" });
  if (process.env.TRIAL_VERIFY_SIMILARITY_RETRY === "1") {
    await verifyLookSimilarityRetry(page, testInfo, copy.id, collection.id);
  }
  if (process.env.TRIAL_VERIFY_EXPORT_DELIVERY === "1") {
    await verifyExportDelivery(page, testInfo, { projectId: copy.id, collectionId: collection.id, seriesName: finalName,
      oldFileName: pdf.suggestedFilename(), oldBytes: pdfBytes, webpPath: imagePath });
  }
  if (process.env.TRIAL_VERIFY_LOOKBOOK_SNAPSHOT === "1") {
    await verifyLookbookSnapshot(page, testInfo, copy.id, collection.id);
  }
  if (process.env.TRIAL_VERIFY_UPLOAD_RECOVERY === "1") {
    await verifyUploadRecovery(page, testInfo, project.id, copy.id);
  }
  if (process.env.TRIAL_VERIFY_HEIF_WORKFLOW === "1") {
    await verifyHeifWorkflow(page, testInfo, copy.id);
  }
  if (process.env.TRIAL_VERIFY_GENERATION_LIFECYCLE === "1") {
    await verifyGenerationProjectDeletion(page, testInfo);
  }
  if (process.env.TRIAL_VERIFY_PROJECT_COPY_RECOVERY === "1") {
    await verifyProjectCopyRecovery(page, testInfo, copy.id);
  }
});
