import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { workspaceFixture } from "../visual/workspace-fixture";
import { PROJECT } from "../visual/fixtures";
import { prepareZhiya } from "./zhiya-fixture";
import { chooseValue, valueControl } from "./choice-control";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";

test("系列配色按真实色值选取并保存子集，键盘换基准与预览不产生写入", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  const data = workspaceFixture();
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  const { writes } = await seedCollectionWorkbench(page, PROJECT, data);
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  await page.getByRole("tab", { name: "设计方向", exact: true }).click();
  const add = page.getByRole("button", { name: "添加颜色", exact: true });
  await add.click(); await add.click();
  const dnaWrites = () => writes.filter(row => row.path.endsWith("/dna"));
  await expect.poll(() => (dnaWrites().at(-1)?.body.palette as unknown[] | undefined)?.length).toBe(3);
  const before = dnaWrites().length;
  await page.getByRole("button", { name: "探索配色", exact: true }).click();
  const panel = page.getByRole("region", { name: "配色探索" });
  const bases = panel.getByRole("group", { name: "基准色" }).getByRole("radio");
  await expect(bases).toHaveCount(2);
  await bases.nth(0).focus();
  await bases.nth(0).press("ArrowRight");
  await expect(bases.nth(1)).toBeChecked();
  await expect(bases.nth(1)).toBeFocused();
  await expect(panel.getByText("同色 2 项")).toBeVisible();
  const suggestions = panel.getByRole("list", { name: "建议颜色" });
  const hex = (await suggestions.locator("code").first().textContent())?.toLowerCase();
  if (!hex) throw new Error("缺少建议色值");
  await panel.getByLabel("建议色 1 名称").fill("雾砂");
  await suggestions.getByRole("checkbox").nth(1).uncheck();
  await suggestions.getByRole("checkbox").nth(2).uncheck();
  await chooseValue(valueControl(panel, "追加数量"), "1");
  await chooseValue(valueControl(panel, "追加数量"), "3");
  await expect(panel.getByLabel("建议色 1 名称")).toHaveValue("雾砂");
  await expect(suggestions.getByRole("checkbox").nth(1)).not.toBeChecked();
  const strip = panel.getByRole("list", { name: "应用后色板" });
  await expect(strip.getByRole("listitem")).toHaveCount(4);
  await expect(strip.getByRole("listitem").last()).toHaveAttribute("aria-label", `第 4 色 雾砂 ${hex.toUpperCase()}`);
  await mkdir("output/playwright/palette-exploration", { recursive: true });
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "output/playwright/palette-exploration/selected-1440.png", animations: "disabled" });
  expect(dnaWrites()).toHaveLength(before);
  await panel.getByRole("button", { name: "应用配色" }).click();
  await expect.poll(() => dnaWrites().length).toBeGreaterThan(before);
  expect(dnaWrites().at(-1)?.body.palette).toEqual([
    { hex: "#263950", name: "藏蓝" }, { hex: "#D8C8B6", name: "新系列色" },
    { hex: "#D8C8B6", name: "新系列色" }, { hex, name: "雾砂" },
  ]);
  await expect(page.getByLabel("颜色 4 名称")).toHaveValue("雾砂");
});
