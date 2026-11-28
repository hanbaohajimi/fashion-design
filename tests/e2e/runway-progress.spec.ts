import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { runwayActionSchema, type RunwayAction, type RunwayRunView } from "../../packages/shared/src/runway";
import { runwayMediaFixture, runwayRunFixture, runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";
import { PROJECT, seedVisualApp } from "../visual/fixtures";
import { generatedVideoBytes } from "./generated-media-fixture";

const output = "output/playwright/runway-progress";
async function openProgress(page: Page, initial: RunwayRunView, next: (run: RunwayRunView) => RunwayRunView, width = 1440, canEdit = true) {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 680 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mkdir(output, { recursive: true });
  let run = initial;
  const actions: RunwayAction[] = [];
  const base = `**/api/projects/${PROJECT}/runway`;
  const show = () => runwayShowFixture({ projectId: PROJECT, runs: [run] });
  await page.route(base + "/shows?**", route => {
    const { id, title, archived, updatedAt } = show();
    return route.fulfill({ json: { items: [{ id, title, archived, updatedAt }], nextCursor: null } });
  });
  await page.route(base + "/capabilities", route => route.fulfill({ json: { enabled: true, workerOnline: true,
    mode: "live", canEdit, capabilities: { llm: true, image: true, video: true, music: false } } }));
  await page.route(base + "/shows", route => route.fulfill({ json: [show()] }));
  await page.route(base + "/shows/show-1", route => route.fulfill({ json: show() }));
  await page.route(base + "/runs/run-1", route => route.fulfill({ json: run }));
  await page.route(base + "/runs/run-1/events", route => route.fulfill({ contentType: "text/event-stream", body: ": waiting\n\n" }));
  await page.route(base + "/runs/run-1/actions", route => {
    actions.push(runwayActionSchema.parse(route.request().postDataJSON()));
    run = next(run);
    return route.fulfill({ json: run });
  });
  await page.goto(`/${PROJECT}/studio?tab=runway&showId=show-1&runId=run-1`);
  return actions;
}

test("成片通知在进度读取失败前到达时自动恢复交付", async ({ page }) => {
  const running = runwayRunFixture({ projectId: PROJECT, status: "RUNNING", stage: "video", pendingInput: null });
  const movie = { ...runwayMediaFixture("final", "final_video"), mimeType: "video/mp4", contentUrl: "/sample-runway/recovered.mp4" };
  const finished: RunwayRunView = { ...running, status: "SUCCEEDED", stage: "finished", version: running.version + 1,
    media: [movie], state: { mediaByStage: { final_video: [movie.id] } } };
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith("/runway/runs/run-1/events")) return originalFetch(input, init);
      const { readable, writable } = new TransformStream<Uint8Array>();
      const writer = writable.getWriter();
      Object.assign(window, {
        sendRunwayEvent: (sequence: number) =>
          writer.write(new TextEncoder().encode(`id: ${sequence}\nevent: state\ndata: {}\n\n`)),
      });
      init?.signal?.addEventListener("abort", () => void writer.close().catch(() => undefined), { once: true });
      return Promise.resolve(new Response(readable, { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  await page.route("**/sample-runway/recovered.mp4", route => route.fulfill({ body: generatedVideoBytes, contentType: "video/mp4" }));
  await openProgress(page, running, run => run);
  await expect(page.getByText("正在制作", { exact: true }).first()).toBeVisible();
  await page.waitForFunction(() => "sendRunwayEvent" in window);

  const firstRead = Promise.withResolvers<undefined>();
  const failFirstRead = Promise.withResolvers<undefined>();
  let reads = 0;
  await page.route(`**/api/projects/${PROJECT}/runway/runs/run-1`, async route => {
    reads++;
    if (reads > 1) return route.fulfill({ json: finished });
    firstRead.resolve(undefined);
    await failFirstRead.promise;
    return route.fulfill({ status: 503, json: { message: "进度暂时无法读取。" } });
  });
  const sendEvent = (sequence: number) => page.evaluate(id => {
    const browser = window as Window & { sendRunwayEvent: (id: number) => Promise<void> };
    return browser.sendRunwayEvent(id);
  }, sequence);
  try {
    await sendEvent(1);
    await firstRead.promise;
    await sendEvent(2);
    expect(reads).toBe(1);
  } finally {
    failFirstRead.resolve(undefined);
  }
  await expect(page.getByLabel("服装秀成片", { exact: true })).toHaveAttribute("src", movie.contentUrl);
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "重试连接" })).toHaveCount(0);
  expect(reads).toBe(2);
});

