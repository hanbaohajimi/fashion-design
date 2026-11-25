import { expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID, createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { generatedAudioBytes, generatedVideoBytes } from "../e2e/generated-media-fixture";
import { openCanvasFunction } from "../e2e/canvas-function-navigation";
import { S3ThumbnailStorage } from "../../apps/worker/src/storage";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function verifyProjectCopyRecovery(page: Page, info: TestInfo, unrelatedProjectId: string) {
  if (process.env.TRIAL_E2E !== "1" || process.env.S3_ENDPOINT !== "http://127.0.0.1:29000" ||
    new URL(process.env.DATABASE_URL ?? "").pathname !== "/fashion_trial") {
    throw new Error("媒体复制与源项目软删除验证仅在隔离试用环境运行");
  }
  const { prisma } = await import("../../packages/db/dist/src/client.js");
  const storage = new S3ThumbnailStorage();
  const api = async (path: string, method = "GET", data?: unknown, key: string = randomUUID()) => {
    const response = await page.request.fetch(`/api${path}`, { method, data,
      headers: { Origin: "http://localhost:4300", "Idempotency-Key": key } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  const sourceName = "原项目媒体验收";
  const { id: sourceId } = await api("/projects", "POST", { name: sourceName });
  const source = await prisma.project.findUniqueOrThrow({ where: { id: sourceId }, include: { workspace: true } });
  const ownerId = source.workspace.ownerId;
  const show = await prisma.runwayShow.create({ data: { ownerId, projectId: sourceId, title: "复制前原始制作", requestKey: randomUUID(), draft: {} } });
  const run = await prisma.runwayRun.create({ data: { userId: ownerId, projectId: sourceId, showId: show.id, requestKey: randomUUID(),
    inputSnapshot: {}, modelSnapshot: { mode: "live" }, status: "SUCCEEDED" } });
  const samples = [
    { originalName: "秋冬成片.mp4", mimeType: "video/mp4", bytes: generatedVideoBytes, kind: "FINAL_VIDEO", element: "video" },
    { originalName: "秋冬配乐.wav", mimeType: "audio/wav", bytes: generatedAudioBytes(), kind: "MUSIC", element: "audio" },
  ] as const;
  const media = [];
  for (const [index, sample] of samples.entries()) {
    const objectKey = `trial/project-copy/${sourceId}/${index}`;
    await storage.put(objectKey, sample.bytes, sample.mimeType);
    const placed = await prisma.runwayMedia.create({ data: { runId: run.id, projectId: sourceId, kind: sample.kind,
      objectKey, mimeType: sample.mimeType, sha256: digest(sample.bytes), originalName: sample.originalName,
      sizeBytes: sample.bytes.length, durationMs: 2000, width: index === 0 ? 240 : null, height: index === 0 ? 160 : null, source: {} } });
    await api(`/projects/${sourceId}/canvas/commands`, "POST", {
      type: "place_generated_media", mutationId: randomUUID(), mediaId: placed.id, position: { x: 200 + index * 450, y: 100 },
    });
    media.push({ ...sample, id: placed.id });
  }

  const sent: string[] = [];
  let admitted: string | undefined;
  const copyEndpoint = `**/api/projects/${sourceId}/duplicate`;
  await page.route(copyEndpoint, async route => {
    sent.push(route.request().headers()["idempotency-key"] ?? "");
    if (sent.length === 1) {
      const response = await route.fetch();
      expect(response.ok(), await response.text()).toBe(true);
      admitted = (await response.json()).id;
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  const clickCopy = async () => {
    await page.getByLabel(`${sourceName} 项目操作`, { exact: true }).click();
    await page.getByRole("button", { name: "创建副本", exact: true }).click();
  };
  const countBefore = await prisma.project.count({ where: { wsId: source.wsId } });
  await page.goto("/projects");
  await clickCopy();
  await expect.poll(() => admitted).toBeTruthy();
  if (!admitted) throw new Error("服务端没有保存项目副本");
  const copyId = admitted;
  await page.reload();
  const recovered = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${sourceId}/duplicate`);
  await clickCopy();
  expect((await (await recovered).json()).id).toBe(copyId);
  expect(sent[0]).toBeTruthy();
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(await prisma.project.count({ where: { wsId: source.wsId } })).toBe(countBefore + 1);
  await page.unroute(copyEndpoint);

  await api(`/projects/${sourceId}`, "DELETE");
  const replay = await api(`/projects/${sourceId}/duplicate`, "POST", {}, sent[0]);
  expect(replay.id).toBe(copyId);
  expect(await prisma.runwayShow.count({ where: { projectId: copyId } })).toBe(0);
  expect(await prisma.runwayRun.count({ where: { projectId: copyId } })).toBe(0);
  const copiedAgain = await api(`/projects/${copyId}/duplicate`, "POST", {});
  await api(`/projects/${copyId}`, "DELETE");
  const liveId: string = copiedAgain.id;
  const copiedGraph = await api(`/projects/${liveId}/workflow/sync`);
  const handles = copiedGraph.nodes.filter((node: { type: string }) => node.type === "media");
  expect(handles).toHaveLength(2);

  await page.goto(`/${liveId}`);
  await openCanvasFunction(page, "生成文件");
  const files = page.getByRole("dialog", { name: "生成文件", exact: true });
  const verified = [];
  for (const sample of media) {
    const route = `/api/projects/${liveId}/runway/media/${sample.id}/content`;
    const range = await page.request.get(route, { headers: { Range: "bytes=0-31" } });
    expect(range.status()).toBe(206);
    expect(await range.body()).toEqual(sample.bytes.subarray(0, 32));
    expect((await page.request.get(`/api/projects/${unrelatedProjectId}/runway/media/${sample.id}/content`)).status()).toBe(404);
    await files.locator(`[data-file-preview="runway:${sample.id}"]`).click();
    const player = files.locator(sample.element);
    await expect.poll(() => player.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThan(0);
    await player.evaluate(async (element: HTMLMediaElement) => {
      element.muted = true;
      await element.play();
    });
    await expect.poll(() => player.evaluate((element: HTMLMediaElement) => element.currentTime)).toBeGreaterThan(0);
    const ready = page.waitForEvent("download");
    await files.getByRole("button", { name: `下载 ${sample.originalName}`, exact: true }).click();
    const download = await ready;
    expect(download.suggestedFilename()).toBe(sample.originalName);
    const file = info.outputPath(sample.originalName);
    await download.saveAs(file);
    expect(await readFile(file)).toEqual(sample.bytes);
    verified.push({ name: sample.originalName, sha256: digest(sample.bytes), rangeResponse: range.status() });
    await files.getByRole("button", { name: "返回文件列表", exact: true }).click();
  }
  const path = info.outputPath("project-copy-recovery.json");
  await writeFile(path, JSON.stringify({ sourceId, copyId, copiedAgain: liveId, replayedRequests: sent.length,
    createdAfterRetry: 1, media: verified }, null, 2));
  await info.attach("project-copy-recovery", { path, contentType: "application/json" });
}
