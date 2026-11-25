import { expect, test } from "@playwright/test";
import { NOW, PROJECT } from "../visual/fixtures";
import { seedFittingRoom } from "./fitting-room-fixture";
import { prepareZhiya } from "./zhiya-fixture";

const summary = (id: string, name: string) => ({
  id, name, archived: false, assetCount: 0, coverAssetId: null, coverUrl: null,
  createdAt: NOW, updatedAt: NOW, lastEditedAt: NOW,
});

test("无指定项目时先打开首屏项目，续页失败仍可搜索并重试其余项目", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await seedFittingRoom(page);
  const late = summary("later-collection", "跨页羊绒系列");
  let attempts = 0;
  await page.route("**/api/projects?**", route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("cursor")) return route.fulfill({ json: {
      items: [summary(PROJECT, "首屏款式")], hasMore: true, nextCursor: "next-projects", page: 1, total: 2,
    } });
    expect(params.get("cursor")).toBe("next-projects");
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { message: "续页暂时不可用" } })
      : route.fulfill({ json: { items: [late], hasMore: false, nextCursor: null, page: 2, total: 2 } });
  });
  await page.route("**/api/projects/" + late.id, route => route.fulfill({ json: late }));
  await page.goto(`/fitting-room?fromProjectId=${PROJECT}`);
  await expect(page.getByAltText("默认模特参考图")).toBeVisible();
  expect(attempts).toBe(0);
  const selector = page.getByRole("button", { name: "试衣间项目" });
  await selector.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("其余项目暂时无法读取");
  await expect(page.getByRole("listbox", { name: "试衣间项目" }).getByRole("option", { selected: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "重试项目列表" }).click();
  await selector.click();
  await page.getByRole("combobox", { name: "搜索试衣间项目" }).fill("羊绒");
  await page.getByRole("option", { name: late.name }).click();
  await expect(page).toHaveURL(new RegExp("projectId=" + late.id));
  await expect(selector).toHaveText(late.name);
  await page.getByRole("button", { name: "返回画布" }).click();
  await expect(page).toHaveURL(new RegExp("/" + PROJECT + "$"));
  expect(attempts).toBe(2);
});

test("记忆项目可在目录响应前打开，失效的记忆项目回到首个可用项目", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await seedFittingRoom(page);
  const recent = summary("remembered-look", "记忆中的系列");
  await page.addInitScript(({ id, now }) => {
    localStorage.setItem("fashion:creative-visit:visual-designer", JSON.stringify({ projectId: id, path: "/" + id, visitedAt: now }));
  }, { id: recent.id, now: NOW });
  let available = true;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/projects?**", async route => {
    await blocked;
    await route.fulfill({ json: { items: [summary(PROJECT, "首屏款式")], hasMore: false, nextCursor: null, page: 1, total: 1 } });
  });
  await page.route("**/api/projects/" + recent.id, route => available ? route.fulfill({ json: recent })
    : route.fulfill({ status: 403, json: { message: "项目已不可访问" } }));
  const selector = page.getByRole("button", { name: "试衣间项目" });
  try {
    await page.goto("/fitting-room", { waitUntil: "domcontentloaded" });
    await expect(selector).toHaveText(recent.name);
    await expect(page.getByAltText("默认模特参考图")).toBeVisible();
  } finally { release(); }
  available = false;
  await page.reload();
  await expect(page.getByAltText("默认模特参考图")).toBeVisible();
  await expect(selector).not.toHaveText(recent.name);
  await page.goto("/fitting-room?projectId=" + recent.id);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("无法打开所选项目");
  await expect(page.getByAltText("默认模特参考图")).toHaveCount(0);
});

test("试衣间认证服务暂时不可用时保留原地址并可重新验证", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await seedFittingRoom(page);
  let offline = true;
  await page.route("**/api/me", route => offline
    ? route.fulfill({ status: 503, json: { message: "认证服务暂时不可用" } }) : route.fallback());
  await page.goto(`/fitting-room?projectId=${PROJECT}`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("认证服务暂时不可用");
  await expect(page).toHaveURL(new RegExp(`/fitting-room\\?projectId=${PROJECT}$`));
  offline = false;
  await page.getByRole("button", { name: "重新验证" }).click();
  await expect(page.getByAltText("默认模特参考图")).toBeVisible();
});
