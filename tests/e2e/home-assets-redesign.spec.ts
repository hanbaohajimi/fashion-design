import { test, expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { LibraryAsset } from "@fashion/shared";
import { seedVisualApp, settleImages, PROJECT, NOW } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { openCanvasFunction, returnCanvasHome } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";

const output = "output/home-assets-redesign";
test("资产库按规格交付，同一批次重新打开可只确认丢回执的比例", async ({ page }) => {
  await seed(page);
  await useCanvasPhotograph(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const submissions: { key?: string; aspect: string; assetId: string; format: string; quality: string }[] = [];
  const job = (aspect: string) => ({
    id: `proof-${aspect}`, status: "succeeded", format: "webp", quality: "high", aspect,
    createdAt: NOW, fileName: `通勤外套-${aspect}.webp`, sizeBytes: 483200, error: null,
  });
  await page.route("**/api/exports/capabilities", route => route.fulfill({ json: { downloadLinkHours: 24 } }));
  await page.route("**/api/exports?**", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/exports/proof-*", route =>
    route.fulfill({ json: job(new URL(route.request().url()).pathname.split("proof-")[1] ?? "") }));
  await page.route("**/api/exports", route => {
    const body = route.request().postDataJSON();
    submissions.push({ ...body, key: route.request().headers()["idempotency-key"] });
    if (body.aspect === "square" && submissions.filter(item => item.aspect === "square").length === 1) {
      return route.abort("connectionreset");
    }
    return route.fulfill({ json: job(body.aspect), status: 202 });
  });
  await page.goto("/assets?kind=image");
  await page.getByRole("button", { name: "预览 藏蓝通勤外套" }).click();
  const open = page.getByRole("button", { name: "按规格导出" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "导出成果", exact: true });
  await dialog.getByRole("button", { name: "WEBP", exact: true }).click();
  await dialog.getByRole("button", { name: "原图高清" }).click();
  expect(submissions).toHaveLength(0);
  await dialog.getByRole("button", { name: "批量导出四种比例" }).click();
  const batch = dialog.getByRole("status", { name: "批量导出进度" });
  await expect(batch.getByRole("button", { name: "下载 WEBP" })).toHaveCount(3);
  await expect(batch).toContainText("提交待确认");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.press("Enter");
  await expect(batch.getByRole("button", { name: "下载 WEBP" })).toHaveCount(3);
  expect(submissions).toHaveLength(4);
  await batch.getByRole("button", { name: "重试" }).click();
  await expect(batch.getByRole("button", { name: "下载 WEBP" })).toHaveCount(4);
  const square = submissions.filter(item => item.aspect === "square");
  expect(square).toHaveLength(2);
  expect(square[0]?.key).toBeTruthy();
  expect(square[1]?.key).toBe(square[0]?.key);
  expect(submissions.every(item => item.assetId === "look-0" && item.format === "webp" && item.quality === "high")).toBe(true);
  await mkdir("output/delivery-review", { recursive: true });
  await page.screenshot({ path: "output/delivery-review/asset-batch-1440.png", animations: "disabled" });
  await dialog.getByRole("button", { name: "新建导出" }).click();
  await dialog.getByRole("button", { name: "批量导出四种比例" }).click();
  await expect(batch).toContainText("4 / 4 项已结束");
  expect(new Set(submissions.map(item => item.key)).size).toBe(8);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await expect(page).toHaveURL(/kind=image/);
});
test("资产快速输入保留完整关键词，等待搜索时保留已有作品", async ({ page }) => {
  await seed(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const searches: string[] = [];
  await page.route("**/api/assets?**", async (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    if (q) { searches.push(q); await pending; }
    return route.fallback();
  });
  await page.goto("/assets?kind=image");
  const field = page.getByRole("searchbox", { name: "搜索资产" });
  const cards = page.locator("[data-asset-id]");
  await expect(cards).toHaveCount(6);
  try {
    await field.pressSequentially("羊毛");
    await expect(field).toHaveValue("羊毛");
    await expect.poll(() => searches).toEqual(["羊毛"]);
    await expect(page.getByText("正在搜索，暂显示上次结果…")).toBeVisible();
    await expect(cards).toHaveCount(6);
  } finally {
    release();
  }
  await expect(cards).toHaveCount(1);
  await expect(page.getByRole("button", { name: "预览 羊毛廓形探索" })).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue("羊毛");
  await expect(page.getByRole("button", { name: "预览 羊毛廓形探索" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("kind")).toBe("image");
});

test("连续审款按筛选翻页，失败可重试，退出回到正在看的作品", async ({ page }) => {
  await seed(page, { pageSize: 2 });
  let failPage = true;
  await page.route("**/api/assets?**", (route) => {
    if (failPage && new URL(route.request().url()).searchParams.has("cursor")) {
      failPage = false;
      return route.fulfill({ status: 503, json: { message: "暂时无法读取" } });
    }
    return route.fallback();
  });
  await page.goto("/assets?kind=image");
  const firstAsset = page.getByRole("button", { name: "预览 藏蓝通勤外套" });
  await firstAsset.hover();
  await expect(firstAsset).not.toHaveAttribute("data-warm-tooltip-trigger");
  await expect(firstAsset).not.toHaveAttribute("title");
  await firstAsset.click();
  const dialog = page.getByRole("dialog", { name: /^资产预览/ });
  const previous = dialog.getByRole("button", { name: "上一件资产" });
  const next = dialog.getByRole("button", { name: "下一件资产" });
  await expect(previous).toBeDisabled();
  await previous.hover();
  const tooltip = dialog.getByRole("tooltip");
  await expect(tooltip).toHaveText("上一件资产");
  await next.hover();
  await expect(tooltip).toHaveText("下一件资产", { timeout: 300 });
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("heading", { name: "羊毛廓形探索" })).toBeVisible();
  await next.click();
  await expect(dialog.getByRole("alert")).toContainText("下一页读取失败");
  await expect(dialog.getByRole("heading", { name: "羊毛廓形探索" })).toBeVisible();
  await next.click();
  await expect(dialog.getByRole("heading", { name: "秋冬系列视觉提案" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "浏览筛选结果" })).toContainText("3 / 6");
  await expect(next).toBeFocused();
  const rating = dialog.getByRole("button", { name: "评级 秋冬系列视觉提案" });
  await rating.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(dialog.getByRole("heading", { name: "秋冬系列视觉提案" })).toBeVisible();
  await next.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "预览 羊毛廓形探索" })).toBeFocused();
  await expect(page).toHaveURL(/kind=image/);
});

test("翻页回执晚于关闭和重新打开时不会替换新预览", async ({ page }) => {
  await seed(page, { pageSize: 2 });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/assets?**", async (route) => {
    if (new URL(route.request().url()).searchParams.has("cursor")) await hold;
    return route.fallback();
  });
  await page.goto("/assets");
  await page.getByRole("button", { name: "预览 羊毛廓形探索" }).click();
  const dialog = page.getByRole("dialog", { name: /^资产预览/ });
  try {
    await dialog.getByRole("button", { name: "下一件资产" }).click();
    await expect(dialog.getByRole("group", { name: "浏览筛选结果" })).toContainText("加载中");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "预览 藏蓝通勤外套" }).click();
  } finally {
    release();
  }
  await expect(page.locator("[data-asset-id]")).toHaveCount(4);
  await expect(dialog.getByRole("heading", { name: "藏蓝通勤外套" })).toBeVisible();
});

