import { expect, test, type Page } from "@playwright/test";
import { runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";
import { PROJECT, seedVisualApp } from "../visual/fixtures";

const deepTitle = "跨季针织研究 · 已归档秀场";
const original = "庭院亚麻秀";
async function directory(page: Page, failFirst = false) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedVisualApp(page, { realClock: true });
  const items = Array.from({ length: 127 }, (_, index) => ({
    id: `show-${index + 1}`,
    title: index === 0 ? original : index === 124 ? deepTitle : `城市样衣 ${index + 1}`,
    updatedAt: new Date(Date.UTC(2026, 10, 24) - index * 60_000).toISOString(),
    archived: index === 124,
  }));
  let nextAttempts = 0, selections = 0;
  const terms: string[] = [];
  await page.route(`**/api/projects/${PROJECT}/runway/shows?**`, route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("view") !== "directory") return route.fallback();
    const term = query.get("q") ?? "", filter = query.get("archived") ?? "all";
    const limit = Number(query.get("limit") ?? "30");
    if (limit === 30) {
      terms.push(term);
      if (failFirst) return route.fulfill({ status: 503, json: { message: "目录暂不可用" } });
    }
    const filtered = items.filter(item => item.title.includes(term) && (filter === "all" || item.archived === (filter === "archived")));
    const cursor = query.get("cursor");
    if (cursor && ++nextAttempts === 1) return route.fulfill({ status: 503, json: { message: "下一页暂不可用" } });
    const offset = cursor ? Number(cursor.replace("next-", "")) : 0;
    return route.fulfill({ json: { items: filtered.slice(offset, offset + limit),
      nextCursor: offset + limit < filtered.length ? `next-${offset + limit}` : null } });
  });
  await page.route(`**/api/projects/${PROJECT}/runway/shows/show-*`, route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    const item = items.find(value => value.id === id);
    if (!item) return route.fallback();
    if (id === "show-125" && ++selections === 1) return route.fulfill({ status: 503, json: { message: "作品详情暂不可用" } });
    return route.fulfill({ json: runwayShowFixture({ ...item, projectId: PROJECT, runs: [] }) });
  });
  await page.goto(`/${PROJECT}/studio?tab=runway&showId=show-1`);
  const menu = page.getByRole("button", { name: "服装秀菜单" });
  await menu.click();
  await page.getByRole("button", { name: "全部服装秀", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "全部服装秀", exact: true });
  return { dialog, menu, terms, selections: () => selections, nextAttempts: () => nextAttempts,
    reconnect: () => { failFirst = false; } };
}

test("服装秀目录续页失败仍可浏览，并按名称与归档状态切换百条之后的作品", async ({ page }) => {
  const state = await directory(page);
  const { dialog } = state;
  const search = dialog.getByRole("searchbox", { name: "搜索服装秀名称" });
  await expect(search).toBeFocused();
  await expect(dialog.getByRole("listitem")).toHaveCount(30);
  await expect(dialog.getByRole("button", { name: original, exact: true })).toHaveAttribute("aria-current", "true");
  await dialog.screenshot({ path: "output/playwright/runway-directory-desktop.png", animations: "disabled" });
  await dialog.getByRole("button", { name: "加载更多服装秀" }).click();
  await expect(dialog.getByRole("listitem")).toHaveCount(30);
  await dialog.getByRole("button", { name: "重试加载更多" }).press("Enter");
  await expect(dialog.getByRole("listitem")).toHaveCount(60);
  await expect(dialog.getByRole("button", { name: "城市样衣 31", exact: true })).toBeFocused();
  expect(state.nextAttempts()).toBe(2);
  let searching = false;
  let release!: () => void;
  const heldSearch = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${PROJECT}/runway/shows?**`, async route => {
    if (new URL(route.request().url()).searchParams.get("q") === "针织") { searching = true; await heldSearch; }
    return route.fallback();
  });
  await search.focus();
  await search.dispatchEvent("compositionstart");
  await search.fill("zhenzhi");
  await page.waitForTimeout(350);
  expect(state.terms).not.toContain("zhenzhi");
  await search.fill("针织");
  await search.dispatchEvent("compositionend", { data: "针织" });
  try {
    await expect.poll(() => searching).toBe(true);
    await expect(dialog.getByRole("button", { name: original, exact: true })).toHaveAttribute("aria-disabled", "true");
    await expect(dialog.getByText("搜索结果更新中，暂时显示上次列表。")).toBeVisible();
    await expect(dialog.getByRole("listitem")).toHaveCount(60);
  } finally { release(); }
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await dialog.getByRole("button", { name: "已归档", exact: true }).click();
  const deep = dialog.getByRole("button", { name: deepTitle, exact: true });
  await expect(deep).toBeVisible();
  await search.focus();
  await search.press("ArrowDown");
  await expect(deep).toBeFocused();
  await deep.press("Enter");
  await expect(dialog.getByRole("button", { name: "重试打开" })).toBeVisible();
  await expect(search).toHaveValue("针织");
  await dialog.getByRole("button", { name: "重试打开" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: deepTitle, exact: true })).toBeVisible();
  expect(state.selections()).toBeGreaterThanOrEqual(2);
});

test("服装秀目录首屏失败可恢复，无匹配时可清空并用 Escape 返回菜单触发器", async ({ page }) => {
  const { dialog, menu, reconnect } = await directory(page, true);
  await expect(dialog.getByRole("alert")).toContainText("目录暂不可用");
  await expect(dialog.getByText("项目中还没有服装秀")).toHaveCount(0);
  reconnect();
  await dialog.getByRole("button", { name: "重新读取目录" }).click();
  await expect(dialog.getByRole("button", { name: original, exact: true })).toBeVisible();
  await dialog.getByRole("searchbox").fill("不存在的秀场");
  await expect(dialog.getByRole("heading", { name: "没有匹配的服装秀" })).toBeVisible();
  await dialog.getByRole("button", { name: "清空搜索词" }).click();
  await expect(dialog.getByRole("button", { name: original, exact: true })).toBeVisible();
  await dialog.getByRole("searchbox").press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
});

test("打开详情仍在等待时可用 Escape 离开目录，迟到回执不切换作品", async ({ page }) => {
  const { dialog } = await directory(page);
  let started = false, finished = false;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${PROJECT}/runway/shows/show-2`, async route => {
    started = true;
    await hold;
    try {
      await route.fulfill({ json: runwayShowFixture({ id: "show-2", projectId: PROJECT, title: "迟到作品", runs: [] }) });
    } finally { finished = true; }
  });
  const originalUrl = page.url();
  try {
    await dialog.getByRole("button", { name: "城市样衣 2", exact: true }).click();
    await expect.poll(() => started).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  } finally { release(); }
  await expect.poll(() => finished).toBe(true);
  await expect(page.getByRole("heading", { name: original, exact: true })).toBeVisible();
  await expect(page).toHaveURL(originalUrl);
});
