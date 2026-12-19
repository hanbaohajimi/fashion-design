import { seedFittingRoom } from "./fitting-room-fixture";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { elementBox, prepareZhiya, loadZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { useCanvasPhotograph } from "./canvas-photo-fixture";
import { workspaceFixture } from "../visual/workspace-fixture";
import { PROJECT } from "../visual/fixtures";
import { runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";

const output = "output/canvas-all-functions";
const fittingRoomPath = `/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`;
const entries = [
  { panel: "planning", title: "系列工作台", field: "面料关键词，以逗号或换行分隔" },
  { panel: "runway", title: "服装秀", field: "服装秀名称" },
] as const;

async function setup(page: Page, width = 1440, count = 1) {
  const state = await prepareZhiya(page, {
    count,
    realClock: true,
    viewport: { width, height: width < 768 ? 844 : 900 },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await useCanvasPhotograph(page);
  const data = workspaceFixture();
  await seedCollectionWorkbench(page, PROJECT, data);
  let fail = false;
  await page.route(`**/api/projects/${PROJECT}/studio`, (route) =>
    fail
      ? route.fulfill({ status: 503, json: { message: "模拟资料读取失败" } })
      : route.fulfill({ json: data }),
  );
  await seedFittingRoom(page);
  const show = runwayShowFixture({ projectId: PROJECT, runs: [] });
  await page.route(`**/api/projects/${PROJECT}/runway/shows?**`, (route) =>
    route.fulfill({ json: { items: [show], nextCursor: null } }),
  );
  await page.route(
    `**/api/projects/${PROJECT}/runway/shows/${show.id}`,
    (route) => route.fulfill({ json: show }),
  );
  await mkdir(output, { recursive: true });
  return Object.assign(state, {
    setFail: (value: boolean) => {
      fail = value;
    },
    data,
  });
}

test("画布内打开服装秀目录后，Tab 在最上层目录内往返", async ({ page }) => {
  await setup(page);
  await loadZhiya(page);
  await openCanvasFunction(page, "服装秀");
  const trigger = page.getByRole("button", { name: "全部服装秀", exact: true });
  await trigger.click();
  const directory = page.getByRole("dialog", { name: "全部服装秀", exact: true });
  const last = directory.getByRole("button", { name: "庭院亚麻秀", exact: true });
  const first = directory.getByRole("button").first();
  await last.focus();
  await last.press("Tab");
  await expect(first).toBeFocused();
  await first.press("Shift+Tab");
  await expect(last).toBeFocused();
  await last.press("Escape");
  await expect(directory).toBeHidden();
  await expect(trigger).toBeFocused();
});

async function edit(
  panel: (typeof entries)[number],
  dialog: Locator,
) {
  const field = dialog.getByRole("textbox", {
    name: panel.field,
    exact: true,
  });
  await field.fill(`${panel.title}待继续的草稿`);
  return field;
}

for (const width of [1440, 390])
  for (const panel of entries) {
    test(`${width}px${panel.title}在当前画布展开，重开保留原界面与草稿`, async ({
      page,
    }) => {
      const state = await setup(page, width);
      await loadZhiya(page);
      const canvas = await page
        .getByLabel("无限白板", { exact: true })
        .elementHandle();
      const image = page.getByRole("group", {
        name: "通勤外套 1",
        exact: true,
      });
      const material = await image.elementHandle();
      if (!material) throw new Error("画布上未找到通勤外套 1");
      await material.waitForElementState("stable");
      const beforePan = await elementBox(image);
      const delta = { x: 30, y: 70 };
      await page.mouse.move(width / 2, 330);
      await page.mouse.wheel(delta.x, delta.y);
      // The wheel event can return before tldraw paints the new camera position.
      await expect.poll(async () => {
        const box = await elementBox(image);
        return {
          x: Math.round(beforePan.x - box.x),
          y: Math.round(beforePan.y - box.y),
        };
      }).toEqual(delta);
      const position = await elementBox(image);
      await openCanvasFunction(page, panel.title);
      const dialog = page.getByRole("dialog", {
        name: panel.title,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      const input = await edit(panel, dialog);
      const identity = await input.elementHandle();
      await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
      await expect(page.locator("[data-archive-navigation]")).toHaveCount(0);
      await dialog
        .getByRole("button", { name: "返回画布", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("button", { name: "全部功能模块", exact: true }),
      ).toBeFocused();
      expect(await canvas?.evaluate((element) => element.isConnected)).toBe(
        true,
      );
      expect(await image.boundingBox()).toEqual(position);
      await openCanvasFunction(page, panel.title);
      await expect(input).toHaveValue(`${panel.title}待继续的草稿`);
      expect(await identity?.evaluate((element) => element.isConnected)).toBe(
        true,
      );
      await page.screenshot({
        path: `${output}/${panel.panel}-${width}.png`,
        animations: "disabled",
      });
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
      expect(state.mutations).toEqual(panel.panel === "planning" ? ["PATCH /api/collections/collection-1/dna"] : []);
      expect(state.errors).toEqual([]);
    });
  }

test("全部功能从当前画布进入独立试衣间并返回", async ({
  page,
}) => {
  await setup(page);
  await loadZhiya(page);
  await openCanvasFunction(page, "试衣间");
  const room = page.getByRole("region", { name: "试衣间", exact: true });
  await expect(
    room.getByRole("tab", { name: "当前搭配", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(fittingRoomPath);
  await expect(page.getByLabel("无限白板", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "试衣间项目", exact: true })).toBeVisible();
  await expect(page.locator("[data-canvas-project-panel]")).toHaveCount(0);
  await page.screenshot({
    path: `${output}/fitting-room-from-canvas.png`,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL(`/${PROJECT}`);
  await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
});

test("系列工作台资料读取失败后可在原画布重试", async ({ page }) => {
  const state = await setup(page);
  state.setFail(true);
  await loadZhiya(page);
  await openCanvasFunction(page, "系列工作台");
  const dialog = page.getByRole("dialog", { name: "系列工作台", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("模拟资料读取失败");
  state.setFail(false);
  await dialog
    .getByRole("button", { name: "重新读取资料", exact: true })
    .click();
  await expect(dialog.getByRole("tab", { name: "设计方向", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await openCanvasFunction(page, "系列工作台");
  await expect(
    page.getByRole("dialog", { name: "系列工作台", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  expect(state.errors).toEqual([]);
});

test("窄桌面试衣间内的搭配区不遮挡返回画布操作", async ({ page }) => {
  const state = await setup(page, 900);
  await loadZhiya(page);
  await openCanvasFunction(page, "试衣间");
  const room = page.getByRole("region", { name: "试衣间", exact: true });
  await expect(
    room.getByRole("tab", { name: "当前搭配", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(fittingRoomPath);
  await expect(page.locator("dialog:modal")).toHaveCount(0);
  const back = page.getByRole("button", { name: "返回画布", exact: true });
  await expect(back).toBeInViewport();
  await back.click();
  await expect(page).toHaveURL(`/${PROJECT}`);
  await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("服装秀保存需求后仍留在当前画布，关闭重开继续同一份需求", async ({
  page,
}) => {
  const state = await setup(page);
  const original = runwayShowFixture({ projectId: PROJECT, runs: [] });
  let writes = 0;
  await page.route(
    `**/api/projects/${PROJECT}/runway/shows/${original.id}`,
    (route) => {
      if (route.request().method() !== "PATCH")
        return route.fulfill({ json: original });
      writes++;
      const body = route.request().postDataJSON();
      return route.fulfill({
        json: { ...original, title: body.title, draft: body.draft, version: 2 },
      });
    },
  );
  await loadZhiya(page);
  await openCanvasFunction(page, "服装秀");
  const dialog = page.getByRole("dialog", { name: "服装秀", exact: true });
  const name = dialog.getByRole("textbox", { name: "服装秀名称", exact: true });
  await name.fill("画布内保存的服装秀");
  await dialog.getByRole("button", { name: "保存需求", exact: true }).click();
  await expect(
    dialog.getByRole("heading", { name: "画布内保存的服装秀", exact: true }),
  ).toBeVisible();
  expect(writes).toBe(1);
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await dialog.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(dialog).toBeHidden();
  await openCanvasFunction(page, "服装秀");
  await expect(name).toHaveValue("画布内保存的服装秀");
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  expect(state.errors).toEqual([]);
});

test("服装秀从同一画布选择服装和单张背景，取消保留草稿", async ({ page }) => {
  await setup(page, 1440, 2);
  const original = runwayShowFixture({ projectId: PROJECT, runs: [] });
  const writes: (typeof original)["draft"][] = [];
  await page.route(`**/api/projects/${PROJECT}/runway/shows/${original.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fulfill({ json: original });
    const body = route.request().postDataJSON();
    writes.push(body.draft);
    return route.fulfill({ json: { ...original, title: body.title, draft: body.draft, version: 2 } });
  });
  await loadZhiya(page);
  await openCanvasFunction(page, "服装秀");
  const dialog = page.getByRole("dialog", { name: "服装秀", exact: true });
  const prompt = "保留服装的廓形，在庭院走秀";
  await dialog.getByRole("textbox", { name: "秀场需求" }).fill(prompt);
  const picker = page.getByRole("region", { name: "服装秀选图" });
  const first = page.getByRole("group", { name: "通勤外套 1", exact: true });
  const second = page.getByRole("group", { name: "通勤外套 2", exact: true });

  await dialog.getByRole("button", { name: "模特", exact: true }).click();
  await expect(picker).toContainText("选择模特图片");
  await picker.getByRole("button", { name: "取消" }).click();
  await expect(dialog.getByRole("textbox", { name: "秀场需求" })).toHaveValue(prompt);

  await dialog.getByRole("button", { name: "服装", exact: true }).click();
  await expect(dialog).toBeHidden();
  await first.click({ force: true });
  await second.click({ force: true, modifiers: ["Shift"] });
  await expect(picker).toContainText("已选 2 张图片");
  await page.screenshot({ path: `${output}/runway-canvas-picker.png`, animations: "disabled" });
  await picker.getByRole("button", { name: "使用所选图片" }).click();
  await expect(dialog.getByRole("button", { name: "服装", exact: true })).toBeFocused();

  for (const image of [first, second]) {
    await dialog.getByRole("button", { name: "秀场背景", exact: true }).click();
    await image.click({ force: true });
    await picker.getByRole("button", { name: "使用所选图片" }).click();
  }

  await dialog.getByRole("button", { name: "保存需求" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ prompt, inputs: [
    { kind: "cloth", sourceType: "asset", sourceId: "look-0" },
    { kind: "cloth", sourceType: "asset", sourceId: "look-1" },
    { kind: "background", sourceType: "asset", sourceId: "look-1" },
  ] });
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  await page.screenshot({ path: `${output}/runway-canvas-references.png`, animations: "disabled" });
});

test("从服装秀深链去画布选图时保留同一份草稿", async ({ page }) => {
  await setup(page);
  await page.goto(`/${PROJECT}/studio?tab=runway&showId=show-1`);
  await page.getByRole("textbox", { name: "秀场需求" }).fill("让模特走过石板庭院");
  await page.getByRole("button", { name: "模特", exact: true }).click();
  const picker = page.getByRole("region", { name: "服装秀选图" });
  await expect(picker).toContainText("选择模特图片");
  await page.getByRole("group", { name: "通勤外套 1", exact: true }).click({ force: true });
  await picker.getByRole("button", { name: "使用所选图片" }).click();
  const dialog = page.getByRole("dialog", { name: "服装秀", exact: true });
  await expect(dialog.getByRole("textbox", { name: "秀场需求" })).toHaveValue("让模特走过石板庭院");
  await expect(dialog.getByRole("button", { name: "移除素材 1" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
});

test("只读项目的新增面板沿用编辑权限", async ({ page }) => {
  const state = await setup(page);
  state.data.capabilities.edit = false;
  await loadZhiya(page);
  for (const panel of entries) {
    await openCanvasFunction(page, panel.title);
    const dialog = page.getByRole("dialog", { name: panel.title, exact: true });
    await expect(
      dialog.getByRole("textbox", { name: panel.field, exact: true }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "返回画布", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
});
