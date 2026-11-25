import { expect, test } from "@playwright/test";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

function project(id: string, name: string, archived = false) {
  return { id, name, archived, assetCount: 0, coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW };
}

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
  const open = page.getByRole("link", { name: "打开项目 春夏 亚麻" });
  await archived.click();
  await search.pressSequentially("春夏 亚麻");
  await expect(open).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await page.goBack();
  await expect(open).toBeVisible();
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
  await expect(archived).toHaveAttribute("aria-pressed", "true");
  await expect(open).toBeVisible();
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
