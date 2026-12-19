import { expect, type Page } from "@playwright/test";
import { PROJECT } from "../visual/fixtures";

const legacyTabs = ["tasks", "styles", "experiments", "patterns", "presentation", "tech", "samples", "team", "brand"];

export const studioSurfaces = [
  ...legacyTabs.map(name => ({ name, url: `/${PROJECT}/studio?tab=${name}` })),
  { name: "planning", url: `/${PROJECT}/studio?tab=planning` },
  { name: "runway", url: `/${PROJECT}/studio?tab=runway&showId=show-1&runId=run-1` },
  { name: "fitting-room", url: `/${PROJECT}/studio?tab=wardrobe` },
];

/** Check the resolved destination before measuring geometry or capturing a loading skeleton. */
export async function openSurface(page: Page, name: string, url: string) {
  await page.goto(url);
  if (legacyTabs.includes(name) || name === "workbench") {
    await expect(page).toHaveURL(`/${PROJECT}`);
    await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "全部功能模块", exact: true })).toBeInViewport();
  } else if (name === "planning") {
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("tab", { name: "设计方向", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("textbox", { name: /面料关键词/ })).toBeVisible();
  } else if (name === "runway") {
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("list", { name: "服装秀制作流程" })).toBeVisible();
    await expect(page.getByText("查看模特和服装原图", { exact: true })).toBeVisible();
  } else if (name === "fitting-room") {
    await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}`);
    await expect(page.getByAltText("默认模特参考图")).toBeVisible();
    const room = page.getByRole("region", { name: "试衣间", exact: true });
    const lighting = await room.getByRole("radiogroup", { name: "场景光色" }).boundingBox();
    const rail = await room.getByRole("complementary").boundingBox();
    if (!lighting || !rail) throw new Error("试衣间场景光色栏或操作区不可见");
    expect(
      lighting.x + lighting.width <= rail.x || lighting.y + lighting.height <= rail.y,
      "试衣间操作区应在光色栏右侧或下方，不遮挡末尾选项",
    ).toBe(true);
  } else if (name === "fabrics") {
    await expect(page.getByRole("img", { name: "棉布、哑光、通勤", exact: true }).first()).toBeVisible();
  }
  await expect(page.locator("main")).toBeVisible();
}
