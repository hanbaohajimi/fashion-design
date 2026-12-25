import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

function project(id: string, name: string, archived = false) {
  return { id, name, archived, assetCount: 0, coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW };
}

test("日期、画布对象与设计图统计在桌面项目卡片内同一行对齐", async ({ page }) => {
  const lastEditedAt = "2026-11-27T12:00:00.000Z";
  const items = [
    { ...project("tide", "海雾通勤系列"), coverUrl: "/visual-garment.svg", lastEditedAt, canvasObjectCount: 8, assetCount: 17 },
    { ...project("created", "针织系列探索"), creationCount: 2, assetCount: 6 },
    project("empty", "未命名项目"),
    { ...project("many", "设计资料归档"), canvasObjectCount: 123456789, assetCount: 987654321 },
  ];
  await seedVisualApp(page);
  await page.setViewportSize({ width: 1776, height: 1253 });
  await page.route("**/api/projects?**", route => route.fulfill({
    json: { items, total: items.length, page: 1, hasMore: false, nextCursor: null },
  }));
  await page.goto("/projects");
  const cards = page.locator("[data-project-card]");
  await expect(cards).toHaveCount(items.length);
  const tide = cards.filter({ has: page.getByRole("link", { name: "打开项目 海雾通勤系列" }) });
  await expect(tide.locator("time")).toHaveText("2026/11/27");
  await expect(tide.locator("time")).toHaveAttribute("datetime", lastEditedAt);
  await expect(tide.getByText("8 个画布对象，17 张设计图", { exact: true })).toBeVisible();
  await expect(cards.nth(1).getByText("2 项创作记录，6 张设计图", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  for (const width of [1776, 1280, 960]) {
    await page.setViewportSize({ width, height: 1253 });
    const layout = await cards.locator("time").evaluateAll(dates => dates.map(date => {
      const row = date.parentElement;
      if (!row) throw new Error("项目日期缺少元数据行");
      const summary = date.nextElementSibling as HTMLElement | null;
      const dateBox = date.getBoundingClientRect();
      const summaryBox = summary?.getBoundingClientRect();
      return {
        rowHeight: row.getBoundingClientRect().height,
        dateHeight: dateBox.height,
        dateWidth: dateBox.width,
        dateFits: date.scrollWidth <= date.clientWidth,
        rowFits: row.scrollWidth <= row.clientWidth,
        summaryAfterDate: !summaryBox || summaryBox.left >= dateBox.right,
        summaryFits: !summary || summary.scrollWidth <= summary.clientWidth,
      };
    }));
    expect(layout).toHaveLength(items.length);
    const [first] = layout;
    if (!first) throw new Error("未找到项目日期");
    for (const [index, card] of layout.entries()) {
      expect(card.rowHeight).toBeCloseTo(card.dateHeight, 0);
      expect(card.dateWidth).toBeCloseTo(first.dateWidth, 0);
      expect(card.dateFits && card.rowFits && card.summaryAfterDate).toBe(true);
      if (index < 2) expect(card.summaryFits).toBe(true);
    }
    if (width === 1776) {
      const output = "output/playwright/project-card-metadata";
      await mkdir(output, { recursive: true });
      await tide.screenshot({ path: `${output}/project-card.png` });
    }
  }
});

test("项目库重开、返回和关闭新建弹窗保留原搜索及归档范围", async ({ page }) => {
  await seedVisualApp(page);
  await page.route("**/api/projects?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const visible = query.get("archived") === "archived" && "春夏 亚麻".includes(query.get("search") ?? "");
    const items = visible ? [project(PROJECT, "春夏 亚麻", true)] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, hasMore: false, nextCursor: null } });
  });
  await page.goto("/projects");
  const search = page.getByRole("searchbox", { name: "搜索项目" });
  const archived = page.getByRole("button", { name: "已归档", exact: true });
  const list = page.getByRole("button", { name: "列表视图" });
  const open = page.getByRole("link", { name: "打开项目 春夏 亚麻" });
  await list.press("Enter");
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await archived.click();
  await search.pressSequentially("春夏 亚麻");
  await expect(open).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await page.goBack();
  await expect(open).toBeVisible();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue("春夏 亚麻");
  await expect(archived).toHaveAttribute("aria-pressed", "true");
  const url = new URL(page.url());
  url.searchParams.set("new", "1");
  await page.goto(url.href);
  const dialog = page.getByRole("dialog", { name: "给新系列一个名字" });
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/new=1/);
  await page.reload();
  await expect(search).toHaveValue("春夏 亚麻");
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(archived).toHaveAttribute("aria-pressed", "true");
  await expect(open).toBeVisible();
});

