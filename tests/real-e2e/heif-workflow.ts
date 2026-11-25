import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import sharp from "../../apps/worker/node_modules/sharp";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export async function verifyHeifWorkflow(page: Page, info: TestInfo, projectId: string) {
  const original = await readFile("tests/fixtures/upload/full-resolution-panel.heic");
  const name = "纹理与透明度校样.heic";
  const api = async (path: string, method = "GET", data?: unknown) => {
    const res = await page.request.fetch(`/api${path}`, { method, data,
      headers: { Origin: "http://localhost:4300", "Idempotency-Key": randomUUID() } });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const signed = await api("/files/sign-upload", "POST", { projectId, name, mimeType: "image/heic", size: original.length, sha256: digest(original) });
  const fileId = signed.file.id;
  const uploaded = await fetch(signed.upload.url, { method: "PUT", headers: signed.upload.headers, body: new Uint8Array(original) });
  expect(uploaded.ok).toBe(true);
  await api(`/files/${fileId}/complete`, "POST", {});
  await expect.poll(async () => (await api(`/files/${fileId}`)).status).toBe("READY");
  const asset = await api("/design-assets/import", "POST", { projectId, fileId });
  expect(asset).toMatchObject({ width: 864, height: 1536 });
  const sourceUrl = `/api/design-assets/${asset.id}/content`;
  const raw = await page.request.get(sourceUrl + "?inline=1", { headers: { Accept: "image/heic" } });
  expect(raw.ok()).toBe(true);
  expect(digest(await raw.body())).toBe(digest(original));

  const png = await test.step("资产库放大完整款图并下载原始 HEIC", async () => {
    await page.goto(`/assets?kind=image&q=${encodeURIComponent(name)}`);
    await page.locator(`[data-asset-preview="file:${fileId}"]`).click();
    const picture = page.getByRole("dialog").getByRole("img", { name, exact: true });
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([864, 1536]);
    await page.getByRole("button", { name: `放大查看 ${name}`, exact: true }).press("Enter");
    const zoom = page.getByRole("dialog", { name: `查看大图：${name}`, exact: true });
    await zoom.getByRole("button", { name: "放大图片" }).click();
    await expect(zoom.getByRole("button", { name: "150% 还原" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(zoom).toHaveCount(0);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "下载原文件", exact: true }).click()]);
    expect(download.suggestedFilename()).toBe(name);
    await download.saveAs(info.outputPath(name));
    expect(await readFile(info.outputPath(name))).toEqual(original);
    const response = await page.request.get(sourceUrl, { headers: { Accept: "image/png" } });
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/png");
    const body = await response.body();
    await writeFile(info.outputPath("full-preview.png"), body);
    return body;
  });
  const { data: pixels, info: rendered } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const anonymous = await fetch(new URL(sourceUrl, page.url()), { headers: { Accept: "image/png" }, redirect: "manual" });
  expect(anonymous.status).toBe(401);
  await anonymous.body?.cancel();
  expect([rendered.width, rendered.height]).toEqual([864,1536]);
  const point = { x: 216, y: 384 };
  const at = (point.y * rendered.width + point.x) * 4;
  const expectedColor = "#" + pixels.subarray(at, at + 3).toString("hex").toUpperCase();
  expect(pixels[(1152 * 864 + 648) * 4 + 3]).toBe(128);

  await test.step("同一原件作为面料主图可打开高清预览", async () => {
    const created = await page.request.post("/api/fabrics", {
      headers: { Origin: "http://localhost:4300" },
      multipart: { tags: JSON.stringify(["纹理小样"]), mainImage: { name, mimeType: "image/heic", buffer: original } },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const fabric = await created.json();
    expect(fabric.mainFileId).toBe(fileId);
    const view = await page.request.get(fabric.mainImageUrl, { headers: { Accept: "image/png" } });
    expect(view.ok()).toBe(true);
    expect(view.headers()["content-type"]).toContain("image/png");
    expect(digest(await sharp(await view.body()).ensureAlpha().raw().toBuffer())).toBe(digest(pixels));
    const download = await page.request.get(fabric.mainImageUrl + "?inline=1", { headers: { Accept: "image/heic" } });
    expect(await download.body()).toEqual(original);
  });

  const rotatedHash = await test.step("执行画布旋转并按原图正立坐标逐像素核对", async () => {
    const commands = `/projects/${projectId}/canvas/commands`;
    const placed = await api(commands, "POST", { type: "create_material", mutationId: randomUUID(), materialType: "candidate",
      title: name, payload: { assetId: asset.id }, position: { x: 300, y: 440 } });
    const title = "原始 HEIC 顺时针旋转";
    await api(commands, "POST", { type: "run_tool", mutationId: randomUUID(), toolKey: "transform_image", title,
      parameters: { width: 1536, height: 864, rotate: 90 }, inputs: [{ nodeId: placed.nodeId, port: "source" }] });
    let resultId: string | undefined;
    await expect.poll(async () => {
      await api(`/projects/${projectId}/workflow/sync`);
      const list = await api(`/projects/${projectId}/canvas/creations`);
      resultId = list.items.find((item: { title: string }) => item.title === title)?.currentResult?.assetId;
      return Boolean(resultId);
    }, { timeout: 60_000 }).toBe(true);
    const file = await page.request.get(`/api/design-assets/${resultId}/content?inline=1`);
    expect(file.ok()).toBe(true);
    const body = await file.body();
    const actual = await sharp(body).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([actual.info.width, actual.info.height]).toEqual([1536, 864]);
    expect(digest(actual.data)).toBe(digest(await sharp(png).rotate(90).ensureAlpha().raw().toBuffer()));
    await writeFile(info.outputPath("rotated.png"), body);
    return digest(actual.data);
  });

  const series = await api("/collections", "POST", { projectId, heroAssetId: asset.id, name: "原图色彩校样", sourceGarmentType: { code: "coat", label: "大衣" } });
  await test.step("系列从全尺寸核心款取色并保存", async () => {
    await page.goto(`/${projectId}?collectionId=${series.id}`);
    const drawer = page.getByRole("dialog", { name: "系列工作台", exact: true });
    await drawer.getByRole("button", { name: "从图取色" }).click();
    const sampler = page.getByRole("dialog", { name: "从图取色", exact: true });
    const pick = sampler.getByRole("button", { name: "取色图像", exact: true });
    await expect(pick).toBeEnabled();
    const image = pick.locator("img");
    expect(await image.evaluate((img: HTMLImageElement) => [img.naturalWidth,img.naturalHeight])).toEqual([864,1536]);
    const stripe = await image.evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1; canvas.height = 2;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法读取取色像素");
      context.drawImage(img, 800, 83, 1, 2, 0, 0, 1, 2);
      return Array.from(context.getImageData(0, 0, 1, 2).data);
    });
    expect(Number(stripe[1]) - Number(stripe[5])).toBeGreaterThan(130);
    for (const [index, y] of [83, 84].entries()) {
      const from = (y * rendered.width + 800) * 4;
      expect(stripe.slice(index * 4, index * 4 + 4)).toEqual([...pixels.subarray(from, from + 4)]);
    }
    const box = await image.boundingBox();
    if (!box) throw new Error("缺少可采样原图");
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 4);
    await expect(sampler.getByLabel("待加入色样").getByText(expectedColor)).toBeVisible();
    await sampler.getByRole("button", { name: "加入色板（1）" }).click();
    await expect.poll(async () => (await api(`/collections/${series.id}`)).dna.palette.some((entry: { hex: string }) => entry.hex === expectedColor)).toBe(true);
  });
  await api(`/collections/${series.id}/looks`, "POST", { variationAxis: "garmentType", prompt: "HEIF-REFERENCE-CHECK 保留原图细纹",
    slotKey: "heif-look", garmentType: { code: "jacket", label: "夹克" } });
  const summary = async () => api(`/collections/${series.id}/consistency?view=looks`);
  await expect.poll(async () => (await summary()).looks.filter((look: { analysisStatus: string }) => look.analysisStatus === "ready").length, { timeout: 90_000 }).toBe(2);
  const pair = (await api(`/collections/${series.id}/consistency`)).similarities[0];
  expect(Number.isFinite(pair?.score)).toBe(true);
  const receipt = await page.request.get("http://127.0.0.1:4302/trial/heif-reference");
  expect(receipt.ok()).toBe(true);
  const modelInput = await receipt.json();
  expect(modelInput).toMatchObject({ width: 864, height: 1536 });
  expect(["png", "webp", "jpeg"]).toContain(modelInput.format);
  expect(modelInput.topLeft[2]).toBeGreaterThan(160);
  expect(modelInput.bottomRight[3]).toBe(128);
  const exportFile = async (data: unknown, fileName: string) => {
    const job = await api("/exports", "POST", data);
    await expect.poll(async () => (await api(`/exports/${job.id}`)).status).toBe("succeeded");
    const ticket = await api(`/exports/${job.id}/download`);
    const response = await page.request.get(ticket.url);
    expect(response.ok()).toBe(true);
    const bytes = await response.body();
    await writeFile(info.outputPath(fileName), bytes);
    return bytes;
  };
  const high = await exportFile({ sourceType: "asset", assetId: asset.id, format: "png", quality: "high" }, "high-resolution.png");
  expect(digest(await sharp(high).ensureAlpha().raw().toBuffer())).toBe(digest(pixels));
  for (const [label, payload] of [
    ["single.pdf", { sourceType: "asset", assetId: asset.id, format: "pdf", quality: "high" }],
    ["lookbook.pdf", { sourceType: "collection", collectionId: series.id, format: "pdf", quality: "standard" }],
  ] as const) {
    expect((await exportFile(payload, label)).subarray(0, 5).toString()).toBe("%PDF-");
  }
  await writeFile(info.outputPath("heif-workflow.json"), JSON.stringify({ originalSha256: digest(original), downloadedSha256: digest(await raw.body()),
    preview: { width: rendered.width, height: rendered.height, rgbaSha256: digest(pixels) }, sampledColor: expectedColor,
    rotatedRgbaSha256: rotatedHash, modelInput, similarity: pair.score }, null, 2));
}