test("只读终态缺少配乐成片时只展示无声预览，原地重读后出现正确的正式交付", async ({ page }) => {
  const silent = { ...runwayMediaFixture("silent", "silent_video"), contentUrl: "/sample-runway/silent.mp4", mimeType: "video/mp4" };
  const music = { ...runwayMediaFixture("music", "final_video"), contentUrl: "/sample-runway/music.mp4", mimeType: "video/mp4" };
  await page.route("**/sample-runway/*.mp4", route => route.fulfill({ body: generatedVideoBytes, contentType: "video/mp4" }));
  const initial = runwayRunFixture({ projectId: PROJECT, status: "SUCCEEDED", stage: "finished", pendingInput: null, media: [silent],
    state: { mediaByStage: { silent_video: [silent.id], final_video: [music.id] } } });
  const actions = await openProgress(page, initial, run => run, 960, false);
  const flow = page.getByRole("list", { name: "服装秀制作流程" });
  await expect(flow.locator('[data-stage="finished"]')).toContainText("成片未列出");
  await expect(page.getByLabel("无配乐成片预览")).toHaveAttribute("src", silent.contentUrl);
  await expect(page.getByRole("button", { name: "下载无配乐预览" })).toBeVisible();
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保留无配乐成片" })).toHaveCount(0);

  let reads = 0;
  await page.route(`**/api/projects/${PROJECT}/runway/runs/run-1`, route => {
    reads++;
    return route.fulfill({ json: { ...initial, version: initial.version + 1, media: [silent, music] } });
  });
  const before = page.url();
  await page.getByRole("button", { name: "重新读取成片" }).click();
  await expect(page.getByLabel("服装秀成片", { exact: true })).toHaveAttribute("src", music.contentUrl);
  await expect(flow.locator('[data-stage="finished"]')).toContainText("制作完成");
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "下载无配乐预览" })).toHaveCount(0);
  expect(page.url()).toBe(before);
  expect(reads).toBe(1);
  expect(actions).toEqual([]);
});

test("原成片文件恢复后仅重试交付核验，继续使用已经确认的无配乐版本", async ({ page }) => {
  const silent = { ...runwayMediaFixture("silent-original", "silent_video"), mimeType: "video/mp4", contentUrl: "/sample-runway/verified.mp4" };
  const failed = runwayRunFixture({ projectId: PROJECT, status: "FAILED", stage: "finished", pendingInput: null,
    media: [silent], state: { keepSilent: true, errorCode: "RUNWAY_DELIVERY_FILE_UNAVAILABLE", mediaByStage: { silent_video: [silent.id] } } });
  await page.route("**/sample-runway/verified.mp4", route => route.fulfill({ body: generatedVideoBytes, contentType: "video/mp4" }));
  const actions = await openProgress(page, failed, run => ({ ...run, status: "SUCCEEDED", version: run.version + 1,
    state: { ...run.state, errorCode: null } }));
  await expect(page.getByText(/成片文件缺失或大小与制作记录不符/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "重新核验成片" }).click();
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toBeVisible();
  await expect(page.getByLabel("服装秀成片", { exact: true })).toHaveAttribute("src", silent.contentUrl);
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({ kind: "retry", stage: "finished", expectedVersion: failed.version });
});

test("制作流程按真实审核记录从等待试衣确认进入分镜排队，状态切换保持行高", async ({ page }) => {
  const image = { ...runwayMediaFixture("tryon-1", "tryon"), contentUrl: "/lookbook/look-01.webp" };
  const initial = runwayRunFixture({ projectId: PROJECT, stage: "tryon", media: [image],
    pendingInput: { interruptId: "try-review", kind: "confirm", stage: "tryon", message: "", mediaIds: [image.id] },
    state: { mediaByStage: { tryon: [image.id] }, approvedStages: ["prepare"], pairings: [{ modelMediaId: "model-a", clothMediaId: "cloth-b" }] },
  });
  const actions = await openProgress(page, initial, run => ({ ...run, stage: "storyboard", status: "QUEUED",
    pendingInput: null, version: run.version + 1, state: { ...run.state, approvedStages: ["prepare", "tryon"] } }));
  const flow = page.getByRole("list", { name: "服装秀制作流程" });
  await expect(flow.getByRole("listitem")).toHaveCount(6);
  await expect(flow.locator('[data-stage="draft"]')).toContainText("已保存");
  await expect(flow.locator('[data-stage="prepare"]')).toContainText("已确认");
  await expect(flow.locator('[data-stage="pairing"]')).toContainText("已确认 1 组");
  await expect(flow.locator('[aria-current="step"]')).toContainText("等待确认");
  await expect(flow.locator('[aria-current="step"] [data-status-mark]')).toHaveAttribute("data-motion", "false");
  await flow.scrollIntoViewIfNeeded();
  const before = await flow.boundingBox();
  await page.getByRole("button", { name: "对照查看试衣 1" }).locator("img").evaluate(img => img.decode());
  await page.screenshot({ path: `${output}/waiting-1440.png`, animations: "disabled" });
  expect(actions).toEqual([]);
  await page.getByRole("button", { name: "确认试衣，生成分镜" }).click();
  await expect(page.getByRole("heading", { name: "秀场分镜", exact: true })).toBeFocused();
  await expect(flow.locator('[data-stage="storyboard"]')).toHaveAttribute("aria-current", "step");
  await expect(flow.locator('[data-stage="storyboard"]')).toContainText("等待执行");
  await expect(flow.locator('[data-stage="tryon"]')).toContainText("已确认");
  const after = await flow.boundingBox();
  expect(before?.height).toBe(after?.height);
  expect(actions).toHaveLength(1);
});

