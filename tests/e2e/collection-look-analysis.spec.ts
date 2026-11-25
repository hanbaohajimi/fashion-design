import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { CollectionLook } from "../../apps/web/src/modules/board/generation/collection-types";
import { PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { prepareZhiya } from "./zhiya-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";

test("系列扩展只在可见时读取款式摘要，分析失败保留原款成绩和新款图片", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  const data = workspaceFixture();
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  let reads = 0, blocked = false;
  let phase: CollectionLook["analysisStatus"] = "pending";
  const base: CollectionLook = {
    assetId: "original", analysisStatus: "ready", isHero: false, ordinal: 2,
    garmentType: { code: "coat", label: "大衣" }, slotKey: null, similarityScore: 0.81, warningIgnored: true,
    url: "/prototype-assets/impeccable/coat-original.png", thumbnailUrl: null, variationAxis: "garmentType",
  };
  await page.route("**/api/collections/collection-1/consistency**", route => {
    expect(new URL(route.request().url()).searchParams.get("view")).toBe("looks");
    reads++;
    if (blocked) return route.fulfill({ status: 503, json: { message: "分析状态暂时不可读" } });
    return route.fulfill({ json: { referenceLabel: "参考相似度", looks: [
      { ...base, isHero: true, ordinal: 1, assetId: "hero" }, base,
      { ...base, assetId: "latest", ordinal: 3, analysisStatus: phase, similarityScore: phase === "ready" ? 0.63 : null,
        warningIgnored: false, garmentType: { code: "jacket", label: "夹克" }, url: "/lookbook/look-02.webp" },
    ] } });
  });
  await page.goto(`/${PROJECT}?collectionId=collection-1`);
  const workbench = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(workbench.getByRole("tab", { name: "设计方向" })).toBeVisible();
  expect(reads).toBe(0);
  const looks = workbench.getByRole("tab", { name: "系列扩展" });
  await looks.click();
  await expect(workbench.getByText("参考相似度待分析", { exact: true })).toBeVisible();
  await expect(workbench.getByText("最低参考相似度 0.81", { exact: true })).toBeVisible();
  await workbench.getByRole("tab", { name: "设计方向" }).click();
  const before = reads;
  phase = "running";
  await page.waitForTimeout(3250);
  expect(reads).toBe(before);
  await looks.click();
  await expect(workbench.getByText("正在计算参考相似度", { exact: true })).toBeVisible();
  blocked = true;
  const retry = workbench.getByRole("button", { name: "重新读取系列状态" });
  await expect(retry).toBeVisible();
  await expect(workbench.getByRole("img", { name: "夹克", exact: true })).toBeVisible();
  blocked = false; phase = "failed";
  await retry.click();
  await expect(workbench.getByText("参考相似度分析失败，款图已保留", { exact: true })).toBeVisible();
  await expect(workbench.getByText("最低参考相似度 0.81", { exact: true })).toBeVisible();
  const finished = reads;
  await page.waitForTimeout(3250);
  expect(reads).toBe(finished);
  expect(writes).toEqual([]);
  await mkdir("output/playwright/collection-look-analysis", { recursive: true });
  await workbench.screenshot({ path: "output/playwright/collection-look-analysis/last-successful-scores.png", animations: "disabled" });
});

test("重算回执断开后通过读取恢复进度，只对失败款提交一次", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  const data = workspaceFixture();
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  const version = "2026-11-25T01:02:03.000Z";
  const look = {
    assetId: "failed-look", analysisUpdatedAt: version, analysisStatus: "failed", isHero: false,
    ordinal: 2, garmentType: { code: "jacket", label: "夹克" }, slotKey: null, similarityScore: 0.68,
    warningIgnored: true, url: "/lookbook/look-02.webp", thumbnailUrl: null, variationAxis: "garmentType",
  };
  let retryPosts = 0;
  let summaryAvailable = true;
  let finish = false;
  let failedReadsAfterPost = 0;
  await page.route("**/api/collections/collection-1/consistency**", route => {
    if (!summaryAvailable) {
      failedReadsAfterPost++;
      return route.fulfill({ status: 503, json: { message: "读取暂时不可用" } });
    }
    const active = retryPosts > 0;
    return route.fulfill({ json: { referenceLabel: "参考相似度", looks: [look, {
      ...look, assetId: "hero", ordinal: 1, isHero: true,
    }].map(item => item.isHero || !active ? item : {
      ...item, analysisStatus: finish ? "ready" : "pending",
      analysisUpdatedAt: finish ? "2026-11-25T01:02:05.000Z" : "2026-11-25T01:02:04.000Z",
      similarityScore: finish ? 0.79 : item.similarityScore,
    }) } });
  });
  await page.route("**/api/collections/collection-1/looks/failed-look/similarity/retry", route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ expectedUpdatedAt: version });
    retryPosts++;
    summaryAvailable = false;
    return route.abort("connectionreset");
  });
  await page.goto(`/${PROJECT}?collectionId=collection-1`);
  const workbench = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await workbench.getByRole("tab", { name: "系列扩展", exact: true }).click();
  const card = workbench.getByRole("article").filter({ has: page.getByRole("img", { name: "夹克", exact: true }) });
  await expect(card.getByText("上次最低参考相似度 0.68")).toBeVisible();
  await card.getByRole("button", { name: "重新分析", exact: true }).click();
  const reread = card.getByRole("button", { name: "重新读取状态", exact: true });
  await expect(reread).toBeVisible();
  expect(failedReadsAfterPost).toBeGreaterThan(0);
  summaryAvailable = true;
  await reread.click();
  await expect(card.getByText("参考相似度待分析", { exact: true })).toBeVisible();
  await expect(card.getByText("上次最低参考相似度 0.68")).toBeVisible();
  finish = true;
  await expect(card.getByText("最低参考相似度 0.79", { exact: true })).toBeVisible();
  expect(retryPosts).toBe(1);
  expect(writes).toEqual([]);
});
