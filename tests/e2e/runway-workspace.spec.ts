import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test, type Page } from "@playwright/test";
import sharp from "../../apps/worker/node_modules/sharp";
import { generatedVideoBytes } from "./generated-media-fixture";
import {
  runwayActionSchema,
  runwayCreateShowSchema,
  runwayStartSchema,
  type RunwayAction,
} from "../../packages/shared/src/runway";
import {
  runwayRunFixture,
  runwayMediaFixture,
  runwayShowFixture,
  RUNWAY_TEST_NOW,
} from "../../apps/web/src/modules/runway/runway-test-fixtures";
import {
  studioFixture,
} from "../../apps/web/src/modules/studio/studio-test-fixtures";

const base = "/api/projects/project-1/runway";
const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750"><rect width="500" height="750" fill="#e7e9e2"/><path d="M180 150 90 210 65 370 140 390 155 280 155 620 345 620 345 280 360 390 435 370 410 210 320 150 280 195 250 170 220 195Z" fill="#586a60"/></svg>';
test.setTimeout(60_000);
test.use({ video: { mode: "on", size: { width: 1280, height: 900 } } });

test.describe("本地视频缓冲反馈", () => {
  test("真实本地媒体保留原生操作，等待反馈不触发自动播放", async ({ page }) => {
    await prepare(page);
    const run = runwayRunFixture({ status: "SUCCEEDED", stage: "finished", pendingInput: null, media: [{
      ...runwayMediaFixture("buffer-preview", "final_video"), mimeType: "video/mp4", contentUrl: "/test-media/runway-buffer.mp4",
    }] });
    await page.route("**/test-media/runway-buffer.mp4", route => route.fulfill({ body: generatedVideoBytes, contentType: "video/mp4" }));
    await page.route("**/api/projects/project-1/runway/runs/run-1", route => route.fulfill({ json: run }));
    await page.route("**/api/projects/project-1/runway/shows/show-1", route => route.fulfill({ json: runwayShowFixture({ runs: [run] }) }));
    await page.goto("/project-1/studio?tab=runway&showId=show-1&runId=run-1");
    const video = page.locator("video").first();
    await expect(video).toBeVisible();
    await video.evaluate(async element => { element.muted = true; await element.play(); });
    await expect.poll(() => video.evaluate(element => element.videoWidth)).toBeGreaterThan(0);
    await expect(video).toHaveAttribute("controls", "");
    expect(await video.evaluate((element) => {
      const frame = element.parentElement?.getBoundingClientRect();
      if (!frame) return false;
      const player = element.getBoundingClientRect();
      return player.top >= frame.top - 1 && player.bottom <= frame.bottom + 1 &&
        player.left >= frame.left - 1 && player.right <= frame.right + 1;
    })).toBe(true);
    await video.evaluate(async element => {
      if (element.paused) return;
      const paused = new Promise(resolve => element.addEventListener("pause", resolve, { once: true }));
      element.pause();
      await paused;
    });
    await video.evaluate(element => {
      // Keep the simulated buffering state stable after the real short clip has been played.
      Object.defineProperties(element, {
        paused: { configurable: true, get: () => false },
        ended: { configurable: true, get: () => false },
        readyState: { configurable: true, get: () => 1 },
      });
      element.dispatchEvent(new Event("waiting"));
    });
    await expect(page.getByText("视频正在缓冲", { exact: true })).toBeVisible();
    await page.screenshot({ path: "output/ui-motion/video-buffering.png" });
    await page.emulateMedia({ forcedColors: "active" });
    await expect(page.getByText("视频正在缓冲", { exact: true })).toHaveCSS("position", "static");
    await page.screenshot({ path: "output/ui-motion/video-buffering-high-contrast.png" });
    await page.emulateMedia({ forcedColors: "none" });
    await video.evaluate(element => {
      for (const property of ["paused", "ended", "readyState"]) Reflect.deleteProperty(element, property);
      element.dispatchEvent(new Event("playing"));
    });
    await expect(page.getByText("视频正在缓冲")).not.toBeVisible();
    await video.evaluate(element => { element.pause(); element.dispatchEvent(new Event("waiting")); });
    await page.waitForTimeout(350);
    expect(await video.evaluate(element => element.paused)).toBe(true);
    await expect(page.getByText("视频正在缓冲")).not.toBeVisible();
  });
});

