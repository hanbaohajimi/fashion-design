import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { prepareImageEditing } from "./image-editing-fixture";
import { imageToolEntries } from "../../apps/web/src/modules/board/workflow/image-tool-entry";
import { emptyCanvasCreationDraft } from "../../packages/shared/src/canvas-creations";
import { prepareNodeEntry } from "./node-entry-fixture";
import { loadZhiya } from "./zhiya-fixture";
import { NOW, PROJECT } from "../visual/fixtures";
import { openCanvasFunction } from "./canvas-function-navigation";

test.setTimeout(90_000);
for (const width of [1440, 390]) test(`${width}px 历史图片不可覆盖时仍可使用全部图片工具，打开不执行`, async ({ page }) => {
  const state = await prepareImageEditing(page, width, width < 700 ? 844 : 900);
  const image = page.getByRole("group", { name: "藏蓝通勤外套", exact: true });
  const box = await image.boundingBox(); if (!box) throw new Error("缺少图片");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("toolbar", { name: "常用图片工具", exact: true })).toHaveCount(0);
  await mkdir("output/playwright/image-tools-fix", { recursive: true });
  await page.getByRole("textbox", { name: "本次创作要求" }).fill("保留这条独立创作草稿");
  for (const entry of imageToolEntries) {
    await openCanvasFunction(page, entry.label);
    const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true }).filter({ visible: true });
    await expect(workspace).toBeVisible();
    if (entry.action === "crop") await expect(workspace.getByRole("button", { name: "裁剪比例", exact: true })).toBeVisible();
    else if (entry.action === "orient") await expect(workspace.getByLabel("旋转角度", { exact: true })).toBeVisible();
    else if (entry.action === "remove_background") await expect(workspace.getByRole("button", { name: "移除背景并生成新版本", exact: true })).toBeVisible();
    if (entry.action === "remove_background") await workspace.screenshot({ path: `output/playwright/image-tools-fix/editor-${width}.png` });
    await workspace.getByRole("button", { name: "关闭图片工作区", exact: true }).click();
    await expect(workspace).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "本次创作要求" })).toHaveValue("保留这条独立创作草稿");
  }
  expect(state.commands).toEqual([]); expect(state.masks).toEqual([]); expect(state.errors).toEqual([]);
});

test("生成结果自动贴合画布边框并能双击编辑当前版本", async ({ page }) => {
  const state = await prepareNodeEntry(page);
  const id = randomUUID();
  const draft = emptyCanvasCreationDraft();
  state.items.push({
    id, projectId: PROJECT, title: "新款外套", module: "image", revision: 0, position: { x: 390, y: 75 },
    draft: { ...draft, parameters: { ...draft.parameters, width: 1024, height: 1024 } },
    resource: null, currentResult: null, currentResultNodeId: null, runs: [], removed: false, createdAt: NOW, updatedAt: NOW,
  });
  await loadZhiya(page);
  const image = page.locator(`[data-creation-id="${id}"]`);
  await image.getByRole("button", { name: "描述画面", exact: true }).click();
  await page.getByRole("textbox", { name: "本次创作要求" }).fill("生成一件藏蓝通勤外套");
  await page.getByRole("button", { name: "生成", exact: true }).click();
  await expect(image.getByRole("img", { name: "新款外套", exact: true })).toBeVisible();
  await expect.poll(() => {
    const document = state.saves.at(-1)?.snapshot.document as { store?: Record<string, { props?: { creationId?: string; w: number; h: number } }> } | undefined;
    return Object.values(document?.store ?? {}).find(record => record.props?.creationId === id)?.props;
  }).toMatchObject({ w: 540, h: 303.75 });
  await expect(page.getByRole("toolbar", { name: "常用图片工具" })).toHaveCount(0);
  const bounds = await image.boundingBox();
  if (!bounds) throw new Error("生成图片不可见");
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const workspace = page.getByRole("dialog", { name: "图片工作区", exact: true });
  await expect(workspace.locator('img[src="/api/design-assets/image-1/content"]')).toBeVisible();
  expect(state.imageCalls()).toBe(1);
  expect(state.commands).toEqual([]);
  expect(state.errors).toEqual([]);
});