test("放大核对服装细节后继续评级，移出筛选时仍可查看相邻作品", async ({ page }) => {
  await seed(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/assets?rating=unrated&kind=image");
  await page.getByRole("button", { name: "预览 羊毛廓形探索" }).click();
  const preview = page.getByRole("dialog", { name: /^资产预览/ });
  const inspect = preview.getByRole("button", { name: "放大查看 羊毛廓形探索" });
  await inspect.focus();
  await inspect.press("Enter");
  const detail = page.getByRole("dialog", { name: "查看大图：羊毛廓形探索" });
  await detail.getByRole("button", { name: "放大图片" }).click();
  await expect(detail.getByRole("button", { name: "150% 还原" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(inspect).toBeFocused();
  await preview.getByRole("button", { name: "评级 羊毛廓形探索" }).click();
  await page.getByRole("option", { name: "5 星", exact: true }).click();
  await expect(preview.getByText("已移出列表")).toBeVisible();
  await preview.getByRole("button", { name: "下一件资产" }).click();
  await expect(preview.getByRole("heading", { name: "秋冬系列视觉提案" })).toBeVisible();
  await expect(preview.getByRole("group", { name: "浏览筛选结果" })).toContainText("1 / 4");
});

test("连续评级的回执交错时，当前作品仍显示自己的失败原因", async ({ page }) => {
  const fixture = await seed(page);
  await page.goto("/assets");
  await page.getByRole("button", { name: "预览 藏蓝通勤外套" }).click();
  const preview = page.getByRole("dialog", { name: /^资产预览/ });
  const release = fixture.delayNextRating();
  try {
    await preview.getByRole("button", { name: "评级 藏蓝通勤外套" }).click();
    await page.getByRole("option", { name: "5 星", exact: true }).click();
    await expect(preview.getByRole("button", { name: "评级 藏蓝通勤外套" })).toHaveAttribute("aria-busy", "true");
    await preview.getByRole("button", { name: "下一件资产" }).click();
    fixture.failNextRating();
    await preview.getByRole("button", { name: "评级 羊毛廓形探索" }).click();
    await page.getByRole("option", { name: "3 星", exact: true }).click();
    await expect(preview.getByRole("alert")).toContainText("评级暂时无法保存");
  } finally {
    release();
  }
  await expect(page.locator('[data-asset-id="asset:look-0"] [aria-haspopup]')).not.toHaveAttribute("aria-busy", "true");
  await expect(preview.getByRole("alert")).toContainText("评级暂时无法保存");
});

test("一件作品评级成功不会把另一件等待保存的星数改回旧值", async ({ page }) => {
  const fixture = await seed(page);
  await page.goto("/assets");
  const first = page.getByRole("button", { name: "评级 藏蓝通勤外套" });
  const second = page.getByRole("button", { name: "评级 羊毛廓形探索" });
  const release = fixture.delayNextRating();
  try {
    await first.click();
    await page.getByRole("option", { name: "5 星", exact: true }).click();
    await expect(first).toHaveAttribute("aria-busy", "true");
    await second.click();
    await page.getByRole("option", { name: "3 星", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "已保存 3 星评级" })).toBeVisible();
    await expect(second).not.toHaveAttribute("aria-busy", "true");
    await expect(first).toContainText("5 星");
  } finally {
    release();
  }
  await expect(first).not.toHaveAttribute("aria-busy", "true");
  await page.reload();
  await expect(first).toContainText("5 星");
  await expect(second).toContainText("3 星");
});

test("命名项目重试沿用创建编号，改名或重新打开时创建新意图", async ({ page }) => {
  await seed(page);
  const keys: string[] = [];
  await page.route("**/api/projects", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    return route.fulfill({ status: 503, json: { message: "创建回执暂不可用" } });
  });
  await page.goto("/projects?new=1");
  const dialog = page.getByRole("dialog", { name: "给新系列一个名字" });
  const name = dialog.getByRole("textbox", { name: "项目名称" });
  const submit = dialog.getByRole("button", { name: "创建项目", exact: true });
  const attempt = async () => {
    await submit.click();
    await expect(dialog.getByRole("alert")).toContainText("创建回执暂不可用");
  };
  await name.fill("秋冬样衣");
  await attempt();
  await dialog.getByRole("textbox", { name: /第一条消息/ }).fill("保留滚边细节");
  await attempt();
  await name.fill("春夏样衣");
  await attempt();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  await name.fill("春夏样衣");
  await attempt();
  expect(keys).toHaveLength(4);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys).size).toBe(3);
});

