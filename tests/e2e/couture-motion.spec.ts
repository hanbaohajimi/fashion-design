import { expect, test, type Page } from "@playwright/test";

import { seedVisualApp, PROJECT, NOW } from "../visual/fixtures";
import { studioFixture } from "../../apps/web/src/modules/studio/studio-test-fixtures";
import { openCanvasFunction } from "./canvas-function-navigation";

declare global {
  interface Window {
    coutureSamples: {
      effect: string;
      svg: number;
      pointerEvents: string;
      elapsed?: number;
    }[];
    coutureFrames: number[];
  }
}

test.use({
  actionTimeout: 12_000,
  video: { mode: "on", size: { width: 1440, height: 1000 } },
  trace: "on",
  viewport: { width: 1440, height: 1000 },
});
test.setTimeout(60_000);

async function observe(page: Page, reduce = false) {
  await seedVisualApp(page, { realClock: true });
  await page.emulateMedia({
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  await page.addInitScript(() => {
    window.coutureSamples = [];
    window.coutureFrames = [];
    const started = new WeakMap<Node, { index: number; at: number }>();
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement) || !node.dataset.coutureMotion)
            continue;
          const index = window.coutureSamples.length;
          started.set(node, { index, at: performance.now() });
          window.coutureSamples.push({
            effect: node.dataset.coutureMotion,
            svg: node.querySelectorAll("svg").length,
            pointerEvents: getComputedStyle(node).pointerEvents,
          });
        }
        for (const node of record.removedNodes) {
          const start = started.get(node);
          if (start)
            window.coutureSamples[start.index].elapsed =
              performance.now() - start.at;
        }
      }
    }).observe(document, { childList: true, subtree: true });
    let last = 0;
    const sample = (now: number) => {
      if (last && document.querySelector("[data-couture-motion]"))
        window.coutureFrames.push(now - last);
      last = now;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function effect(page: Page, name: string, minimum = 1) {
  await expect
    .poll(() =>
      page.evaluate(
        (value) =>
          window.coutureSamples.filter(
            (item) => item.effect === value && item.svg > 0,
          ).length,
        name,
      ),
    )
    .toBeGreaterThanOrEqual(minimum);
  await expect(page.locator("[data-couture-motion]")).toHaveCount(0);
  const played = await page.evaluate(
    (value) => window.coutureSamples.filter((item) => item.effect === value),
    name,
  );
  expect(played.at(-1)?.elapsed).toBeGreaterThan(100);
  await test.info().attach(`motion-${name}-${minimum}`, {
    body: JSON.stringify(
      {
        effects: played,
        frameIntervals: await page.evaluate(() => window.coutureFrames),
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
}

test.afterEach(async ({ page }, info) => {
  if (!page.isClosed())
    await info.attach("motion-measurements", {
      body: JSON.stringify(
        await page.evaluate(() => ({
          effects: window.coutureSamples,
          frameIntervals: window.coutureFrames,
        })),
        null,
        2,
      ),
      contentType: "application/json",
    });
});

test("首页铺稿与创建落款，筛选和历史刷新不重复庆祝", async ({ page }) => {
  await observe(page);
  await page.route("**/api/projects/*/studio/creative-summary", (route) =>
    route.fulfill({ json: { styles: 0, assets: 0, packs: 0 } }),
  );
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      json: {
        id: "couture-created",
        name: "高定线迹试验",
        archived: false,
        assetCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
  });
  await page.route("**/api/projects/couture-created", (route) =>
    route.fulfill({ json: { id: "couture-created", name: "高定线迹试验" } }),
  );
  await page.route("**/api/projects/couture-created/canvas{,/initialize}", (route) =>
    route.fulfill({
      json: { projectId: "couture-created", revision: 0, formatVersion: 1, initializedFrom: "empty", snapshot: {}, bindings: [], canEdit: true },
    }),
  );
  await page.route("**/api/projects/couture-created/workflow/sync", (route) =>
    route.fulfill({ json: { projectId: "couture-created", revision: 0, layoutRevision: 0, nodes: [], edges: [] } }),
  );
  await page.goto("/projects");
  await expect(
    page.getByRole("heading", { name: "项目", exact: true }),
  ).toBeVisible();
  await effect(page, "archive");
  await page.getByRole("searchbox").fill("针织");
  await page.getByRole("searchbox").clear();
  expect(
    await page.evaluate(
      () =>
        window.coutureSamples.filter((item) => item.effect === "archive")
          .length,
    ),
  ).toBe(1);
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  await page.getByLabel("项目名称", { exact: true }).fill("高定线迹试验");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  await expect(page).toHaveURL(/\/couture-created$/u, { timeout: 30_000 });
  await effect(page, "signature");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "选择工具", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.coutureSamples)).toEqual([]);
});

test("独立面料库上传成功后播放落定反馈", async ({ page }) => {
  await observe(page);
  const fabric = {
    id: "new-upload",
    mainFileId: "fabric-file",
    mainImageUrl: "/visual-garment.svg",
    tags: ["高定羊毛"],
    scope: "personal",
    canManage: true,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await page.route("**/api/fabrics", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: fabric })
      : route.fallback(),
  );
  await page.goto("/fabrics");
  await expect(page.getByRole("img", { name: "棉布、哑光、通勤", exact: true }).first()).toBeVisible();
  await page.locator("summary").filter({ hasText: "上传面料" }).click();
  const upload = page.getByRole("region", { name: "上传面料", exact: true });
  await upload.locator('input[type="file"]').setInputFiles({
    name: "swatch.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6AAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await upload.getByLabel(/标签/u).fill("高定羊毛");
  await upload
    .getByRole("button", { name: "保存到面料库", exact: true })
    .click();
  await effect(page, "material");

});

test("系列签章在新建后播放，重新打开不重播", async ({ page }) => {
  await observe(page);
  const collection = {
    id: "couture-collection",
    projectId: PROJECT,
    name: "线迹高定系列",
    sourceGarmentType: null,
    createdAt: NOW,
    updatedAt: NOW,
    hero: {
      assetId: "visual-look",
      thumbnailUrl: null,
      url: "/visual-garment.svg",
    },
    dna: {
      extractionStatus: "ready",
      fabrics: [],
      locks: {
        fabrics: false,
        moodWords: false,
        palette: false,
        silhouettes: false,
      },
      moodWords: [],
      palette: [],
      referenceFileIds: [],
      signatureDetails: [],
      silhouettes: [],
      updatedAt: NOW,
    },
  };
  let created = false;
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    route.fulfill({ json: studioFixture({ assets: [{ id: collection.hero.assetId, url: collection.hero.url, thumbnailUrl: null }] }) }),
  );
  await page.route(`**/api/collections?projectId=${PROJECT}`, (route) =>
    route.fulfill({ json: created ? [collection] : [] }),
  );
  await page.route("**/api/collections", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created = true;
    return route.fulfill({ json: collection });
  });
  await page.route("**/api/collections/couture-collection", (route) =>
    route.fulfill({ json: collection }),
  );
  await page.route(
    "**/api/collections/couture-collection/consistency",
    (route) =>
      route.fulfill({
        json: { looks: [], referenceLabel: "参考相似度", similarities: [] },
      }),
  );
  await page.goto(`/${PROJECT}`);
  await openCanvasFunction(page, "系列工作台");
  const workbench = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await workbench.getByRole("button", { name: "用第一张设计图建立系列", exact: true }).click();
  await effect(page, "seal");
  await expect(workbench).toBeVisible();
  await workbench.getByRole("button", { name: "返回画布", exact: true }).click();
  await openCanvasFunction(page, "系列工作台");
  await expect(workbench.getByRole("heading", { name: collection.name, exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.coutureSamples.filter((item) => item.effect === "seal").length,
    ),
  ).toBe(1);
});

test("减少动态效果时不执行 Mo.js，生产包不预加载图形库", async ({ page }) => {
  await observe(page, true);
  const scripts: Promise<string>[] = [];
  page.on("response", (response) => {
    if (/\/_next\/static\/.*\.js(?:\?|$)/u.test(response.url()))
      scripts.push(response.text().catch(() => ""));
  });
  await page.goto("/projects");
  await expect(
    page.getByRole("heading", { name: "项目", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => "mojs" in window)).toBe(false);
  // Turbopack dev eagerly registers async chunks; verify network splitting on the production build.
  if (process.env.ATELIER_PRODUCTION_TEST === "true")
    expect(
      (await Promise.all(scripts)).some((body) => /ShapeSwirl\s*:/u.test(body)),
    ).toBe(false);
  expect(await page.evaluate(() => window.coutureSamples)).toEqual([]);
});
