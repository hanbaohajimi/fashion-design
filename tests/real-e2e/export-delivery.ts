import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { S3ThumbnailStorage } from "../../apps/worker/src/storage";
import { openCanvasFunction } from "../e2e/canvas-function-navigation";
import { chooseValue, valueControl } from "../e2e/choice-control";

export async function verifyExportDelivery(page: Page, info: TestInfo, source: {
  projectId: string; collectionId: string; seriesName: string; oldFileName: string; oldBytes: Buffer; webpPath: string;
}) {
  const { projectId, collectionId } = source;
  const dbUrl = new URL(process.env.DATABASE_URL ?? "");
  if (process.env.TRIAL_E2E !== "1" || dbUrl.host !== "127.0.0.1:25432" || dbUrl.pathname !== "/fashion_trial" ||
    process.env.S3_ENDPOINT !== "http://127.0.0.1:29000") throw new Error("导出故障验收需要独立的试用数据库与对象存储");
  const { prisma } = await import("../../packages/db/dist/src/client.js");
  const storage = new S3ThumbnailStorage();
  const old = await prisma.exportJob.findFirstOrThrow({ where: { projectId, collectionId, fileName: source.oldFileName } });
  const title = source.seriesName + " · 确认版";
  const submit = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api${path}`, { data, headers: { Origin: "http://localhost:4300", "Idempotency-Key": randomUUID() } });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };

  const fresh = await test.step("从当前系列导出新版并独立取回历史文件", async () => {
    await page.goto(`/${projectId}?collectionId=${collectionId}`);
    const series = page.getByRole("dialog", { name: "系列工作台", exact: true });
    await series.getByRole("button", { name: "重命名系列" }).click();
    const rename = series.getByRole("textbox", { name: "系列名称", exact: true });
    await rename.fill(title);
    await rename.press("Enter");
    await expect(series.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await series.getByRole("button", { name: "导出 PDF", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "导出成果", exact: true });
    const start = dialog.getByRole("button", { name: "导出当前系列", exact: true });
    await expect(start).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "下载 PDF" })).toHaveCount(0);
    const [accepted] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === "/api/exports" && res.request().method() === "POST"),
      start.click(),
    ]);
    expect(accepted.ok()).toBe(true);
    const { id } = await accepted.json() as { id: string };
    expect(id).not.toBe(old.id);
    const download = dialog.getByRole("button", { name: "下载 PDF", exact: true });
    await expect(download).toBeEnabled();
    const [current] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(current.suggestedFilename()).toContain(title);
    await current.saveAs(info.outputPath("revised-lookbook.pdf"));
    await chooseValue(valueControl(dialog, "最近导出"), old.id);
    await expect(download).toBeEnabled();
    const [historic] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(historic.suggestedFilename()).toBe(source.oldFileName);
    await historic.saveAs(info.outputPath("historical-lookbook.pdf"));
    expect(await readFile(info.outputPath("historical-lookbook.pdf"))).toEqual(source.oldBytes);
    return prisma.exportJob.findFirstOrThrow({ where: { id, projectId, collectionId } });
  });

  await test.step("通过上传、导入和正式导出接口将 WebP 款图交付为 PDF", async () => {
    const body = await readFile(source.webpPath);
    const signed = await submit("/files/sign-upload", { projectId, name: "交付复核.webp", mimeType: "image/webp",
      size: body.length, sha256: createHash("sha256").update(body).digest("hex") });
    const upload = await fetch(signed.upload.url, { method: "PUT", headers: signed.upload.headers, body: new Uint8Array(body) });
    expect(upload.ok).toBe(true);
    await submit(`/files/${signed.file.id}/complete`, {});
    await expect.poll(async () => (await (await page.request.get(`/api/files/${signed.file.id}`)).json()).status).toBe("READY");
    const asset = await submit("/design-assets/import", { projectId, fileId: signed.file.id });
    const job = await submit("/exports", { sourceType: "asset", assetId: asset.id, format: "pdf", quality: "high", aspect: "original" });
    await expect.poll(async () => (await (await page.request.get(`/api/exports/${job.id}`)).json()).status).toBe("succeeded");
    const ticket = await page.request.get(`/api/projects/${projectId}/generated-files/export/${job.id}/download`);
    expect(ticket.ok()).toBe(true);
    const file = await page.request.get((await ticket.json()).url);
    expect(file.ok()).toBe(true);
    const pdf = await file.body();
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    await writeFile(info.outputPath("uploaded-webp.pdf"), pdf);
  });

  await test.step("两个下载入口对损坏交付物各自核验，并保留返回来源的操作", async () => {
    const receipts = [];
    for (const [index, job] of [old, fresh].entries()) {
      if (!job.objectKey?.startsWith(`temporary/exports/${job.userId}/${job.id}-`) || !job.fileName) throw new Error("试用交付记录无有效文件");
      const library = index === 0;
      if (library) {
        await page.goto("/assets?kind=document");
        await page.locator(`[data-asset-preview="export:${job.id}"]`).click();
      } else {
        await page.goto(`/${projectId}`);
        await openCanvasFunction(page, "生成文件");
        await page.locator(`[data-file-preview="export:${job.id}"]`).click();
      }
      const button = library ? page.getByRole("button", { name: "下载原文件", exact: true })
        : page.getByRole("button", { name: `下载 ${job.fileName}`, exact: true }).filter({ visible: true });
      await expect(button).toBeEnabled();
      await storage.putTemporary(job.objectKey, Buffer.from("!"), "application/pdf");
      const path = library ? `/api/assets/export/${job.id}/download` : `/api/projects/${projectId}/generated-files/export/${job.id}/download`;
      const [refused] = await Promise.all([page.waitForResponse(res => new URL(res.url()).pathname === path), button.click()]);
      expect(refused.status()).toBe(410);
      const error = await refused.json() as { code: string };
      expect(error.code).toBe("EXPORT_FILE_UNAVAILABLE");
      await expect(button).toBeDisabled();
      await expect(page.getByText("回到来源重新导出", { exact: true }).filter({ visible: true })).toBeVisible();
      const record = await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(record).toMatchObject({ status: "EXPIRED", errorCode: "EXPORT_FILE_UNAVAILABLE" });
      receipts.push({ path, httpStatus: refused.status(), error: error.code, receiptStatus: record.status,
        fileName: job.fileName, expectedBytes: job.sizeBytes, storedBytes: (await storage.get(job.objectKey)).length });
    }
    const path = info.outputPath("export-delivery-receipts.json");
    await writeFile(path, JSON.stringify(receipts, null, 2));
    await info.attach("export-delivery-receipts", { path, contentType: "application/json" });
  });
}
