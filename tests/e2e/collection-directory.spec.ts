import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { workspaceFixture } from "../visual/workspace-fixture";
import { PROJECT } from "../visual/fixtures";

async function setup(page: Page, count: number) {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const data = workspaceFixture();
  const series = Array.from({ length: count }, (_, i) => ({ id: `series-${i + 1}`, name: `城市衣橱 ${i + 1}` }));
  data.collections.splice(0, data.collections.length, ...series);
  data.assets.forEach((asset, i) => Object.assign(asset, {
    name: ["通勤夹克正面", "松影双排扣大衣", "袖口细节"][i],
    url: ["/lookbook/look-02.webp", "/prototype-assets/impeccable/coat-original.png", "/prototype-assets/impeccable/coat-cuff.png"][i],
  }));
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  const state = await seedCollectionWorkbench(page, PROJECT, data);
  return { data, state };
}
async function open(page: Page) { await loadZhiya(page); await openCanvasFunction(page, "系列工作台"); }
async function changeHero(page: Page, number: number) {
  await page.getByRole("button", { name: "选择项目设计图", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "选择系列核心款" });
  await picker.getByRole("button", { name: `选择图片 ${number}`, exact: true }).click();
  await picker.getByRole("button", { name: "确认选择 1 张", exact: true }).click();
}

