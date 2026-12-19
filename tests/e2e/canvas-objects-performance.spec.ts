import { openCanvasFunction } from "./canvas-function-navigation";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { canvasAction } from "./canvas-workspace-controls";
import { samplePointerPan } from "./canvas-performance-sample";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";

test.skip(process.env.OBJECTS_PERF !== "1", "单独测量对象面板的白板响应");
test.setTimeout(120_000);
test.use({ trace: "off", video: "off" });

test("100 对象白板在对象目录关闭和展开时的原生平移响应", async ({ page, browser }, info) => {
  const state = await prepareZhiya(page, { realClock: true, count: 100 });
  await loadZhiya(page); await canvasAction(page, "查看全图");
  expect(await page.evaluate(() => Boolean((Date as DateConstructor & { isFake?: boolean }).isFake))).toBe(false);
  await page.waitForTimeout(1200);
  const baseline = await samplePointerPan(page);
  await openCanvasFunction(page, "画布对象");
  const panel = page.getByRole("region", { name: "画布对象", exact: true });
  await expect(panel.locator("[data-canvas-object-id]")).toHaveCount(100);
  await canvasAction(page, "查看全图"); await page.waitForTimeout(1200);
  const objectsOpen = await samplePointerPan(page);
  const report = {
    measuredAt: new Date().toISOString(), browser: browser.version(), headless: info.project.use.headless !== false,
    environment: await page.evaluate(() => ({ userAgent: navigator.userAgent, dpr: devicePixelRatio, cpuThreads: navigator.hardwareConcurrency })),
    objectCount: 100, objects: "30 张图片、60 份文字素材、10 张色卡", durationPerSampleSeconds: 30,
    setup: "使用原生时钟和 rAF，对象目录关闭及展开时各连续平移 30 秒。使用本地受控接口，关闭 trace 与录屏。",
    baseline, objectsOpen,
    passed: [baseline, objectsOpen].every(result => result.fps >= 58 && result.over33_3Percent < 1),
  };
  await mkdir("output/playwright/canvas-objects", { recursive: true });
  await writeFile("output/playwright/canvas-objects/performance.json", JSON.stringify(report, null, 2), "utf8");
  expect(state.mutations).toEqual([]); expect(state.errors).toEqual([]);
  expect(report.passed, JSON.stringify({ baseline: { fps: baseline.fps, longFrames: baseline.over33_3Percent }, objectsOpen: { fps: objectsOpen.fps, longFrames: objectsOpen.over33_3Percent } })).toBe(true);
});
