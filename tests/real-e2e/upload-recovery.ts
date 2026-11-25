import { expect, test, type Page, type Request, type TestInfo } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Queue } from "../../apps/worker/node_modules/bullmq";
import sharp from "../../apps/worker/node_modules/sharp";
import { S3ThumbnailStorage } from "../../apps/worker/src/storage";
import { THUMBNAIL_QUEUE_NAME, thumbnailJobOptions } from "../../packages/shared/src";
import { openCanvasFunction } from "../e2e/canvas-function-navigation";

const hash = (body: Buffer) => createHash("sha256").update(body).digest("hex");
const swatch = (background: string) => sharp({ create: { width: 173, height: 117, channels: 3, background } }).png().toBuffer();

function observeOriginalPuts(page: Page) {
  let count = 0;
  const inspect = (req: Request) => {
    if (req.method() === "PUT" && new URL(req.url()).pathname.startsWith("/fashion-assets/originals/")) count++;
  };
  page.on("request", inspect);
  return () => { page.off("request", inspect); return count; };
}

export async function verifyUploadRecovery(page: Page, info: TestInfo, projectId: string, otherProjectId: string) {
  const redis = process.env.REDIS_URL;
  if (process.env.TRIAL_E2E !== "1" || redis !== "redis://127.0.0.1:26379" ||
    process.env.S3_ENDPOINT !== "http://127.0.0.1:29000" || new URL(process.env.DATABASE_URL ?? "").pathname !== "/fashion_trial") {
    throw new Error("原件与队列故障验证需要独立试用环境");
  }
  const { prisma } = await import("../../packages/db/dist/src/client.js");
  const storage = new S3ThumbnailStorage();
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`/api${path}`, { data, headers: { Origin: "http://localhost:4300" } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const recoverOriginal = await test.step("跨项目确认已写入的原件，缩略图重试中保持处理中，再从同一本地文件修复丢失的原图", async () => {
    const body = await swatch("#843b21");
    const params = { name: "赤陶面料.png", mimeType: "image/png", sha256: hash(body), size: body.length };
    const sign = (project: string) => post("/files/sign-upload", { ...params, projectId: project });
    const put = async (ticket: { url: string; headers: Record<string, string> }) => {
      const result = await fetch(ticket.url, { method: "PUT", headers: ticket.headers, body: new Uint8Array(body) });
      expect(result.ok).toBe(true);
    };
    const first = await sign(projectId);
    const fileId = first.file.id as string;
    await put(first.upload);
    const status = async () => (await (await page.request.get(`/api/files/${fileId}`)).json()).status as string;
    expect(await status()).toBe("PENDING");
    const queue = new Queue(THUMBNAIL_QUEUE_NAME, { connection: { url: redis } });
    let attempts = 0;
    try {
      expect(await queue.isPaused()).toBe(false);
      await queue.pause();
      try {
        // The first client lost the PUT receipt. The second has exactly the same file.
        const confirmed = await sign(otherProjectId);
        expect(confirmed).toMatchObject({ deduplicated: true, upload: null, file: { id: fileId, status: "PROCESSING" } });
        const file = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
        if (!file.completedAt || !file.objectKey.startsWith(`originals/${file.ownerId}/${fileId}/`)) throw new Error("测试原件归属不符");
        const jobId = thumbnailJobOptions(fileId, file.completedAt).jobId;
        await storage.delete(file.objectKey);
        try {
          await queue.resume();
          await expect.poll(async () => (await queue.getJob(jobId))?.attemptsMade ?? 0, { intervals: [80, 120, 180] }).toBeGreaterThan(0);
          expect(await status()).toBe("PROCESSING");
        } finally { await put(first.upload); }
        await expect.poll(status).toBe("READY");
        attempts = (await queue.getJob(jobId))?.attemptsMade ?? 0;
        expect(attempts).toBeGreaterThanOrEqual(2);
      } finally { await queue.resume(); }
    } finally { await queue.close(); }

    const original = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
    if (!original.thumbnail256Key || !original.thumbnail1024Key) throw new Error("未取得两张缩略图");
    const keys = [original.thumbnail256Key, original.thumbnail1024Key];
    const thumbs = await Promise.all(keys.map(async key => hash(await storage.get(key))));
    const importTo = (project: string) => post("/design-assets/import", { fileId, projectId: project });
    const [a, b] = await Promise.all([importTo(projectId), importTo(otherProjectId)]);
    expect(a.id).not.toBe(b.id);
    await storage.delete(original.objectKey);
    const repairs = await Promise.all([sign(otherProjectId), sign(projectId)]);
    for (const repair of repairs) {
      expect(repair.file).toMatchObject({ id: fileId, status: "READY" });
      expect(repair.upload?.method).toBe("PUT");
    }
    expect(await Promise.all(keys.map(async key => hash(await storage.get(key))))).toEqual(thumbs);
    await put(repairs[0].upload);
    expect(await post(`/files/${fileId}/complete`, {})).toMatchObject({ id: fileId, status: "READY" });
    expect((await sign(projectId)).upload).toBeNull();
    const sourceHashes = [];
    for (const asset of [a, b]) {
      const image = await page.request.get(`/api/design-assets/${asset.id}/content?inline=1`);
      expect(image.ok()).toBe(true);
      sourceHashes.push(hash(await image.body()));
    }
    expect(sourceHashes).toEqual([params.sha256, params.sha256]);
    expect(await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({
      completedAt: original.completedAt, thumbnail256Key: keys[0], thumbnail1024Key: keys[1],
    });
    return { fileId, thumbnailAttempts: attempts, expectedHash: params.sha256, sourceHashes, thumbnailHashes: thumbs };
  });

  const batch = await test.step("三张画布参考图的第二个导入回执中断，关闭窗口后接续同一批次", async () => {
    await page.goto(`/${otherProjectId}`);
    const open = async () => {
      await page.getByRole("button", { name: "添加节点", exact: true }).click();
      await page.getByRole("group", { name: "添加节点选项", exact: true }).getByRole("button", { name: "上传", exact: true }).click();
    };
    const dialog = page.getByRole("dialog", { name: "添加资源", exact: true });
    const entries = await Promise.all(["#b91a6a", "#21513d"].map(async (color, i) =>
      ({ name: `面料小样-${i + 1}.png`, mimeType: "image/png", buffer: await swatch(color) })));
    const heic = await readFile("tests/fixtures/upload/color-panel-mif1.heic");
    entries.push({ name: "四色面料.heic", mimeType: "image/heic", buffer: heic });
    const ids: string[] = [];
    const mutations: string[] = [];
    let interrupted = false;
    await page.route(`**/api/projects/${otherProjectId}/canvas/commands`, async route => {
      const command = route.request().postDataJSON();
      if (command?.type !== "import_reference_image") return route.continue();
      ids.push(command.fileId);
      mutations.push(command.mutationId);
      if (ids.length === 2) {
        const accepted = await route.fetch();
        expect(accepted.ok(), await accepted.text()).toBe(true);
        interrupted = true;
        return route.abort("connectionreset");
      }
      return route.continue();
    });
    await open();
    const finishCounting = observeOriginalPuts(page);
    await dialog.getByLabel("选择上传资源", { exact: true }).setInputFiles(entries);
    await expect(dialog.getByRole("button", { name: "继续导入剩余文件", exact: true })).toBeVisible();
    expect(interrupted).toBe(true);
    await dialog.getByRole("button", { name: "关闭资源选择", exact: true }).click();
    await open();
    await dialog.getByRole("button", { name: "继续导入剩余文件", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toBe(ids[2]);
    expect(new Set(mutations).size).toBe(3);
    expect(mutations[1]).toBe(mutations[2]);
    const originalPuts = finishCounting();
    expect(originalPuts).toBe(entries.length);
    const graph = await (await page.request.get(`/api/projects/${otherProjectId}/workflow/sync`)).json();
    const nodes = graph.nodes.filter((node: { type: string; payload: { fileAssetId?: string } }) =>
      node.type === "reference_image" && ids.includes(node.payload.fileAssetId ?? ""));
    expect(nodes).toHaveLength(3);
    expect(new Set(nodes.map((node: { payload: { fileAssetId: string } }) => node.payload.fileAssetId)).size).toBe(3);
    const photoId = ids[3];
    if (!photoId) throw new Error("缺少第三张 HEIC 的导入回执");
    const photo = await prisma.fileAsset.findUniqueOrThrow({ where: { id: photoId } });
    expect(photo).toMatchObject({ sha256: hash(heic), status: "READY", width: 160, height: 320 });
    if (!photo.thumbnail1024Key) throw new Error("未生成 HEIC 预览");
    const preview = await storage.get(photo.thumbnail1024Key);
    const { data, info: pixels } = await sharp(preview).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([pixels.width, pixels.height]).toEqual([160, 320]);
    const sample = (x: number, y: number) => Array.from(data.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4));
    const corners = [sample(40, 80), sample(120, 80), sample(40, 240), sample(120, 240)];
    const [blue, red, yellow, green] = corners;
    expect(blue?.[2]).toBeGreaterThan(180);
    expect(red?.[0]).toBeGreaterThan(180);
    expect(yellow?.[0]).toBeGreaterThan(180);
    expect(yellow?.[1]).toBeGreaterThan(180);
    expect(green?.[1]).toBeGreaterThan(125);
    expect(green?.[3]).toBeLessThan(180);
    await writeFile(info.outputPath("heic-thumbnail.webp"), preview);
    return { originalPuts, fileIdsSent: ids, mutationIdsSent: mutations, resultingNodes: nodes.map((node: { id: string }) => node.id),
      heic: { width: pixels.width, height: pixels.height, corners, sha256: photo.sha256 } };
  });
  const draft = await test.step("图片节点逐项保留已加入的参考，重放后保存全部三项", async () => {
    const base = `/projects/${projectId}/canvas/creations`;
    const created = await post(base, { id: randomUUID(), mutationId: randomUUID(), module: "image",
      title: "面料参考复核", draft: { prompt: "保留参考面料的纹理" }, position: { x: 720, y: 540 } });
    let projectReads = 0;
    await page.route(url => url.pathname === `/api/projects/${projectId}`, route => {
      if (route.request().method() === "GET" && ++projectReads === 1) {
        return route.fulfill({ status: 500, contentType: "text/plain", body: "Upstream connection reset" });
      }
      return route.continue();
    });
    await page.goto(`/${projectId}`);
    await openCanvasFunction(page, "画布对象");
    expect(projectReads).toBeGreaterThanOrEqual(2);
    const objects = page.getByRole("region", { name: "画布对象", exact: true });
    await objects.locator(`[data-canvas-object-id="shape:creation-${created.id}"]`).getByRole("button", { name: /^选择/ }).click();
    await objects.getByRole("button", { name: "关闭画布对象" }).click();
    const composer = page.getByRole("region", { name: "图片创作框", exact: true });
    if (!await composer.isVisible()) await page.locator(`[data-creation-id="${created.id}"]`).getByRole("button", { name: "描述画面" }).click();
    const mutationIds: string[] = [];
    const fileIds: string[] = [];
    await page.route(`**/api/projects/${projectId}/canvas/commands`, async route => {
      const body = route.request().postDataJSON();
      if (body?.type !== "import_reference_image") return route.continue();
      mutationIds.push(body.mutationId);
      fileIds.push(body.fileId);
      if (mutationIds.length === 2) {
        const result = await route.fetch();
        expect(result.ok(), await result.text()).toBe(true);
        return route.abort("connectionreset");
      }
      return route.continue();
    });
    const samples = await Promise.all(["#caa777", "#282b46", "#9c4774"].map(async (color, index) =>
      ({ name: `节点参考-${index + 1}.png`, mimeType: "image/png", buffer: await swatch(color) })));
    const finishCounting = observeOriginalPuts(page);
    await composer.getByLabel("上传创作参考图", { exact: true }).setInputFiles(samples);
    const retry = composer.getByRole("button", { name: "继续导入剩余文件", exact: true });
    await expect(retry).toBeEnabled();
    const inputs = composer.getByRole("list", { name: "本次输入素材" }).getByRole("listitem");
    await expect(inputs).toHaveCount(1);
    const prompt = "保留面料纹理，使用修改后的袖口要求";
    await composer.getByRole("textbox", { name: "本次创作要求" }).fill(prompt);
    await retry.click();
    await expect(inputs).toHaveCount(3);
    await expect(composer.getByRole("textbox", { name: "本次创作要求" })).toHaveValue(prompt);
    expect(mutationIds).toHaveLength(4);
    expect(mutationIds[1]).toBe(mutationIds[2]);
    expect(new Set(mutationIds).size).toBe(3);
    await composer.getByRole("button", { name: "保存要求", exact: true }).click();
    const saved = async () => (await (await page.request.get(`/api${base}/${created.id}`)).json()).draft as { inputs: { nodeId: string }[]; prompt: string };
    await expect.poll(async () => (await saved()).inputs.length).toBe(3);
    const finalDraft = await saved();
    expect(finalDraft.prompt).toBe(prompt);
    const nodeIds = finalDraft.inputs.map(item => item.nodeId);
    expect(new Set(nodeIds).size).toBe(3);
    const graph = await (await page.request.get(`/api/projects/${projectId}/workflow/sync`)).json();
    const attached = nodeIds.map(nodeId => graph.nodes.find((node: { id: string }) => node.id === nodeId)?.payload.fileAssetId);
    expect(attached).toEqual([fileIds[0], fileIds[1], fileIds[3]]);
    const originalPuts = finishCounting();
    expect(originalPuts).toBe(samples.length);
    return { creationId: created.id, projectReads, originalPuts, mutationIds, fileIds, savedNodeIds: nodeIds, savedPrompt: finalDraft.prompt };
  });
  const path = info.outputPath("upload-recovery.json");
  const damaged = await test.step("损坏的图片给出可读的终态提示，并停止重复解码", async () => {
    const body = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("incomplete-image-fixture")]);
    const signed = await post("/files/sign-upload", { projectId, name: "损坏的小样.png", mimeType: "image/png", size: body.length, sha256: hash(body) });
    const put = await fetch(signed.upload.url, { method: "PUT", headers: signed.upload.headers, body: new Uint8Array(body) });
    expect(put.ok).toBe(true);
    await post(`/files/${signed.file.id}/complete`, {});
    const read = async () => (await (await page.request.get(`/api/files/${signed.file.id}`)).json());
    await expect.poll(async () => (await read()).status).toBe("FAILED");
    const { error } = await read();
    expect(error).toMatch(/[图像片]/u);
    expect(error).not.toMatch(/header|Sharp|bad seek|originals\/|插件|plugin/iu);
    const current = await prisma.fileAsset.findUniqueOrThrow({ where: { id: signed.file.id } });
    if (!current.completedAt) throw new Error("已确认损坏文件缺少完成时间");
    const queue = new Queue(THUMBNAIL_QUEUE_NAME, { connection: { url: redis } });
    try {
      const job = await queue.getJob(thumbnailJobOptions(current.id, current.completedAt).jobId);
      expect(job?.attemptsMade).toBe(1);
      return { message: error, attempts: job?.attemptsMade };
    } finally { await queue.close(); }
  });
  await writeFile(path, JSON.stringify({ recoverOriginal, batch, draft, damaged }, null, 2));
  await info.attach("upload-recovery", { path, contentType: "application/json" });
}