test("第二页评级保留已加载分页、滚动和请求期间键盘焦点", async ({ page }) => {
  const fixture = await seed(page, { pageSize: 4 });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/assets");
  await expect(page.locator("[data-asset-id]")).toHaveCount(4);
  await page.getByRole("button", { name: "加载更多资产" }).click();
  await expect(page.locator("[data-asset-id]")).toHaveCount(8);
  const card = page.locator('[data-asset-id="asset:look-5"]');
  const trigger = card.getByRole("button", { name: /^评级 / });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.focus();
  const scroll = await page.evaluate(() => scrollY);
  const release = fixture.delayNextRating();
  try {
    await trigger.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveAttribute("aria-busy", "true");
    await expect(trigger).toBeFocused();
    await expect(page.locator("[data-asset-id]")).toHaveCount(8);
  } finally {
    release();
  }
  await expect(trigger).not.toHaveAttribute("aria-busy", "true");
  await expect(trigger).toContainText("5 星");
  await expect(trigger).toBeFocused();
  await expect(page.locator("[data-asset-id]")).toHaveCount(8);
  expect(
    Math.abs((await page.evaluate(() => scrollY)) - scroll),
  ).toBeLessThanOrEqual(2);
});

test("身份暂时读不到时可以重新打开原先筛选的资产库", async ({ page }) => {
  await seed(page);
  let unavailable = true;
  await page.route("**/api/me", (route) => unavailable
    ? route.fulfill({ status: 503, json: { message: "身份读取超时" } })
    : route.fallback());
  await page.goto("/assets?rating=4");
  await expect(page.getByRole("heading", { name: "暂时无法打开资产库" })).toBeVisible();
  unavailable = false;
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.getByRole("button", { name: "预览 藏蓝通勤外套" })).toBeVisible();
  await expect(page.locator("[data-asset-id]")).toHaveCount(1);
});