// Real Next.js UI with isolated API fixtures. No database, model or queue claim.
async function prepare(
  page: Page,
  { canEdit = true, empty = false, enabled = true, initialRun = runwayRunFixture() } = {},
) {
  const data = studioFixture({
    capabilities: { edit: canEdit },
  });
  let run = initialRun;
  let shows = empty ? [] : [runwayShowFixture({ runs: [run] })];
  const creates: ReturnType<typeof runwayCreateShowSchema.parse>[] = [];
  const starts: { requestKey: string; expectedVersion: number }[] = [];
  const actions: RunwayAction[] = [];
  const unexpected: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (path === "/api/me")
      return route.fulfill({
        json: {
          user: {
            id: "runway-user",
            authId: "runway-auth",
            email: "runway@example.com",
            name: "设计师",
            avatar: null,
            createdAt: RUNWAY_TEST_NOW,
            deletedAt: null,
          },
        },
      });
    if (path === "/api/projects/project-1")
      return route.fulfill({
        json: {
          id: "project-1",
          name: "庭院亚麻系列",
          archived: false,
          createdAt: RUNWAY_TEST_NOW,
          updatedAt: RUNWAY_TEST_NOW,
          assetCount: data.assets.length,
          coverAssetId: null,
          coverUrl: null,
        },
      });
    if (path === "/api/projects/project-1/studio")
      return route.fulfill({ json: data });
    if (path === `${base}/capabilities`)
      return route.fulfill({
        json: {
          enabled,
          workerOnline: true,
          mode: "live",
          canEdit,
          capabilities: { llm: true, image: true, video: true, music: true },
        },
      });
    if (path === `${base}/shows` && method === "GET") {
      if (new URL(request.url()).searchParams.get("view") === "directory") {
        return route.fulfill({ json: {
          items: shows.map(({ id, title, archived, updatedAt }) => ({ id, title, archived, updatedAt })), nextCursor: null,
        } });
      }
      return route.fulfill({ json: shows });
    }
    if (path === `${base}/shows/show-1` && method === "GET")
      return route.fulfill({
        json:
          shows.find((show) => show.id === "show-1") ??
          runwayShowFixture({ runs: [] }),
      });
    if (path === `${base}/shows` && method === "POST") {
      const body = runwayCreateShowSchema.parse(request.postDataJSON());
      creates.push(body);
      const show = runwayShowFixture({
        title: body.title,
        draft: body.draft,
        runs: [],
      });
      shows = [show];
      return route.fulfill({ status: 201, json: show });
    }
    if (path === `${base}/shows/show-1/runs`) {
      starts.push(runwayStartSchema.parse(request.postDataJSON()));
      run = runwayRunFixture({
        status: "QUEUED",
        stage: "prepare",
        pendingInput: null,
        media: [],
      });
      shows = shows.map((show) => ({ ...show, runs: [run] }));
      return route.fulfill({ json: run });
    }
    if (path === `${base}/runs/run-1`) return route.fulfill({ json: run });
    if (path === `${base}/runs/run-1/events`)
      return route.fulfill({
        contentType: "text/event-stream",
        body: ": waiting\n\n",
      });
    if (path === `${base}/runs/run-1/actions`) {
      const action = runwayActionSchema.parse(request.postDataJSON());
      actions.push(action);
      run = {
        ...run,
        status: "QUEUED",
        version: run.version + 1,
      };
      shows = shows.map((show) => ({
        ...show,
        runs: show.runs.map((item) => (item.id === run.id ? run : item)),
      }));
      return route.fulfill({ json: run });
    }
    if (path.includes("/runway/media/"))
      return route.fulfill({ contentType: "image/svg+xml", body: image });
    if (path === "/api/projects/project-1/tasks" && method === "GET") return route.fulfill({ json: { items: [], nextCursor: null, counts: { running: 0, attention: 0 } } });
    unexpected.push(`${method} ${path}`);
    return route.fulfill({
      status: 404,
      json: { message: `未配置的测试请求 ${path}` },
    });
  });
  await page.route("**/images/*.png", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: image }),
  );
  return { actions, creates, starts, unexpected };
}

