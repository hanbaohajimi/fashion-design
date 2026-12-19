import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { canvasAction } from "./canvas-workspace-controls";
import { sampleCanvasPan, sampleFrames } from "./canvas-performance-sample";
import {
  assistantImageUploadFixture,
  chatImageBytes,
} from "./assistant-image-upload-fixture";

test.skip(
  process.env.ASSISTANT_UPLOAD_PERF !== "1",
  "单独测量聊天参考图片准备时的输入与白板响应",
);
test.setTimeout(150_000);
test.use({ trace: "off", video: "off" });

test("100对象白板在准备图片期间输入，完成引用后继续平移", async ({
  page,
  browser,
}, info) => {
  const state = await assistantImageUploadFixture(page, { count: 100 });
  await state.open();
  await canvasAction(page, "查看全图");
  await page.waitForTimeout(1200);
  const baseline = await sampleCanvasPan(page);
  // A single sign request expires after 30s. Measure the full 30s across
  // signing and the subsequent PUT, keeping the reference pending throughout.
  const signing = Promise.withResolvers<undefined>();
  const transfer = Promise.withResolvers<undefined>();
  state.holdSign = signing.promise;
  state.holdPut = transfer.promise;
  await page
    .getByLabel("选择助手参考图片")
    .setInputFiles({
      name: "设计参考.png",
      mimeType: "image/png",
      buffer: chatImageBytes,
    });
  await expect.poll(() => state.sign.length).toBe(1);
  const input = page.getByRole("textbox", {
    name: "描述设计需求",
    exact: true,
  });
  await input.focus();
  const finishSigning = setTimeout(() => signing.resolve(undefined), 15_000);
  const preparing = await sampleFrames(
    page,
    async (until) => {
      let count = 0;
      while (Date.now() < until) {
        await input.pressSequentially("参考领型保留设计细节");
        if (++count % 12 === 0) await input.fill("参考领型保留设计细节");
        await page.waitForTimeout(100);
      }
      expect(state.puts).toEqual([chatImageBytes]);
      expect(state.complete).toHaveLength(0);
    },
    "input",
  ).finally(() => {
    clearTimeout(finishSigning);
    signing.resolve(undefined);
    transfer.resolve(undefined);
    state.holdSign = null;
    state.holdPut = null;
  });
  await expect(
    page
      .getByLabel("正在讨论", { exact: true })
      .locator("[data-assistant-reference-id]"),
  ).toHaveCount(1);
  await expect(page.getByLabel("待加入的参考图片")).toHaveCount(0);
  expect(state.sign).toHaveLength(1);
  expect(state.complete).toHaveLength(1);
  await canvasAction(page, "查看全图");
  await page.waitForTimeout(1200);
  const ready = await sampleCanvasPan(page);
  const report = {
    measuredAt: new Date().toISOString(),
    browser: browser.version(),
    headless: info.project.use.headless !== false,
    environment: await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      dpr: devicePixelRatio,
      cpuThreads: navigator.hardwareConcurrency,
    })),
    initialObjectCount: 100,
    durationPerSampleSeconds: 30,
    setup:
      "原生时钟/rAF，单 worker。100 个对象下分别测量上传前平移、等待签名和原图上传时持续输入、引用完成后平移。使用本地模拟接口。",
    baseline,
    preparing,
    ready,
    passed: [baseline, preparing, ready].every(
      (value) => value.fps >= 58 && value.over33_3Percent < 1,
    ),
  };
  await mkdir("output/playwright/assistant-image-uploads", { recursive: true });
  await writeFile(
    "output/playwright/assistant-image-uploads/performance.json",
    JSON.stringify(report, null, 2),
    "utf8",
  );
  expect(state.sends).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(
    report.passed,
    JSON.stringify(
      [baseline, preparing, ready].map((value) => ({
        fps: value.fps,
        longFrames: value.over33_3Percent,
      })),
    ),
  ).toBe(true);
});