test("评级使最后一项离开筛选时焦点返回搜索框", async ({ page }) => {
  await seed(page);
  await page.goto("/assets?rating=4");
  await expect(page.locator("[data-asset-id]")).toHaveCount(1);
  const trigger = page.getByRole("button", {
    name: "评级 藏蓝通勤外套",
    exact: true,
  });
  await trigger.focus();
  await trigger.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "没有符合条件的资产" }),
  ).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "搜索资产" })).toBeFocused();
});
test("独立画布离开前保存，失败停留并可重试", async ({ page }) => {
  const fixture = await prepareZhiya(page, { count: 1, realClock: true });
  let failSaves = true;
  let failedSaves = 0;
  await page.route(`**/api/projects/${PROJECT}/canvas`, route => {
    if (route.request().method() !== "PATCH" || !failSaves) return route.fallback();
    failedSaves++;
    return route.fulfill({ status: 503, json: { message: "模拟保存失败" } });
  });
  await loadZhiya(page);
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await objects.getByRole("button", { name: "隐藏 通勤外套 1", exact: true }).click();
  await expect(objects.getByRole("button", { name: "显示 通勤外套 1", exact: true })).toBeVisible();
  await objects.getByRole("button", { name: "关闭画布对象", exact: true }).click();
  await expect.poll(() => failedSaves).toBeGreaterThan(0);
  const failuresBeforeLeaving = failedSaves;
  await returnCanvasHome(page);
  await expect.poll(() => failedSaves).toBeGreaterThan(failuresBeforeLeaving);
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  failSaves = false;
  await returnCanvasHome(page);
  await expect(page).toHaveURL(/\/$/);
  expect(fixture.saves.length).toBeGreaterThan(0);
});
async function seedCanvas(page: Page) {
  let document = {
    projectId: PROJECT,
    mode: "canvas",
    revision: 0,
    formatVersion: 1,
    initializedFrom: "workflow",
    canEdit: true,
    snapshot: {},
    bindings: [
      {
        shapeId: "shape:canvas-candidate",
        nodeId: "candidate",
        removed: false,
      },
      { shapeId: "shape:canvas-brief", nodeId: "brief", removed: false },
    ],
  };
  await page.route(`**/api/projects/${PROJECT}/canvas**`, (route) => {
    if (route.request().method() === "PATCH") {
      const data = route.request().postDataJSON();
      document = {
        ...document,
        revision: document.revision + 1,
        snapshot: data.snapshot,
        bindings: data.bindings.map(
          (binding: { shapeId: string; nodeId: string }) => ({
            ...binding,
            removed: false,
          }),
        ),
      };
    }
    return route.fulfill({ json: document });
  });
}
async function seed(page: Page, options: { pageSize?: number } = {}) {
  await seedVisualApp(page);
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    route.fulfill({ json: workspaceFixture() }),
  );
  const assets: LibraryAsset[] = Array.from({ length: 8 }, (_, index) => ({
    id: `asset:look-${index}`,
    domain: "asset",
    resourceId: `look-${index}`,
    kind: index === 6 ? "audio" : index === 7 ? "document" : "image",
    source: index === 4 ? "uploaded" : index === 7 ? "exported" : "generated",
    title:
      [
        "藏蓝通勤外套",
        "羊毛廓形探索",
        "秋冬系列视觉提案",
        "柔软针织实验",
        "面料肌理参考",
        "长名称服装方案用于检查卡片截断以及不同窗口下的排版",
        "秀场配乐",
        "秋冬技术包.pdf",
      ][index] ?? "设计资产",
    createdAt: NOW,
    projects: [{ id: PROJECT, name: "秋冬通勤服装设计", archived: false }],
    archived: false,
    status: index === 7 ? "expired" : "ready",
    rating: index === 0 ? 4 : null,
    mimeType: index === 7 ? "application/pdf" : "image/svg+xml",
    width: 600,
    height: 800,
    durationMs: null,
    sizeBytes: 204800,
    expiresAt: null,
    previewUrl: index < 6 ? "/visual-garment.svg" : null,
    contentUrl: index < 6 ? "/visual-garment.svg" : null,
    sourceHref: `/${PROJECT}/studio?tab=styles&assetId=look-${index}`,
  }));
  let ratingFailure = false;
  let ratingGate: Promise<void> | null = null;
  await page.route("**/api/assets**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/rating")) {
      if (ratingGate) {
        const gate = ratingGate;
        ratingGate = null;
        await gate;
      }
      if (ratingFailure) {
        ratingFailure = false;
        return route.fulfill({
          status: 503,
          json: { message: "评级暂时无法保存，请重试。" },
        });
      }
      const asset = assets.find(
        (item) => item.resourceId === url.pathname.split("/").at(-2),
      );
      const rating = route.request().postDataJSON().rating as number | null;
      if (asset) asset.rating = rating;
      return route.fulfill({ json: { rating } });
    }
    const p = url.searchParams;
    const filtered = assets.filter(
      (asset) =>
        (!p.get("source") || p.get("source") === asset.source) &&
        (!p.get("rating") ||
          (p.get("rating") === "unrated"
            ? asset.rating === null
            : String(asset.rating) === p.get("rating"))) &&
        (!p.get("q") || asset.title.includes(p.get("q") ?? "")),
    );
    const counts = {
      all: filtered.length,
      image: 0,
      video: 0,
      audio: 0,
      document: 0,
    };
    filtered.forEach((asset) => counts[asset.kind]++);
    const items = filtered.filter(
      (asset) => !p.get("kind") || p.get("kind") === asset.kind,
    );
    if (p.get("sort")?.startsWith("rating"))
      items.sort((a, b) =>
        a.rating === null
          ? 1
          : b.rating === null
            ? -1
            : p.get("sort") === "rating-asc"
              ? a.rating - b.rating
              : b.rating - a.rating,
      );
    const start = Number(p.get("cursor") ?? 0);
    const end = start + (options.pageSize ?? items.length);
    return route.fulfill({
      json: {
        items: items.slice(start, end),
        counts,
        nextCursor: end < items.length ? String(end) : null,
      },
    });
  });
  return {
    assets,
    failNextRating: () => {
      ratingFailure = true;
    },
    delayNextRating: () => {
      let release = () => {};
      ratingGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

test("首页一键创建的失败重试复用编号，画布独立", async ({
  page,
}) => {
  await seed(page);
  const keys: string[] = [];
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    if (keys.length === 1)
      return route.fulfill({
        status: 503,
        json: { message: "暂时无法创建，请重试。" },
      });
    return route.fulfill({
      json: {
        id: PROJECT,
        name: "未命名项目",
        archived: false,
        assetCount: 0,
        coverAssetId: null,
        coverUrl: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "创作首页", exact: true }),
  ).toBeVisible();
  expect(keys).toHaveLength(0);
  await page
    .getByRole("button", { name: /新建项目创作/ })
    .first()
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "暂时无法创建" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "重试创建" }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe("");
  await expect(page.locator("[data-archive-navigation]")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "展开工作区目录" }),
  ).toHaveCount(0);
  await returnCanvasHome(page);
  await expect(
    page.getByRole("heading", { name: "创作首页", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "全部项目", exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(
    page.getByRole("heading", { name: "项目", exact: true }),
  ).toBeVisible();
});

test("项目库身份读取失败可重试，封面和名称共用一个入口", async ({ page }) => {
  await seedVisualApp(page);
  let failed = true;
  await page.route("**/api/me", route => failed
    ? route.fulfill({ status: 503, json: { message: "暂时无法确认身份" } })
    : route.fallback());
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "暂时无法打开项目库" })).toBeVisible();
  await expect(page.locator("[data-public-landing]")).toHaveCount(0);
  failed = false;
  await page.getByRole("button", { name: "重新加载" }).click();

  const card = page.locator(`[data-project-id="${PROJECT}"]`);
  await expect(card.getByRole("link")).toHaveCount(1);
  await expect(card.getByRole("link")).toHaveAccessibleName("打开项目 秋冬通勤服装设计");
  const cover = await card.locator("img").boundingBox();
  if (!cover) throw new Error("项目封面应可见");
  await page.mouse.click(cover.x + cover.width / 2, cover.y + cover.height / 2);
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
});