test("跨页按名寻找核心款，续页重试保留已读系列，选择后重开进入同一系列", async ({ page }) => {
  const { state, data } = await setup(page, 107);
  const last = data.collections[106];
  if (!last) throw new Error("缺少验证系列");
  last.name = "夜航 · 胶囊系列";
  const queries: string[] = []; let failNext = true;
  await page.route("**/api/collections?**", route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params.get("q") || "");
    if (params.has("cursor") && failNext) {
      failNext = false; return route.fulfill({ status: 503, json: { message: "续页暂不可用" } });
    }
    return route.fallback();
  });
  await open(page);
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  const list = page.getByRole("list", { name: "项目系列" });
  await expect(list.getByRole("listitem")).toHaveCount(30);
  await page.getByRole("button", { name: "新建系列" }).press("Enter");
  await expect(page.getByRole("heading", { name: "建立系列" })).toBeFocused();
  await page.getByRole("button", { name: "返回系列列表" }).press("Enter");
  await expect(page.getByRole("button", { name: "新建系列" })).toBeFocused();
  await page.getByRole("button", { name: "加载更多系列" }).press("Enter");
  await expect(list.getByRole("listitem")).toHaveCount(30);
  await page.getByRole("button", { name: "重试加载更多" }).press("Enter");
  await expect(list.getByRole("listitem")).toHaveCount(60);
  await expect(list.getByRole("button", { name: "城市衣橱 31", exact: true })).toBeFocused();
  const search = page.getByRole("searchbox", { name: "搜索系列" });
  await search.focus(); await search.dispatchEvent("compositionstart");
  await search.fill("yehang"); await page.waitForTimeout(360);
  expect(queries).not.toContain("yehang");
  await search.fill("夜航"); await search.dispatchEvent("compositionend", { data: "夜航" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await search.press("ArrowDown");
  const chosen = list.getByRole("button", { name: last.name });
  await expect(chosen).toBeFocused(); await chosen.press("Enter");
  await expect(page.getByRole("heading", { name: last.name, exact: true })).toBeVisible();
  await page.reload(); await openCanvasFunction(page, "系列工作台");
  await expect(page.getByRole("heading", { name: last.name, exact: true })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("建立前可更换项目核心款，已有系列只打开；命名请求回执丢失后重开核实原作品", async ({ page }) => {
  const { data, state } = await setup(page, 1);
  const requests: unknown[] = [];
  await page.route("**/api/collections", route => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    requests.push(body);
    data.collections.push({ id: "new-series", name: body.name });
    return route.abort("connectionreset");
  });
  await open(page);
  await page.getByRole("button", { name: "切换系列" }).click();
  await page.getByRole("button", { name: "新建系列" }).click();
  await expect(page.getByRole("button", { name: "打开已有系列" })).toBeVisible();
  expect(requests).toEqual([]);
  await changeHero(page, 2);
  const name = page.getByRole("textbox", { name: "系列名称（选填）" });
  await name.fill("松影 · 秋冬通勤");
  await name.dispatchEvent("compositionstart");
  await name.press("Enter"); await name.dispatchEvent("compositionend", { data: "勤" });
  expect(requests).toEqual([]);
  await mkdir("output/playwright/collection-directory", { recursive: true });
  await page.getByRole("region", { name: "建立系列" }).screenshot({ path: "output/playwright/collection-directory/create-hero.png", animations: "disabled" });
  await page.getByRole("button", { name: "建立系列", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开已有系列" })).toBeVisible();
  await page.reload(); await openCanvasFunction(page, "系列工作台");
  await expect(page.getByRole("button", { name: "打开已有系列" })).toBeVisible();
  expect(requests).toEqual([{ heroAssetId: "asset-back", projectId: PROJECT, name: "松影 · 秋冬通勤" }]);
  await page.getByRole("button", { name: "打开已有系列" }).click();
  await expect(page.getByRole("heading", { name: "松影 · 秋冬通勤" })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("本机选图只做预览，名称被占用后可继续使用已导入的同一核心款", async ({ page }) => {
  const { data } = await setup(page, 0);
  let signs = 0, imports = 0;
  const names: string[] = [];
  await page.route("**/api/files/sign-upload", route => {
    signs++;
    return route.fulfill({ json: { deduplicated: true, upload: null, file: { id: "local-core", status: "READY",
      width: 640, height: 840, error: null, thumbnail256Url: "/prototype-assets/impeccable/coat-original.png", thumbnail1024Url: null } } });
  });
  await page.route("**/api/design-assets/import", route => {
    imports++;
    expect(route.request().postDataJSON()).toEqual({ projectId: PROJECT, fileId: "local-core" });
    return route.fulfill({ json: { id: "imported-core" } });
  });
  await page.route("**/api/design-assets/imported-core/content", route => route.fulfill({ path: "apps/web/public/prototype-assets/impeccable/coat-original.png", contentType: "image/png" }));
  await page.route("**/api/collections", route => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON(); names.push(body.name);
    expect(body.heroAssetId).toBe("imported-core");
    if (names.length === 1) return route.fulfill({ status: 409, json: { code: "COLLECTION_NAME_TAKEN", message: "项目中已有同名系列" } });
    return route.fallback();
  });
  await open(page);
  await page.getByLabel("本机核心款图片").setInputFiles("apps/web/public/prototype-assets/impeccable/coat-original.png");
  const name = page.getByRole("textbox", { name: "系列名称（选填）" });
  await name.fill("松影");
  expect([signs, imports]).toEqual([0, 0]);
  await page.getByRole("button", { name: "建立系列", exact: true }).click();
  await expect(page.getByText("项目中已有同名系列", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("松影");
  await expect(page.getByRole("img", { name: "核心款：coat-original.png" })).toBeVisible();
  await name.fill("松影晚装"); await page.getByRole("button", { name: "建立系列", exact: true }).click();
  await expect(page.getByRole("heading", { name: "松影晚装" })).toBeVisible();
  expect(names).toEqual(["松影", "松影晚装"]);
  expect([signs, imports]).toEqual([1, 1]);
  expect(data.collections).toHaveLength(1);
});

test("未受理的命名请求在刷新后恢复原名，只有主动确认才重试", async ({ page }) => {
  await setup(page, 0);
  const submitted: unknown[] = [];
  await page.route("**/api/collections", route => {
    if (route.request().method() !== "POST") return route.fallback();
    submitted.push(route.request().postDataJSON());
    return submitted.length === 1 ? route.abort("connectionreset") : route.fallback();
  });
  await open(page);
  const field = page.getByRole("textbox", { name: "系列名称（选填）" });
  await field.fill("潮汐 · 春夏");
  await page.getByRole("button", { name: "建立系列", exact: true }).click();
  const resume = page.getByRole("button", { name: "确认原建立请求" });
  await expect(resume).toBeEnabled();
  await page.reload(); await openCanvasFunction(page, "系列工作台");
  await expect(field).toHaveValue("潮汐 · 春夏");
  await expect(resume).toBeEnabled();
  expect(submitted).toHaveLength(1);
  await resume.click();
  await expect(page.getByRole("heading", { name: "潮汐 · 春夏" })).toBeVisible();
  expect(submitted).toHaveLength(2);
  expect(submitted[0]).toEqual(submitted[1]);
});