test("未知视图显示网格，来回切换列表保留项目改名草稿", async ({ page }) => {
  await seedVisualApp(page);
  await page.route("**/api/projects?**", route => route.fulfill({
    json: { items: [project(PROJECT, "秋冬外套")], total: 1, page: 1, hasMore: false, nextCursor: null },
  }));
  await page.goto("/projects?view=unknown");
  const grid = page.getByRole("button", { name: "网格视图" });
  const list = page.getByRole("button", { name: "列表视图" });
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  await list.click();
  await expect(page).toHaveURL(/view=list/);
  await page.locator("[data-project-card] summary").click();
  await page.getByRole("button", { name: "重命名", exact: true }).click();
  const input = page.getByRole("textbox", { name: "项目名称", exact: true });
  await input.fill("尚未保存的新系列名称");
  await grid.press("Space");
  await expect(page).not.toHaveURL(/view=/);
  await expect(input).toHaveValue("尚未保存的新系列名称");
  await list.click();
  await expect(input).toHaveValue("尚未保存的新系列名称");
  await input.press("Escape");
  await expect(page.getByRole("link", { name: "打开项目 秋冬外套" })).toBeVisible();
});

test("项目续页失败后保留卡片，重试只取同一游标", async ({ page }) => {
  await seedVisualApp(page);
  let firstReads = 0;
  let failing = true;
  const cursor = "next-page/abc+123";
  const cursors: string[] = [];
  await page.route("**/api/projects?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const boundary = params.get("cursor");
    if (boundary === null) {
      firstReads++;
      return route.fulfill({ json: { page: 1, hasMore: true, nextCursor: cursor, total: 3,
        items: [project("spring", "春季廓形"), project("summer", "夏季廓形")] } });
    }
    cursors.push(boundary);
    if (failing) return route.fulfill({ status: 503, json: { message: "稍后重试" } });
    return route.fulfill({ json: { page: 2, hasMore: false, nextCursor: null, total: 3,
      items: [project("fall", "秋季廓形")] } });
  });
  await page.goto("/projects");
  const cards = page.locator("[data-project-card]");
  await expect(cards).toHaveCount(2);
  const initialReads = firstReads;
  await page.getByRole("button", { name: "加载更多项目" }).press("Enter");
  const retry = page.getByRole("button", { name: "重试加载下一页" });
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();
  await expect(cards).toHaveCount(2);
  failing = false;
  await retry.press("Enter");
  await expect(cards).toHaveCount(3);
  await expect(page.getByRole("link", { name: "打开项目 秋季廓形" })).toBeFocused();
  expect(firstReads).toBe(initialReads);
  expect(new Set(cursors)).toEqual(new Set([cursor]));
  await expect(retry).toHaveCount(0);
});

test("搜索暂时不可用时标明缓存来源，不把旧结果计入新查询", async ({ page }) => {
  await seedVisualApp(page);
  await page.route("**/api/projects?**", (route) => {
    const search = new URL(route.request().url()).searchParams.get("search");
    return search === "羽绒"
      ? route.fulfill({ status: 503, json: { message: "搜索暂不可用" } })
      : route.fulfill({ json: { items: [project(PROJECT, "轻薄羊毛")], total: 1, page: 1, hasMore: false } });
  });
  await page.goto("/projects?q=羊毛");
  await expect(page.getByRole("link", { name: "打开项目 轻薄羊毛" })).toBeVisible();
  await page.getByRole("searchbox", { name: "搜索项目" }).fill("羽绒");
  await expect(page.getByText("上次搜索“羊毛”的结果")).toBeVisible();
  await expect(page.getByText("1 个项目", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "打开项目 轻薄羊毛" })).toBeVisible();
});

test("分页位置失效后，刷新从第一页取得新的位置", async ({ page }) => {
  await seedVisualApp(page);
  let invalidated = false;
  await page.route("**/api/projects?**", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor === "stale") {
      invalidated = true;
      return route.fulfill({ status: 400, json: { code: "INVALID_PROJECT_CURSOR", message: "分页位置失效" } });
    }
    const name = cursor ? "冬季样衣" : invalidated ? "秋季样衣新版" : "秋季样衣";
    return route.fulfill({ json: { page: cursor ? 2 : 1, total: 2, hasMore: !cursor,
      nextCursor: cursor ? null : invalidated ? "fresh" : "stale", items: [project(cursor ? "winter" : "fall", name)] } });
  });
  await page.goto("/projects");
  const more = page.getByRole("button", { name: "加载更多项目" });
  await more.click();
  await page.getByRole("button", { name: "刷新项目列表" }).click();
  await expect(page.getByRole("link", { name: "打开项目 秋季样衣新版" })).toBeVisible();
  await more.click();
  await expect(page.getByRole("link", { name: "打开项目 冬季样衣" })).toBeVisible();
});
