import { expect, test } from "@playwright/test";
import { PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";

test("核心款选择器分批展示 120 张项目图，组合输入与取消都不会提交系列", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  const data = workspaceFixture();
  data.assets.push(...Array.from({ length: 120 - data.assets.length }, (_, i) => {
    const n = data.assets.length + i + 1;
    return { id: `batch-${n}`, name: n === 120 ? "针织压轴款" : `备选外套 ${n}`,
      thumbnailUrl: `/test-picker-thumbs/${n}.png`, url: "/visual-garment.svg" };
  }));
  const thumbnails = new Set<string>();
  const creates: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/collections") creates.push(request.url());
  });
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WkAAAAASUVORK5CYII=", "base64");
  await page.route("**/test-picker-thumbs/*.png", route => {
    thumbnails.add(new URL(route.request().url()).pathname);
    return route.fulfill({ contentType: "image/png", body: image });
  });
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  await page.getByRole("button", { name: "新建系列", exact: true }).click();
  const create = page.getByRole("region", { name: "建立系列" });
  const open = create.getByRole("button", { name: "选择项目设计图" });
  const picker = page.getByRole("dialog", { name: "选择系列核心款" });
  const options = picker.getByRole("button", { name: /^选择图片 \d+$/ });
  await open.click();
  await expect(options).toHaveCount(24);
  expect(thumbnails.has("/test-picker-thumbs/120.png")).toBe(false);
  await picker.getByRole("button", { name: /^加载更多图片/ }).click();
  await expect(options).toHaveCount(48);
  await picker.getByRole("button", { name: "选择图片 40", exact: true }).click();
  await picker.getByRole("button", { name: "取消", exact: true }).click();
  await expect(create.getByText("备选外套 40", { exact: true })).toHaveCount(0);
  await open.click();
  await expect(options).toHaveCount(24);
  const search = picker.getByRole("searchbox");
  await search.dispatchEvent("compositionstart");
  await search.fill("zhen");
  await search.press("Enter");
  await expect(options).toHaveCount(24);
  await search.fill("针织");
  await search.dispatchEvent("compositionend", { data: "针织" });
  await expect(options).toHaveCount(1);
  await search.press("Enter");
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "选择图片 120", exact: true }).click();
  await picker.getByRole("button", { name: "确认选择 1 张" }).click();
  await expect(create.getByRole("img", { name: "核心款：针织压轴款" })).toBeVisible();
  expect(creates).toEqual([]);
});
