import { expect, type Page, type TestInfo } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { chooseValue, valueControl } from "../e2e/choice-control";

export async function verifyLookSimilarityRetry(page: Page, info: TestInfo, projectId: string, collectionId: string) {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
  const composeProject = process.env.TRIAL_COMPOSE_PROJECT ?? "";
  if (process.env.TRIAL_E2E !== "1" || databaseUrl.host !== "127.0.0.1:25432" ||
    databaseUrl.pathname !== "/fashion_trial" || !/^fashion-trial(?:-[a-z0-9-]+)?$/u.test(composeProject)) {
    throw new Error("故障注入需要隔离验收项目");
  }
  const { prisma } = await import("../../packages/db/dist/src/client.js");
  const redis = `${composeProject}-redis-1`;
  const where = { collectionId };
  const pairs = () => prisma.collectionLookSimilarity.findMany({ where,
    select: { leftAssetId: true, rightAssetId: true, score: true }, orderBy: [{ leftAssetId: "asc" }, { rightAssetId: "asc" }] });
  const reads = () => prisma.collectionLook.findMany({ where, orderBy: { ordinal: "asc" } });
  const dispatches = () => prisma.workflowOutbox.findMany({ where: { projectId, eventType: "collection.similarity.dispatch" } });
  const generationTasks = () => prisma.generationTask.count({ where: { projectId } });
  const source = await prisma.designAsset.findFirstOrThrow({
    where: { projectId, collectionLook: { is: { collectionId, isHero: false } } },
    select: { id: true, url: true },
  });
  await expect.poll(async () => (await pairs()).length).toBe(1);
  const before = await pairs();
  const series = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await page.goto(`/${projectId}?collectionId=${collectionId}`);
  await series.getByRole("tab", { name: "系列扩展", exact: true }).click();
  const brokenUrl = `s3://trial-unavailable/${randomUUID()}`;
  // Only the throwaway project's previous look points to a missing object. Its bytes stay in MinIO.
  await prisma.designAsset.update({ where: { id: source.id, projectId }, data: { url: brokenUrl } });
  const card = series.getByRole("article").filter({ has: page.getByRole("img", { name: "背心", exact: true }) });
  try {
    await chooseValue(valueControl(series, "服装类型"), "vest");
    await series.getByRole("button", { name: "生成", exact: true }).click();
    await expect(card.getByRole("button", { name: "重新分析", exact: true })).toBeVisible({ timeout: 90_000 });
    expect(await pairs()).toEqual(before);
  } finally {
    await prisma.designAsset.update({ where: { id: source.id, url: brokenUrl, projectId }, data: { url: source.url } });
  }
  const failed = (await reads()).find(look => look.analysisStatus === "FAILED");
  if (!failed || failed.isHero || failed.designAssetId === source.id) throw new Error("新的扩展款未出现预期失败");
  const assetId = failed.designAssetId;
  const imageHash = async () => {
    const image = await page.request.get(`/api/design-assets/${assetId}/content?inline=1`);
    expect(image.ok()).toBe(true);
    return createHash("sha256").update(await image.body()).digest("hex");
  };
  const originalBytes = await imageHash();
  const taskCount = await generationTasks();
  expect(await dispatches()).toHaveLength(0);
  const retryPath = `/api/collections/${collectionId}/looks/${assetId}/similarity/retry`;
  const failedVersion = failed.updatedAt.toISOString();
  execFileSync("docker", ["pause", redis]);
  try {
    const [accepted] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === retryPath && response.request().method() === "POST"),
      card.getByRole("button", { name: "重新分析", exact: true }).click(),
    ]);
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON()).toEqual({ expectedUpdatedAt: failedVersion });
    const receipt = await accepted.json();
    expect(receipt).toMatchObject({ assetId, analysisStatus: "pending" });
    await expect(card.getByText("参考相似度待分析", { exact: true })).toBeVisible();
    // Replay the same designer action as another tab while Redis is unavailable.
    const replay = await page.request.post(retryPath, { headers: { Origin: "http://localhost:4300" },
      data: { expectedUpdatedAt: failedVersion } });
    expect(replay.status()).toBe(202);
    expect(await replay.json()).toEqual(receipt);
    expect(await dispatches()).toHaveLength(1);
    expect(await pairs()).toEqual(before);
    const copyResponse = await page.request.post(`/api/projects/${projectId}/duplicate`, {
      data: {}, headers: { Origin: "http://localhost:4300", "Idempotency-Key": randomUUID() },
    });
    expect(copyResponse.ok()).toBe(true);
    const copy = await copyResponse.json() as { id: string };
    const snapshot = await prisma.collection.findFirstOrThrow({
      where: { projectId: copy.id }, include: { looks: true, similarities: true },
    });
    expect(snapshot.looks.find(look => look.ordinal === failed.ordinal)).toMatchObject({
      analysisStatus: "FAILED", analysisAttemptId: null,
    });
    expect(snapshot.similarities.map(pair => pair.score)).toEqual(before.map(pair => pair.score));
    expect(await prisma.workflowOutbox.count({ where: { projectId: copy.id, eventType: "collection.similarity.dispatch" } })).toBe(0);
  } finally {
    execFileSync("docker", ["unpause", redis]);
  }
  await expect(card.getByText(/^最低参考相似度 /u)).toBeVisible({ timeout: 90_000 });
  const after = await pairs();
  const looks = await reads();
  expect(after).toHaveLength(3);
  for (const pair of before) expect(after).toContainEqual(pair);
  expect(looks).toHaveLength(3);
  for (const look of looks) {
    const scores = after.filter(pair => pair.leftAssetId === look.designAssetId || pair.rightAssetId === look.designAssetId);
    expect(scores).toHaveLength(2);
    expect(look.analysisStatus).toBe("READY");
    expect(look.similarityScore).toBe(Math.min(...scores.map(pair => pair.score)));
  }
  const recovered = looks.find(look => look.designAssetId === assetId);
  expect(recovered?.analysisAttemptId).toBeTruthy();
  const delivered = await dispatches();
  expect(delivered).toMatchObject([{ status: "completed", payload: {
    analysisAttemptId: recovered?.analysisAttemptId, collectionId, designAssetId: assetId,
  } }]);
  const finalBytes = await imageHash();
  const finalTaskCount = await generationTasks();
  expect(finalBytes).toBe(originalBytes);
  expect(finalTaskCount).toBe(taskCount);
  await card.screenshot({ path: info.outputPath("recovered-look.png") });
  const receiptPath = info.outputPath("similarity-retry.json");
  await writeFile(receiptPath, JSON.stringify({
    assetId, sha256Before: originalBytes, sha256After: finalBytes, attemptId: recovered?.analysisAttemptId,
    generationTasksBefore: taskCount, generationTasksAfter: finalTaskCount,
    dispatchCount: delivered.length, failedVersion, before, after,
  }, null, 2));
  await info.attach("similarity-retry", { contentType: "application/json", path: receiptPath });
}
