import { expect, type Locator } from "@playwright/test";

export async function chooseAdvancedImageTool(workspace: Locator, name: string) {
  await workspace.getByRole("button", { name: "更多", exact: true }).click();
  await workspace.getByRole("menuitem", { name, exact: true }).click();
}

export async function expectImageFact(workspace: Locator, fact: string) {
  await workspace.getByRole("button", { name: "图片信息", exact: true }).click();
  await expect(workspace.page().getByRole("group", { name: "图片信息选项", exact: true }).getByText(fact, { exact: true })).toBeVisible();
  await workspace.page().keyboard.press("Escape");
}

export async function openImageReview(workspace: Locator) {
  await workspace.getByRole("button", { name: "设计过程", exact: true }).click();
  await workspace.page().getByRole("dialog", { name: "设计过程", exact: true }).getByRole("button", { name: "评审记录" }).click();
}

export async function returnToSourceImage(workspace: Locator) {
  await expect(workspace.getByRole("button", { name: "返回来源图片", exact: true })).toHaveCount(0);
  await workspace.getByRole("button", { name: "设计过程", exact: true }).click();
  const process = workspace.page().getByRole("dialog", { name: "设计过程", exact: true });
  await process.getByRole("button", { name: "返回来源图片", exact: true }).click();
}

export async function openImageComparison(workspace: Locator, assetId?: string) {
  await workspace.getByRole("button", { name: "设计过程", exact: true }).click();
  const process = workspace.page().getByRole("dialog", { name: "设计过程", exact: true });
  const target = assetId ? process.locator(`[data-process-node="image:${assetId}"]`) : process;
  await target.getByRole("button", { name: /与当前图对比$/ }).first().click();
  return process;
}

export async function imageScale(workspace: Locator) {
  return workspace.getByLabel("图片查看区域", { exact: true }).getByRole("img").first().evaluate((image: HTMLImageElement) => image.getBoundingClientRect().width / image.naturalWidth);
}

export async function zoomImageToDetail(workspace: Locator) {
  await workspace.getByRole("button", { name: "缩放比例" }).click();
  await workspace.page().getByRole("menuitemradio", { name: "200%", exact: true }).click();
  await expect.poll(() => imageScale(workspace)).toBeCloseTo(2, 2);
}