test("服装秀深链优先于 assetId，配对提交媒体 ID 并在刷新后恢复", async ({
  page,
}) => {
  const state = await prepare(page);
  await page.goto(
    "/project-1/studio?tab=runway&assetId=asset-front&showId=show-1&runId=run-1",
  );
  await expect(page.getByRole("heading", { name: "庭院亚麻秀" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "确认出场搭配" })).toBeVisible();
  await page.getByRole("button", { name: "模特 1 的服装" }).click();
  const picker = page.getByRole("dialog", { name: "模特 1 的服装" });
  await picker.getByRole("button", { name: "选择图片 2", exact: true }).click();
  await picker.getByRole("button", { name: /确认选择/ }).click();
  await page.getByRole("button", { name: "确认搭配，开始试衣" }).click();
  await expect.poll(() => state.actions.length).toBe(1);
  expect(state.actions[0]).toMatchObject({
    kind: "pair",
    interruptId: "interrupt-pair",
    expectedVersion: 3,
    pairings: [
      { modelMediaId: "model-a", clothMediaId: "cloth-b" },
      { modelMediaId: "model-b", clothMediaId: "cloth-b" },
    ],
  });
  await expect(page.getByRole("heading", { name: "正在准备试衣", exact: true })).toBeVisible();
  await expect(page.getByText("确认已提交", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "庭院亚麻秀" })).toBeVisible();
  await expect(page.getByText("操作已提交", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "制作记录" })).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test("服装秀列表或详情暂不可读时原地重试，不能把已有作品误作新建", async ({ page }) => {
  await prepare(page);
  let unavailable: "shows" | "detail" | null = "shows";
  await page.route(`**${base}/shows?**`, route => unavailable === "shows"
    ? route.fulfill({ status: 503, json: { message: "作品目录读取中断" } }) : route.fallback());
  await page.route(`**${base}/shows/show-1`, route => unavailable === "detail"
    ? route.fulfill({ status: 503, json: { message: "作品详情读取中断" } }) : route.fallback());
  await page.goto("/project-1/studio?tab=runway");
  const retry = page.getByRole("button", { name: "重新加载", exact: true });
  await expect(page.getByText("作品目录读取中断")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存需求" })).toHaveCount(0);
  unavailable = "detail"; await retry.click();
  await expect(page.getByText("作品详情读取中断")).toBeVisible();
  await expect(page.getByRole("heading", { name: "新建服装秀" })).toHaveCount(0);
  unavailable = null; await retry.click();
  await expect(page.getByRole("heading", { name: "确认出场搭配" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "庭院亚麻秀" })).toBeVisible();
});

test("旧制作链接已经失效时，从错误现场挑选同项目的可读作品", async ({ page }) => {
  const state = await prepare(page, { canEdit: false });
  await page.route(`**${base}/runs/missing`, route => route.fulfill({ status: 404, json: { message: "该制作记录已不存在" } }));
  await page.goto("/project-1/studio?tab=runway&runId=missing");
  await expect(page.getByText("该制作记录已不存在")).toBeVisible();
  const reopen = page.getByRole("button", { name: "打开作品目录" });
  await reopen.click();
  const directory = page.getByRole("dialog", { name: "全部服装秀" });
  await expect(directory).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reopen).toBeFocused();
  await reopen.click();
  await directory.getByRole("button", { name: "庭院亚麻秀" }).click();
  await expect(page.getByRole("heading", { name: "庭院亚麻秀" })).toBeVisible();
  await expect(directory).toHaveCount(0);
  await expect(page).toHaveURL(/showId=show-1/u);
  expect(state.actions).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

for (const committed of [true, false]) test(`开始制作回执丢失后刷新：${committed ? "从原制作记录恢复" : "仅手动确认才重试原请求"}`, async ({ page }) => {
  await prepare(page);
  const requests: { requestKey: string; expectedVersion: number }[] = [];
  let stored: ReturnType<typeof runwayRunFixture> | null = null;
  const show = () => runwayShowFixture({ runs: stored ? [stored] : [] });
  await page.route(`**${base}/shows?**`, route => route.fulfill({ json: { items: [show()], nextCursor: null } }));
  await page.route(`**${base}/shows/show-1`, route => route.fulfill({ json: show() }));
  await page.route(`**${base}/shows/show-1/runs`, route => {
    const body = runwayStartSchema.parse(route.request().postDataJSON());
    requests.push(body);
    if (committed || requests.length === 2) stored = runwayRunFixture({
      id: "original-production", status: "QUEUED", stage: "prepare", pendingInput: null, media: [],
      modelSnapshot: { mode: "live", startRequest: body },
    });
    if (requests.length === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 201, json: stored });
  });
  await page.route(`**${base}/runs/original-production`, route => route.fulfill({ json: stored }));
  await page.route(`**${base}/runs/original-production/events`, route => route.fulfill({ status: 204 }));
  await page.goto("/project-1/studio?tab=runway&showId=show-1");
  await page.getByRole("button", { name: "开始制作服装秀" }).click();
  const confirm = page.getByRole("button", { name: "确认原制作请求" });
  await expect(confirm).toBeVisible();
  await page.reload();
  if (!committed) {
    await expect(confirm).toBeVisible();
    expect(requests).toHaveLength(1);
    await confirm.click();
  }
  await expect(page.getByText("等待执行", { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(requests).toHaveLength(committed ? 1 : 2);
  if (!committed) expect(requests[1]).toEqual(requests[0]);
});

test("从作品直达链接进入时不必等完整目录，当前作品仍核对归属", async ({ page }) => {
  await prepare(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${base}/shows?**`, async route => {
    await pending;
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  try {
    await page.goto("/project-1/studio?tab=runway&showId=show-1&runId=run-1");
    await expect(page.getByRole("heading", { name: "庭院亚麻秀" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "确认出场搭配" })).toBeVisible();
  } finally { release(); }
});

test("服装秀草稿版本冲突可主动合并并按新版本保存", async ({ page }) => {
  await prepare(page, { empty: true });
  const initial = runwayShowFixture({ runs: [] });
  let current = initial;
  const writes: { expectedVersion: number; title: string; draft: typeof initial.draft }[] = [];
  await page.route("**/api/projects/project-1/runway/shows/show-1", route => {
    if (route.request().method() !== "PATCH") return route.fulfill({ json: current });
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) {
      current = { ...initial, version: 2, title: "另一编辑页的标题", draft: { ...initial.draft, modelCount: 4 } };
      return route.fulfill({ status: 409, json: { message: "服装秀已更新" } });
    }
    current = { ...current, version: 3, title: body.title, draft: body.draft };
    return route.fulfill({ json: current });
  });
  await page.goto("/project-1/studio?tab=runway&showId=show-1");
  await page.getByLabel("服装秀名称", { exact: true }).fill("本页秀场名称");
  await page.getByLabel("秀场需求", { exact: true }).fill("保留本页设计的亚麻叠穿需求");
  await page.getByRole("button", { name: "保存需求" }).click();
  await page.getByRole("button", { name: "核对最新版本" }).click();
  const merge = page.getByRole("region", { name: "核对服装秀版本" });
  await expect(merge.getByRole("button", { name: "合并到草稿" })).toBeDisabled();
  await merge.getByRole("radio", { name: /保留本页.*本页秀场名称/u }).check();
  await merge.getByRole("button", { name: "合并到草稿" }).click();
  await expect(page.getByLabel("出场人数", { exact: true })).toHaveValue("4");
  expect(writes).toHaveLength(1);
  await page.getByRole("button", { name: "保存需求" }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ expectedVersion: 2, title: "本页秀场名称",
    draft: { prompt: "保留本页设计的亚麻叠穿需求", modelCount: 4 } });
});

test("新服装秀草稿丢回执后重开不自动创建，确认时沿用原编号与正文", async ({ page }) => {
  await prepare(page, { empty: true });
  const posts: unknown[] = [];
  let confirmed: ReturnType<typeof runwayShowFixture> | null = null;
  await page.route("**/api/projects/project-1/runway/shows", route => {
    if (route.request().method() !== "POST") return route.fulfill({ json: confirmed ? [confirmed] : [] });
    const input = runwayCreateShowSchema.parse(route.request().postDataJSON());
    posts.push(input);
    if (posts.length === 1) return route.abort("connectionreset");
    confirmed = runwayShowFixture({ title: input.title, draft: input.draft, runs: [] });
    return route.fulfill({ status: 201, json: confirmed });
  });
  await page.route("**/api/projects/project-1/runway/shows/show-1", route => confirmed ? route.fulfill({ json: confirmed }) : route.fallback());
  await page.goto("/project-1/studio?tab=runway");
  await page.getByLabel("服装秀名称", { exact: true }).fill("待确认的服装秀");
  await page.getByLabel("秀场需求", { exact: true }).fill("在真实秀场参考中展示短外套和褶裙");
  await page.getByRole("button", { name: "保存需求" }).click();
  await expect(page.getByText(/创建结果尚未确认/u)).toBeVisible();
  await page.reload();
  const confirm = page.getByRole("button", { name: "确认原创建请求" });
  await expect(confirm).toBeEnabled();
  await expect(page.getByLabel("服装秀名称", { exact: true })).toHaveValue("待确认的服装秀");
  expect(posts).toHaveLength(1);
  await confirm.click();
  await expect(page.getByRole("button", { name: "开始制作服装秀" })).toBeVisible();
  await expect(page.getByLabel("服装秀名称", { exact: true })).toHaveValue("待确认的服装秀");
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
});

test("服装秀从文字需求起步，保存与执行分开", async ({ page }) => {
  const state = await prepare(page, { empty: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/project-1/studio?tab=runway");
  await expect(page.getByRole("heading", { name: "新建服装秀" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新建服装秀" })).toHaveCount(0);
  const flow = page.getByRole("list", { name: "服装秀制作流程" });
  const current = flow.locator('[aria-current="step"]');
  const start = page.getByRole("button", { name: "开始制作服装秀" });
  const save = page.getByRole("button", { name: "保存需求" });
  await expect(flow.getByRole("listitem")).toHaveCount(6);
  await expect(current).toContainText("准备需求");
  await expect(start).toBeVisible();
  await expect(start).toBeDisabled();
  await expect(save).toBeEnabled();
  await expect(page.getByRole("form", { name: "服装秀需求与素材" }).getByRole("checkbox")).toHaveCount(0);
  await page.screenshot({ path: "output/playwright/runway-draft-desktop.png" });
  for (const name of ["模特", "服装", "秀场背景"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await page
    .getByLabel("秀场需求", { exact: true })
    .fill("保留褶线夹克细节，在清晨庭院中进行两人走秀");
  await page.getByLabel("出场人数", { exact: true }).fill("2");
  await save.click();
  await expect(start).toBeEnabled();
  expect(state.creates.map(({ draft }) => draft.withMusic)).toEqual([true]);
  expect(state.starts).toEqual([]);
  await expect(current).toContainText("准备需求");
  await expect(
    page.getByRole("region", { name: "服装秀制作进度" }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 880, height: 800 });
  const people = page.getByLabel("出场人数", { exact: true });
  await people.fill("3");
  await expect(start).toBeDisabled();
  await people.fill("2");
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await start.press("Enter");
  await expect(page.getByRole("heading", { name: "模特、服装与背景", exact: true })).toBeFocused();
  await expect(current).toHaveAttribute("data-stage", "prepare");
  await expect(page.getByText("等待执行", { exact: true })).toBeVisible();
  expect(state.starts).toHaveLength(1);
  expect(state.unexpected).toEqual([]);
});

test("只读项目可展开和下载原图，缩窄桌面面板无横向溢出", async ({ page }) => {
  const state = await prepare(page, { canEdit: false });
  await page.setViewportSize({ width: 940, height: 800 });
  await page.goto("/project-1/studio?tab=runway&showId=show-1&runId=run-1");
  await expect(page.getByRole("heading", { name: "确认出场搭配" })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认搭配，开始试衣" })).toHaveCount(0);
  await page.getByText("查看模特和服装原图", { exact: true }).click();
  await expect(page.getByRole("link", { name: /下载.*原图/ })).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "制作记录" }).click();
  await expect(page.getByRole("region", { name: "本次制作需求" })).toContainText("清晨庭院中的亚麻服装秀");
  await expect(page.getByRole("heading", { name: "从历史阶段重新制作" })).toHaveCount(0);
  expect(state.actions).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("配对可以用键盘检查未选原图、下载并返回原选择", async ({ page }) => {
  // Chromium may bypass page.route for downloads. Serve the same PNG for both links.
  const path = "/runway/media/cloth-a/content";
  const bytes = await sharp(Buffer.from(image)).resize(720, 1080).png().toBuffer();
  const store = createServer((request, response) => {
    const download = request.url === `${path}?download=1`;
    if (!download && request.url !== path) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": bytes.length,
      ...(download ? { "Content-Disposition": 'attachment; filename="cloth.png"' } : {}),
      Connection: "close",
    });
    response.end(bytes);
  });
  store.listen(0, "127.0.0.1");
  await once(store, "listening");
  try {
    const address = store.address();
    if (!address || typeof address === "string") throw new Error("无法获取原图测试服务地址");
    await checkOriginalPairing(page, `http://127.0.0.1:${address.port}${path}`, bytes);
  } finally {
    await new Promise<void>(resolve => store.close(() => resolve()));
  }
});

async function checkOriginalPairing(page: Page, contentUrl: string, bytes: Buffer) {
  const initialRun = runwayRunFixture();
  const cloth = initialRun.media.find(item => item.id === "cloth-a");
  if (!cloth) throw new Error("缺少第一件服装原图");
  cloth.contentUrl = contentUrl;
  cloth.sizeBytes = bytes.length;
  const state = await prepare(page, { initialRun });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/project-1/studio?tab=runway&showId=show-1&runId=run-1");
  const first = page.getByRole("checkbox", { name: "模特 1 出场" });
  await first.uncheck();
  await expect(page.getByText("已选 1 组搭配")).toBeVisible();
  const pictures = page.getByRole("form", { name: "选择出场配对" }).locator("figure:visible");
  const row = async () => pictures.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  await expect(pictures).toHaveCount(2);
  const wide = await row();
  expect(wide[0]).toBe(wide[1]);
  const fits = () => page.getByRole("form", { name: "选择出场配对" }).locator("img:visible").evaluateAll((images) =>
    images.every((image) => {
      const frame = image.parentElement?.getBoundingClientRect();
      if (!frame) return false;
      const rect = image.getBoundingClientRect();
      return rect.top >= frame.top - 1 && rect.bottom <= frame.bottom + 1 && getComputedStyle(image).objectFit === "contain";
    }));
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 820, height: 800 });
  await expect.poll(async () => {
    const [first, second] = await row();
    return first !== undefined && second !== undefined && second > first;
  }).toBe(true);
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  const originals = page.getByText("查看模特和服装原图", { exact: true });
  await originals.focus();
  await originals.press("Enter");
  const full = page.getByRole("link", { name: "查看服装 1的原图" });
  await expect(full).toHaveAttribute("href", contentUrl);
  const popupPromise = page.waitForEvent("popup");
  await full.press("Enter");
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/cloth-a\/content$/);
  await expect.poll(() => popup.locator("img").evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(720);
  await popup.close();
  const link = page.getByRole("link", { name: "下载服装 1的原图" });
  await expect(link).toHaveAttribute("href", `${contentUrl}?download=1`);
  await expect(link).toHaveAttribute("download", "cloth.png");
  const downloadPromise = page.waitForEvent("download");
  await link.click();
  const received = await downloadPromise;
  expect(received.suggestedFilename()).toBe("cloth.png");
  const file = await received.path();
  if (!file) throw new Error("未取得服装原图");
  expect(await readFile(file)).toEqual(bytes);
  await originals.press("Enter");
  await expect(first).not.toBeChecked();
  await page.getByRole("button", { name: "制作记录" }).click();
  await expect(page.getByRole("heading", { name: "从历史阶段重新制作" })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(first).not.toBeChecked();
  await page.getByRole("button", { name: "确认搭配，开始试衣" }).click();
  await expect.poll(() => state.actions.length).toBe(1);
  expect(state.actions[0]?.pairings).toEqual([{ modelMediaId: "model-b", clothMediaId: "cloth-b" }]);
}
