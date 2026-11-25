import { expect, test, type Page } from "@playwright/test";
import type { CollectionDetail, CollectionDna } from "../../apps/web/src/modules/board/generation/collection-types";
import { PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { prepareZhiya } from "./zhiya-fixture";

const endpoint = "**/api/collections/collection-1";
const v1 = "2026-11-25T09:00:00.001Z", v2 = "2026-11-25T09:00:00.002Z";
async function setup(page: Page, status: CollectionDna["extractionStatus"]) {
  await prepareZhiya(page, { realClock: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
  const dna: CollectionDna = { extractionStatus: status, extractionRetryable: status === "failed",
    fabrics: [], locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false },
    moodWords: [], palette: [], referenceFileIds: [], signatureDetails: [], silhouettes: [], updatedAt: v1 };
  const detail: CollectionDetail = { id: "collection-1", name: "松影", projectId: PROJECT, hero: { assetId: "asset-front",
    thumbnailUrl: null, url: "/visual-garment.svg" }, createdAt: v1, updatedAt: v1, sourceGarmentType: null, dna };
  return { detail, open: () => page.goto(`/${PROJECT}?collectionId=collection-1`) };
}

test("较早开始的提取查询晚于手工锁色回执，仍显示锁色并按新版本保存", async ({ page }) => {
  const { detail, open } = await setup(page, "running");
  let reads = 0, released = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const outdated = structuredClone(detail);
  await page.route(endpoint, async route => {
    if (++reads === 2) {
      await held;
      try { await route.fulfill({ json: outdated }); } finally { released = true; }
    } else { await route.fulfill({ json: detail }); }
  });
  const writes: Record<string, unknown>[] = [];
  await page.route(endpoint + "/dna", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    return route.fulfill({ json: { ...detail.dna, ...body, updatedAt: writes.length === 1 ? v2 : "2026-11-25T09:00:00.003Z", extractionStatus: "manual" } });
  });
  await open();
  const palette = page.locator("section").filter({ has: page.getByRole("heading", { name: "色板", exact: true }) }).last();
  const added = [{ name: "墨蓝", hex: "#293f52" }];
  // Fix the values on the first UI turn so the autosave captures a single edit.
  await expect.poll(() => reads).toBe(2);
  try {
    await palette.getByRole("button", { name: "添加颜色" }).click();
    await palette.getByRole("textbox", { name: "颜色 1 名称" }).fill("墨蓝");
    await palette.getByLabel("色板颜色 1", { exact: true }).fill("#293f52");
    await palette.getByRole("button", { name: "锁定", exact: true }).click();
    await expect.poll(() => writes.at(-1)?.locks).toMatchObject({ palette: true });
    await expect(page.getByText(/当前资料按手工编辑保存/u)).toBeVisible();
  } finally { release(); }
  await expect.poll(() => released).toBe(true);
  await expect(palette.getByRole("textbox", { name: "颜色 1 名称" })).toHaveValue("墨蓝");
  await expect(palette.getByRole("button", { name: "解锁" })).toHaveAttribute("aria-pressed", "true");
  const count = writes.length;
  await page.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" }).fill("羊毛");
  await expect.poll(() => writes.length).toBe(count + 1);
  expect(writes.at(-1)).toMatchObject({ palette: added, locks: { palette: true }, fabrics: ["羊毛"],
    expectedUpdatedAt: count === 1 ? v2 : "2026-11-25T09:00:00.003Z" });
});

test("进入导出后暂停提取轮询，返回后读取服务端已完成的资料", async ({ page }) => {
  const { detail, open } = await setup(page, "running");
  let reads = 0;
  await page.route(endpoint, route => { reads++; return route.fulfill({ json: detail }); });
  await page.route("**/api/exports/capabilities", route => route.fulfill({ json: { downloadLinkHours: 24 } }));
  await page.route("**/api/exports?**", route => route.fulfill({ json: { items: [] } }));
  await open();
  await expect.poll(() => reads).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "导出 PDF" }).click();
  const back = page.getByRole("button", { name: "返回工作区" });
  await expect(back).toBeVisible();
  const before = reads;
  await page.waitForTimeout(3300);
  expect(reads).toBe(before);
  const complete = { ...detail, dna: { ...detail.dna, updatedAt: v2, extractionStatus: "ready", fabrics: ["棉麻"] } };
  await page.route(endpoint, route => { reads++; return route.fulfill({ json: complete }); });
  await back.click();
  await expect(page.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" })).toHaveValue("棉麻");
  expect(reads).toBe(before + 1);
});

test("提取重试的响应丢失后，重试读取只发 GET 并显示恢复的资料", async ({ page }) => {
  const { detail, open } = await setup(page, "failed");
  let reads = 0, attempts = 0;
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: reads === 1 ? detail : { ...detail, dna: { ...detail.dna, updatedAt: v2, extractionStatus: "ready", moodWords: ["复古"] } } });
  });
  await page.route(endpoint + "/dna/extraction", route => {
    attempts++;
    expect(route.request().postDataJSON()).toEqual({ expectedUpdatedAt: v1 });
    return route.fulfill({ status: 503, json: { message: "提取回执暂未送达" } });
  });
  await open();
  await page.getByRole("button", { name: "重试提取", exact: true }).click();
  await expect(page.getByText("提取回执暂未送达", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "重试读取", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "情绪关键词，以逗号或换行分隔" })).toHaveValue("复古");
  await expect(page.getByRole("button", { name: "重试读取" })).toHaveCount(0);
  expect({ reads, attempts }).toEqual({ reads: 2, attempts: 1 });
});
