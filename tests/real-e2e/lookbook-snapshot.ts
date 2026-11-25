import { expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Queue } from "../../apps/worker/node_modules/bullmq";
import { EXPORT_QUEUE_NAME } from "../../packages/shared/src";

interface Receipt {
  id: string;
  status: string;
  fileName: string | null;
  lookbookVersion: { collectionName: string; lookCount: number };
}

export async function verifyLookbookSnapshot(page: Page, info: TestInfo, projectId: string, collectionId: string) {
  const redis = process.env.REDIS_URL;
  if (process.env.TRIAL_E2E !== "1" || redis !== "redis://127.0.0.1:26379" ||
    !/^fashion-trial(?:-[a-z0-9-]+)?$/u.test(process.env.TRIAL_COMPOSE_PROJECT ?? "")) {
    throw new Error("暂停导出队列需要隔离验收环境");
  }
  const queue = new Queue(EXPORT_QUEUE_NAME, { connection: { url: redis } });
  const api = async (path: string, method = "GET", data?: unknown, key?: string) => {
    const response = await page.request.fetch(`/api${path}`, { method, data,
      headers: { Origin: "http://localhost:4300", ...(key ? { "Idempotency-Key": key } : {}) } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const series = `/collections/${collectionId}`;
  const firstTitle = "松影 · 冬季订货稿", nextTitle = "松影 · 春季修订稿";
  const request = { sourceType: "collection", collectionId, format: "pdf", quality: "standard" };
  const lookCount = async () => (await api(`${series}/consistency?view=looks`)).looks.length as number;
  const changeSeries = async (name: string, projectName: string, hex: string, colorName: string) => {
    const previous = await api(series);
    await api(series, "PATCH", { name, expectedName: previous.name });
    await api(`${series}/dna`, "PATCH", { expectedUpdatedAt: previous.dna.updatedAt, palette: [{ hex, name: colorName }] });
    await api(`/projects/${projectId}`, "PATCH", { name: projectName });
  };
  const receipts: Receipt[] = [];
  const count = await lookCount();
  try {
    expect(await queue.isPaused()).toBe(false);
    await queue.pause();
    try {
      await changeSeries(firstTitle, "冬季订货企划", "#1D365B", "冬季靛蓝");
      await page.goto(`/${projectId}?collectionId=${collectionId}`);
      await page.getByRole("dialog", { name: "系列工作台", exact: true }).getByRole("button", { name: "导出 PDF", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "导出成果", exact: true });
      const [accepted] = await Promise.all([
        page.waitForResponse(res => new URL(res.url()).pathname === "/api/exports" && res.request().method() === "POST"),
        dialog.getByRole("button", { name: "导出当前系列", exact: true }).click(),
      ]);
      expect(accepted.ok()).toBe(true);
      const first: Receipt = await accepted.json();
      const originalKey = accepted.request().headers()["idempotency-key"];
      expect(originalKey).toBeTruthy();
      expect(first).toMatchObject({ status: "queued", lookbookVersion: { collectionName: firstTitle, lookCount: count } });
      const version = dialog.getByRole("region", { name: "样册版本" });
      await expect(version).toContainText(firstTitle);
      await changeSeries(nextTitle, "春季修订企划", "#AC4C36", "春季赤陶");
      await api(`${series}/looks`, "POST", { variationAxis: "garmentType", slotKey: "spring-contrast-look",
        garmentType: { code: "custom", label: "春季拼接款" } }, randomUUID());
      await expect.poll(lookCount, { timeout: 90_000 }).toBe(count + 1);
      const replay = await api("/exports", "POST", request, originalKey);
      expect(replay.id).toBe(first.id);
      expect(replay.lookbookVersion).toEqual(first.lookbookVersion);
      const second: Receipt = await api("/exports", "POST", request, randomUUID());
      expect(second.id).not.toBe(first.id);
      expect(second).toMatchObject({ status: "queued", lookbookVersion: { collectionName: nextTitle, lookCount: count + 1 } });
      receipts.push(first, second);
      const list = await api(`/exports?${new URLSearchParams({ projectId, sourceType: "collection", sourceId: collectionId })}`);
      for (const job of receipts) {
        const detail = await api(`/exports/${job.id}`);
        expect(detail).toMatchObject({ status: "queued", lookbookVersion: job.lookbookVersion });
        expect(list.items.filter((item: Receipt) => item.id === job.id)).toMatchObject([{ lookbookVersion: job.lookbookVersion }]);
        for (const view of [job, detail, list, replay]) {
          expect(JSON.stringify(view)).not.toMatch(/lookbookSnapshot|s3:\/\//u);
        }
      }
      await expect(version).toContainText(firstTitle);
    } finally { await queue.resume(); }
  } finally { await queue.close(); }
  for (const [index, job] of receipts.entries()) {
    await expect.poll(async () => (await api(`/exports/${job.id}`)).status, { timeout: 90_000 }).toBe("succeeded");
    const detail: Receipt = await api(`/exports/${job.id}`);
    expect(detail.fileName).toContain(job.lookbookVersion.collectionName);
    const ticket = await api(`/exports/${job.id}/download`);
    const file = await page.request.get(ticket.url);
    expect(file.ok()).toBe(true);
    const pdf = await file.body();
    // PDFKit embeds the cover once and each look once on its spread.
    expect(pdf.toString("latin1").match(/\/Subtype\s+\/Image\b/gu)?.length).toBe(job.lookbookVersion.lookCount + 1);
    const label = index === 0 ? "accepted-winter" : "revised-spring";
    const path = info.outputPath(label + ".pdf");
    await writeFile(path, pdf);
    await info.attach(label, { path, contentType: "application/pdf" });
  }
}
