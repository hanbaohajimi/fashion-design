import { openCanvasFunction } from "./canvas-function-navigation";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { generatedFilesFixture } from "./generated-files-fixture";
import { assistantTool, loadZhiya } from "./zhiya-fixture";
import { canvasAction } from "./canvas-workspace-controls";
import { sampleCanvasOrList } from "./canvas-performance-sample";

test.skip(process.env.GENERATED_FILES_PERF !== "1", "单独测量文件浏览和关闭后的白板响应");
test.setTimeout(150_000);
test.use({ trace: "off", video: "off" });

test("100对象白板与120项生成文件浏览，关闭后恢复平移", async ({ page, browser }, info) => {
  const state = await generatedFilesFixture(page, { count: 120, canvasCount: 100 });
  await loadZhiya(page); await canvasAction(page, "查看全图"); await page.waitForTimeout(1200);
  expect(await page.evaluate(() => Boolean((Date as DateConstructor & { isFake?: boolean }).isFake))).toBe(false);
  const before = await sampleCanvasOrList(page);
  const begin = Date.now();
  await openCanvasFunction(page, "生成文件");
  const panel = page.getByRole("dialog", { name: "生成文件", exact: true });
  await expect(panel.locator("[data-generated-file-id]")).toHaveCount(30);
  const firstPageMs = Date.now() - begin;
  for (const count of [60, 90, 120]) { await panel.getByRole("button", { name: "加载更多文件", exact: true }).click(); await expect(panel.locator("[data-generated-file-id]")).toHaveCount(count); }
  await panel.getByLabel("生成文件列表", { exact: true }).evaluate(element => { element.scrollTop = 0; });
  await page.waitForTimeout(800);
  const list = await sampleCanvasOrList(page, panel.getByLabel("生成文件列表", { exact: true }));
  await panel.getByRole("button", { name: "关闭生成文件", exact: true }).click();
  await expect(panel).toHaveCount(0); await expect(assistantTool(page)).toBeVisible();
  await canvasAction(page, "查看全图"); await page.waitForTimeout(1200);
  const after = await sampleCanvasOrList(page);
  const report = { measuredAt: new Date().toISOString(), browser: browser.version(), headless: info.project.use.headless !== false,
    environment: await page.evaluate(() => ({ userAgent: navigator.userAgent, dpr: devicePixelRatio, cpuThreads: navigator.hardwareConcurrency })),
    canvasObjects: 100, fileRows: 120, secondsPerSample: 30, firstPageMs,
    setup: "原生时钟和rAF，先平移白板、再滚动120项文件、关闭后继续平移，各30秒；单worker，无trace、录屏或并行检查；受控API和图片，无模型调用",
    before, list, after, passed: [before, list, after].every(result => result.fps >= 58 && result.over33_3Percent < 1) };
  await mkdir("output/playwright/generated-files", { recursive: true });
  await writeFile("output/playwright/generated-files/performance.json", JSON.stringify(report, null, 2), "utf8");
  expect(state.mutations).toEqual([]); expect(state.errors).toEqual([]);
  expect(report.passed, JSON.stringify({ before: { fps: before.fps, long: before.over33_3Percent }, list: { fps: list.fps, long: list.over33_3Percent }, after: { fps: after.fps, long: after.over33_3Percent } })).toBe(true);
});
