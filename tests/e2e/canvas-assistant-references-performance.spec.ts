import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { canvasAction } from "./canvas-workspace-controls";
import { samplePointerPan } from "./canvas-performance-sample";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test.skip(process.env.REFERENCE_PERF !== "1", "单独测量多素材引用时的白板响应");
test.setTimeout(120_000);
test.use({ trace: "off", video: "off" });

test("100 对象白板在无引用和 16 项引用时的实际平移响应", async ({ page, browser }, info) => {
  const state = await prepareZhiya(page, { realClock: true, count: 100 });
  await loadZhiya(page);
  await openZhiya(page);
  await canvasAction(page, "查看全图");
  expect(await page.evaluate(() => Boolean((Date as DateConstructor & { isFake?: boolean }).isFake))).toBe(false);
  await page.waitForTimeout(1200);
  const baseline = await samplePointerPan(page);
  await page.getByRole("button", { name: "添加素材", exact: true }).click();
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "添加引用", exact: true });
  for (let i = 0; i < 16; i++) await picker.getByRole("checkbox").nth(i).check();
  await picker.getByRole("button", { name: "使用所选引用", exact: true }).click();
  await expect(page.getByLabel("正在讨论", { exact: true }).locator("[data-assistant-reference-id]")).toHaveCount(16);
  await canvasAction(page, "查看全图");
  await page.waitForTimeout(1200);
  const references = await samplePointerPan(page);
  const report = {
    measuredAt: new Date().toISOString(), browser: browser.version(), headless: info.project.use.headless !== false,
    environment: await page.evaluate(() => ({ userAgent: navigator.userAgent, dpr: devicePixelRatio, cpuThreads: navigator.hardwareConcurrency })),
    objectCount: 100, objects: "30 张图片、60 份文字素材、10 张色卡", durationPerSampleSeconds: 30,
    setup: "同一聊天分别使用 0 项和 16 项引用。每组从画布空白处开始，连续平移 30 秒，使用原生时钟和 rAF 测量。",
    baseline, references, passed: references.fps >= 58 && references.over33_3Percent < 1,
  };
  await mkdir("output/playwright/canvas-assistant-references", { recursive: true });
  await writeFile("output/playwright/canvas-assistant-references/performance.json", JSON.stringify(report, null, 2), "utf8");
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(report.passed, `FPS ${references.fps.toFixed(2)}，长帧 ${references.over33_3Percent.toFixed(2)}%`).toBe(true);
});
