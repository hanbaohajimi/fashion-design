import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

const artifacts = "output/playwright/project-motion";
test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });
test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await mkdir(artifacts, { recursive: true });
});
async function mockProjects(page: Page) {
  const projects = [
    { id: PROJECT, name: "秋冬通勤服装设计", archived: false, assetCount: 2, coverAssetId: "cover", coverUrl: "/visual-garment.svg", createdAt: NOW, updatedAt: NOW },
    { id: "second", name: "针织系列探索", archived: false, assetCount: 0, coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW },
  ];
  const searches: string[] = [];
  const writes: Array<{ id: string; archived: boolean }> = [];
  await page.route("**/api/projects**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/projects" && route.request().method() === "GET") {
      const search = url.searchParams.get("search") ?? "";
      searches.push(search);
      if (search) await new Promise((resolve) => setTimeout(resolve, 600));
      const items = projects.filter((item) => item.archived === (url.searchParams.get("archived") === "archived") && item.name.includes(search));
      return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 50, hasMore: false } });
    }
    const project = projects.find((item) => url.pathname === `/api/projects/${item.id}`);
    if (project && route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as { archived: boolean };
      project.archived = body.archived;
      writes.push({ id: project.id, archived: body.archived });
      return route.fulfill({ json: project });
    }
    return route.fallback();
  });
  return { searches, writes };
}

test("项目搜索等待IME提交并保留旧结果，归档批次可真实恢复", async ({ page }) => {
  const { searches, writes } = await mockProjects(page);
  await page.goto("/projects");
  await expect(page.locator("[data-project-id]")).toHaveCount(2);
  const search = page.getByRole("searchbox", { name: "搜索项目" });
  await search.dispatchEvent("compositionstart");
  await search.fill("zhen");
  await page.waitForTimeout(350);
  expect(searches.every((value) => value === "")).toBe(true);
  await search.fill("针织");
  await search.dispatchEvent("compositionend");
  await expect.poll(() => searches.includes("针织")).toBe(true);
  await expect(page.locator("[data-project-id]")).toHaveCount(2);
  await expect(page.getByText("正在搜索，暂显示上次结果…")).toBeVisible();
  await expect(page.locator("[data-project-id]")).toHaveCount(1);
  await search.fill("");
  await expect(page.locator("[data-project-id]")).toHaveCount(2);
  for (const id of [PROJECT, "second"]) {
    const card = page.locator(`[data-project-id="${id}"]`);
    await card.locator("summary").click();
    await page.getByRole("group", { name: /项目操作选项$/ }).getByRole("button", { name: "归档", exact: true }).click();
  }
  await expect(page.getByText("已归档 2 个项目", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "项目列表", exact: true }).locator(':scope > [aria-hidden="true"]')).toHaveCount(0);
  await page.screenshot({ path: `${artifacts}/archive-undo.png` });
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(page.locator("[data-project-id]")).toHaveCount(2);
  expect(writes.filter((write) => write.archived)).toHaveLength(2);
  expect(writes.filter((write) => !write.archived)).toHaveLength(2);
});
