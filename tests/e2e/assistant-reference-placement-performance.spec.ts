import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  assistantImageUploadFixture,
  chatImageBytes,
} from "./assistant-image-upload-fixture";
import { canvasAction } from "./canvas-workspace-controls";
import { sampleCanvasPan, sampleFrames } from "./canvas-performance-sample";

test.skip(
  process.env.REFERENCE_PREVIEW_PERF !== "1",
  "单独测量参考预览与返回画布的响应",
);
test.setTimeout(150_000);
test.use({ trace: "off", video: "off" });

test("100对象白板中缩放参考图片，再返回原画布", async ({
  page,
  browser,
}, info) => {
  const state = await assistantImageUploadFixture(page, {
    count: 100,
    referenceSize: { width: 600, height: 800 },
  });
  await state.open();
  await page
    .getByLabel("选择助手参考图片")
    .setInputFiles({
      name: "外套参考.png",
      mimeType: "image/png",
      buffer: chatImageBytes,
    });
  const chip = page
    .getByLabel("正在讨论", { exact: true })
    .locator("[data-assistant-reference-id]");
  await expect(chip).toHaveCount(1);
  await expect(page.getByLabel("待加入的参考图片")).toHaveCount(0);
  await canvasAction(page, "查看全图");
  await page.waitForTimeout(1200);
  const baseline = await sampleCanvasPan(page);
  await chip.getByRole("button", { name: "外套参考.png", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "参考图片预览",
    exact: true,
  });
  await dialog.getByRole("button", { name: "原始大小", exact: true }).click();
  const box = await dialog.boundingBox();
  if (!box) throw new Error("预览尚未显示");
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  const preview = await sampleFrames(
    page,
    async (until) => {
      let step = 0;
      while (Date.now() < until) {
        await page.mouse.wheel(0, step++ % 2 ? 30 : -30);
        await page.waitForTimeout(80);
      }
    },
    "wheel",
  );
  await dialog.getByRole("button", { name: "关闭预览", exact: true }).click();
  await canvasAction(page, "查看全图");
  await page.waitForTimeout(1200);
  const returned = await sampleCanvasPan(page);
  const report = {
    measuredAt: new Date().toISOString(),
    browser: browser.version(),
    headless: info.project.use.headless !== false,
    environment: await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      dpr: devicePixelRatio,
      cpuThreads: navigator.hardwareConcurrency,
    })),
    objectCount: 100,
    durationPerSampleSeconds: 30,
    setup:
      "原生时钟/rAF，单worker，100对象保留挂载；参考不增加画布对象，三组为打开前平移/预览滚轮缩放/关闭后平移；本地受控API，无模型调用",
    baseline,
    preview,
    returned,
    passed: [baseline, preview, returned].every(
      (value) => value.fps >= 58 && value.over33_3Percent < 1,
    ),
  };
  await mkdir("output/playwright/assistant-reference-placement", {
    recursive: true,
  });
  await writeFile(
    "output/playwright/assistant-reference-placement/performance.json",
    JSON.stringify(report, null, 2),
    "utf8",
  );
  expect(state.placements).toEqual([]);
  expect(state.sends).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(
    report.passed,
    JSON.stringify(
      [baseline, preview, returned].map((value) => ({
        fps: value.fps,
        longFrames: value.over33_3Percent,
      })),
    ),
  ).toBe(true);
});
