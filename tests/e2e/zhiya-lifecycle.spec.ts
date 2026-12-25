import { expect, test } from "@playwright/test";
import { NOW, PROJECT } from "../visual/fixtures";
import { assistantTool, elementBox, loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test.setTimeout(60_000);

test("桌面聊天展开偏好按账号、项目隔离", async ({ page }) => {
  const state = await prepareZhiya(page);
  let account = "visual-designer";
  await page.route("**/api/me", route => route.fulfill({ json: {
    user: { id: account, email: "designer@example.com", name: "设计师" },
  } }));
  await page.route("**/api/projects/second", route => route.fulfill({ json: {
    id: "second", name: "针织系列探索", archived: false, assetCount: 3,
    coverAssetId: "look", coverUrl: "/visual-garment.svg", createdAt: NOW, updatedAt: NOW,
  } }));
  await page.route("**/api/projects/second/agent-conversations*", route => route.fulfill({ json: {
    items: [{ id: "second-chat", mode: "workflow", projectId: "second", title: "针织系列", createdAt: NOW, updatedAt: NOW, archivedAt: null }], nextCursor: null,
  } }));
  await page.addInitScript(() => {
    if (localStorage.getItem("zhiya-preference-fixture")) return;
    localStorage.setItem("zhiya-preference-fixture", "1");
    localStorage.setItem("fashion:workspace-split:visual-designer:atelier-visual", JSON.stringify({ open: false, width: 420 }));
    localStorage.setItem("fashion:workspace-split:visual-designer:second", JSON.stringify({ open: true, width: 360 }));
  });
  await loadZhiya(page);
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await page.goto("/second");
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await expect(input).toBeVisible();
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await page.goto(`/${PROJECT}`);
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await openZhiya(page);
  const assistant = page.getByRole("complementary", { name: "设计助手", exact: true });
  // The input becomes visible before the opening scale transition finishes.
  await expect(assistant).toHaveCSS("transform", "none");
  expect((await elementBox(assistant)).width).toBeCloseTo(400, 0);
  await expect(input).toBeVisible();
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await expect(input).toBeHidden();
  account = "another-designer";
  await page.reload();
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await openZhiya(page);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fashion:workspace-split:another-designer:atelier-visual") ?? "{}").open)).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fashion:workspace-split:visual-designer:atelier-visual") ?? "{}").open)).toBe(false);
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});