test("配乐中途关闭时先预览无配乐成片，点击保留后才完成", async ({ page }) => {
  const silent = { ...runwayMediaFixture("silent", "silent_video"), contentUrl: "/sample-runway/silent.mp4", mimeType: "video/mp4",
    originalName: "庭院亚麻秀-无配乐.mp4", sizeBytes: generatedVideoBytes.length, width: 240, height: 160, durationMs: 2000 };
  const poster = { ...runwayMediaFixture("poster", "poster"), contentUrl: "/lookbook/look-02.webp" };
  await page.route("**/sample-runway/silent.mp4", route => route.fulfill({ body: generatedVideoBytes, contentType: "video/mp4" }));
  const initial = runwayRunFixture({ projectId: PROJECT, stage: "music", status: "FAILED", errorCode: "RUNWAY_MUSIC_DISABLED",
    pendingInput: null, media: [silent, poster], state: { mediaByStage: { silent_video: [silent.id], poster: [poster.id] } } });
  const actions = await openProgress(page, initial, run => ({ ...run, stage: "finished", status: "SUCCEEDED",
    version: run.version + 1, state: { ...run.state, keepSilent: true } }), 960);
  const flow = page.getByRole("list", { name: "服装秀制作流程" });
  await expect(flow.locator('[data-stage="prepare"]')).toContainText("无确认记录");
  await expect(flow.locator('[data-stage="finished"]')).toContainText("无配乐待定");
  await expect(page.getByText("配乐服务已关闭。可先预览无配乐成片，再决定是否保留。")).toBeVisible();
  await expect(page.getByText("本阶段制作失败，已有成果已保留。")).toHaveCount(0);
  const video = page.getByLabel("无配乐成片预览", { exact: true });
  await expect(video).toHaveAttribute("controls", "");
  await expect(video).not.toHaveAttribute("autoplay");
  await video.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${output}/silent-preview-960.png`, animations: "disabled" });
  await video.evaluate(async node => { const player = node as HTMLVideoElement; player.muted = true; await player.play(); player.pause(); });
  let offline = true;
  const routeBefore = page.url();
  // Chromium's download manager reads the signed object on its own origin.
  const objectStore = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": generatedVideoBytes.length,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(silent.originalName)}`, Connection: "close" });
    response.end(generatedVideoBytes);
  });
  objectStore.listen(0, "127.0.0.1");
  await once(objectStore, "listening");
  try {
    const address = objectStore.address();
    if (!address || typeof address === "string") throw new Error("本机媒体地址不可用");
    await page.route(`**/api/projects/${PROJECT}/generated-files/runway/silent/download`, route => offline
      ? route.fulfill({ status: 503, json: { message: "原文件暂时无法读取。" } })
      : route.fulfill({ json: { url: `http://127.0.0.1:${address.port}/silent.mp4`, fileName: silent.originalName } }));
    await page.getByRole("button", { name: "下载无配乐预览", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "原文件暂时无法读取。" })).toBeVisible();
    await expect(page).toHaveURL(routeBefore);
    offline = false;
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "重试下载", exact: true }).click();
    const received = await download;
    expect(received.suggestedFilename()).toBe(silent.originalName);
    const saved = await received.path();
    if (!saved) throw new Error("没有取得下载的成片");
    expect(await readFile(saved)).toEqual(generatedVideoBytes);
  } finally {
    await new Promise<void>(resolve => objectStore.close(() => resolve()));
  }
  await expect(page.getByText("已交给浏览器下载。", { exact: true })).toBeVisible();
  expect(actions).toEqual([]);
  await page.getByRole("button", { name: "保留无配乐成片" }).click();
  await expect(flow.locator('[data-stage="finished"]')).toContainText("制作完成");
  await expect(page.getByRole("button", { name: "下载成片", exact: true })).toBeVisible();
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({ kind: "keep_silent", expectedVersion: initial.version });
});
