import { expect, type Page } from "@playwright/test";

export async function openCanvasFunction(page: Page, name: string, exportScope: "整张画布" | "所选对象" | "画框" | "选择范围" = "整张画布") {
  const catalog = page.getByRole("dialog", {
    name: "全部功能模块",
    exact: true,
  });
  if (!(await catalog.isVisible()))
    await page
      .getByRole("button", { name: "全部功能模块", exact: true })
      .click();
  await catalog.getByRole("searchbox", { name: "搜索功能" }).fill(name);
  await catalog.getByRole("button", { name, exact: true }).last().click();
  await expect(catalog).toBeHidden();
  if (name === "导出画布 PNG" && exportScope !== "选择范围") {
    const dialog = page.getByRole("dialog", { name, exact: true });
    const empty = page.getByRole("alert").filter({ hasText: "当前没有可导出的可见对象" });
    await expect(dialog.or(empty).first()).toBeVisible();
    if (await dialog.isVisible()) {
      await dialog.getByRole("radio", { name: exportScope, exact: true }).click();
      await dialog.getByRole("button", { name: "下载 PNG" }).click();
    }
  }
}

export async function returnCanvasHome(page: Page) {
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.getByRole("button", { name: "回到主页", exact: true }).click();
}