test("侧栏显示四个全局入口，选择项目进入指定工作区", async ({ page }) => {
  await seed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "工作区导航", exact: true });
  await expect(
    nav.getByRole("link", { name: "首页", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nav.getByRole("link", { name: "项目", exact: true }),
  ).toHaveAttribute("href", "/projects");
  await expect(nav.getByRole("link")).toHaveText(["首页", "项目", "资产库", "发现"]);
  await expect(nav.getByRole("button")).toHaveCount(0);
  await seedCanvas(page);
  await seedCollectionWorkbench(page, PROJECT, workspaceFixture());
  await page.getByRole("link", { name: /秋冬通勤服装设计/ }).click();
  await openCanvasFunction(page, "系列工作台");
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  const workbench = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(workbench).toBeVisible();
  await expect(workbench.getByRole("tab", { name: "设计方向", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "返回画布", exact: true })).toBeVisible();
});

test("个人评级保存、错误回滚、筛选地址及预览焦点恢复", async ({ page }) => {
  const fixture = await seed(page);
  await page.goto("/assets");
  const first = page.locator('[data-asset-id="asset:look-0"]');
  await expect(
    page.getByRole("heading", { name: "资产库", exact: true }),
  ).toBeVisible();
  await first.getByRole("button", { name: "评级 藏蓝通勤外套" }).click();
  await page.getByRole("option", { name: "5 星", exact: true }).click();
  await expect(
    first.getByRole("button", { name: "评级 藏蓝通勤外套" }),
  ).toContainText("5 星");
  await expect(
    page.getByRole("status").filter({ hasText: "已保存 5 星评级" }),
  ).toBeVisible();
  fixture.failNextRating();
  await first.getByRole("button", { name: "评级 藏蓝通勤外套" }).click();
  await page.getByRole("option", { name: "2 星", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "评级暂时无法保存",
  );
  await expect(
    first.getByRole("button", { name: "评级 藏蓝通勤外套" }),
  ).toContainText("5 星");
  await page.getByRole("button", { name: "评级筛选", exact: true }).click();
  await page.getByRole("option", { name: "5 星", exact: true }).click();
  await expect(page).toHaveURL(/rating=5/);
  await expect(page.locator("[data-asset-id]")).toHaveCount(1);
  await page.reload();
  await expect(page.locator("[data-asset-id]")).toHaveCount(1);
  await page.getByRole("button", { name: "预览 藏蓝通勤外套" }).click();
  const preview = page.getByRole("dialog", { name: "资产预览 · 藏蓝通勤外套" });
  await expect(
    preview.getByRole("img", { name: "藏蓝通勤外套" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "预览 藏蓝通勤外套" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "评级筛选", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-asset-id]")).toHaveCount(8);
});

for (const width of [1920, 1440, 1366, 390])
  test(`布局与截图 ${width}：首页、资产、菜单与独立画布`, async ({ page }) => {
    test.setTimeout(120000);
    await seed(page);
    await page.setViewportSize({
      width,
      height: width === 1366 ? 768 : width < 768 ? 844 : 1000,
    });
    await mkdir(output, { recursive: true });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "最近项目" })).toBeVisible();
    const create = page.locator('[data-guide="home-create"]');
    await expect(create).toHaveAccessibleName(/新建项目创作.*打开空白画布/u);
    await expect(create.getByText("参考单品", { exact: true })).toBeVisible();
    await expect(create.locator("img")).toHaveAttribute("src", "/lookbook/look-01-sm.webp");
    await expect(create).toBeInViewport();
    await expect(page.getByRole("link", { name: "浏览资产" })).toHaveCount(0);
    await settleImages(page);
    if (width === 1440) await create.screenshot({ path: `${output}/home-banner-1440.png` });
    await page.screenshot({
      path: `${output}/home-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.goto("/assets");
    await expect(page.locator("[data-asset-id]")).toHaveCount(8);
    await settleImages(page);
    await page.screenshot({
      path: `${output}/assets-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.getByRole("button", { name: "评级筛选", exact: true }).click();
    await expect(
      page.getByRole("option", { name: "5 星", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `${output}/rating-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "预览 藏蓝通勤外套" }).click();
    await expect(
      page.getByRole("dialog", { name: "资产预览 · 藏蓝通勤外套" }),
    ).toBeVisible();
    await page.screenshot({
      path: `${output}/preview-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await seedCanvas(page);
    await page.goto(`/${PROJECT}`);
    await expect(page.getByRole("button", { name: "项目菜单", exact: true })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "工具条", exact: true }),
    ).toBeVisible();
    await expect(page.locator("[data-archive-navigation]")).toHaveCount(0);
    await expect(page.locator("[data-workspace-chrome]")).toHaveAttribute(
      "data-nav-reserved",
      "false",
    );
    await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
    await settleImages(page);
    await page.screenshot({
      path: `${output}/canvas-${width}.png`,
      animations: "disabled",
    });
  });

test("资产加载错误与筛选空状态分别呈现", async ({ page }) => {
  await seed(page);
  await page.route("**/api/assets?**", (route) =>
    route.fulfill({ status: 503, json: { message: "临时故障" } }),
  );
  await page.goto("/assets");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "资产读取失败",
  );
  await expect(
    page.getByRole("heading", { name: "还没有设计资产" }),
  ).toHaveCount(0);
  await page.unroute("**/api/assets?**");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.locator("[data-asset-id]")).toHaveCount(8);
  await page.getByRole("searchbox", { name: "搜索资产" }).fill("不存在的方案");
  await expect(
    page.getByRole("heading", { name: "没有符合条件的资产" }),
  ).toBeVisible();
});

test("旧创建链接、画布重命名与返回项目列表仍可使用", async ({ page }) => {
  await seed(page);
  await page.goto("/?new=1");
  await expect(page).toHaveURL(/\/projects\?new=1$/);
  await expect(
    page.getByRole("dialog", { name: "给新系列一个名字" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/projects$/);
  await page.route(`**/api/projects/${PROJECT}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    return route.fulfill({
      json: {
        id: PROJECT,
        name: route.request().postDataJSON().name,
        archived: false,
        assetCount: 3,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
  });
  await seedCanvas(page);
  await page.goto(`/${PROJECT}`);
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "重命名项目", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "重命名项目", exact: true });
  await dialog
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("新秋冬系列");
  await dialog.getByRole("button", { name: "保存名称", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "项目菜单", exact: true }),
  ).toContainText("新秋冬系列");
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
});

test("滑动菜单保留键盘控制、完整选项和减弱动态", async ({ page }) => {
  await seed(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/assets");
  const trigger = page.getByRole("button", { name: "评级筛选", exact: true });
  await trigger.click();
  const list = page.getByRole("listbox", { name: "评级筛选", exact: true });
  const last = list.getByRole("option", { name: "5 星", exact: true });
  await expect(last).toBeInViewport();
  await last.hover();
  await expect(last).toHaveAttribute("data-active", "true");
  await page.keyboard.press("Home");
  await expect(list).toHaveAttribute("data-input-mode", "keyboard");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.press("ArrowDown");
  await expect(list).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/rating=5/);
  await expect(list).toHaveCount(0);
});
