import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { prepareHomeShortcut } from "./home-shortcut-fixture";
import { PROJECT } from "../visual/fixtures";
import {
  openCanvasFunction,
  returnCanvasHome,
} from "./canvas-function-navigation";

const output = "output/home-shortcut-projects";

test("首页试衣间新建项目后直接进入独立页", async ({ page }) => {
  const state = await prepareHomeShortcut(page);
  const canvasRequests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/projects/shortcut-project-1/canvas")) canvasRequests.push(path);
  });

  await page.goto("/");
  await page.getByRole("region", { name: "创作快捷入口" }).getByRole("button", { name: "试衣间", exact: true }).click();
  await expect(page).toHaveURL("/fitting-room?projectId=shortcut-project-1");
  const room = page.getByRole("region", { name: "试衣间", exact: true });
  await expect(room.getByRole("tab", { name: "当前搭配", exact: true })).toBeVisible();
  await expect(page.getByLabel("无限白板", { exact: true })).toHaveCount(0);
  await expect(page.locator("[data-canvas-project-panel]")).toHaveCount(0);
  await page.reload();
  await expect(room).toBeVisible();
  expect(canvasRequests).toEqual([]);
  expect(state.projectRequests).toHaveLength(1);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: `${output}/fitting-room-1440.png`, animations: "disabled" });

  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL("/shortcut-project-1");
  await expect(page.getByLabel("无限白板", { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

for (const width of [1440, 1024]) {
  test(`${width}px首页服装秀创建新项目并打开可编辑的秀场需求`, async ({
    page,
  }) => {
    const state = await prepareHomeShortcut(page, width);
    await page.goto("/");
    await page
      .getByRole("region", { name: "创作快捷入口", exact: true })
      .getByRole("button", { name: "服装秀", exact: true })
      .click();
    const runway = page.getByRole("dialog", { name: "服装秀", exact: true });
    const input = runway.getByRole("textbox", { name: "秀场需求", exact: true });
    await expect(input).toBeEditable();
    await expect(input).toHaveValue("");
    await expect(page).toHaveURL("/shortcut-project-1");
    await expect(runway.getByRole("button", { name: "开始制作服装秀", exact: true })).toBeDisabled();
    expect(state.projects.size).toBe(1);
    expect(state.projectRequests).toHaveLength(1);
    expect(state.creationRequests).toHaveLength(0);
    await mkdir(output, { recursive: true });
    await page.screenshot({
      path: `${output}/runway-${width}.png`,
      animations: "disabled",
    });
    expect(state.mutations).toEqual(["POST /api/projects"]);
    expect(state.errors).toEqual([]);
  });
}

test("服装秀快捷创建回执中断后，沿用同一个项目进入服装秀", async ({ page }) => {
  const state = await prepareHomeShortcut(page);
  state.loseCreate();
  await page.goto("/");
  await page.getByRole("button", { name: "服装秀", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "模拟项目创建回执中断" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: "重试创建", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "服装秀", exact: true }).getByRole("textbox", { name: "秀场需求", exact: true }),
  ).toBeEditable();
  await expect(page).toHaveURL("/shortcut-project-1");
  expect(state.projects.size).toBe(1);
  expect(state.projectRequests).toHaveLength(2);
  expect(state.projectRequests[0]).toBe(state.projectRequests[1]);
});

test("创建期间重复点击只有一次请求；成功后再次点击会新建另一个项目", async ({
  page,
}) => {
  const state = await prepareHomeShortcut(page);
  const release = state.holdCreation();
  await page.goto("/");
  const shortcut = page.getByRole("button", { name: "试衣间", exact: true });
  await shortcut.dblclick();
  await expect.poll(() => state.projectRequests.length).toBe(1);
  for (const label of ["服装秀", "试衣间"])
    await expect(
      page.getByRole("button", { name: label, exact: true }),
    ).toBeDisabled();
  release();
  const room = page.getByRole("region", { name: "试衣间", exact: true });
  await expect(room).toBeVisible();
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(room).toBeHidden();
  await returnCanvasHome(page);
  await shortcut.click();
  await expect(room).toBeVisible();
  await expect(page).toHaveURL("/fitting-room?projectId=shortcut-project-2");
  expect(state.projects.size).toBe(2);
  expect(state.projectRequests[0]).not.toBe(state.projectRequests[1]);
});

test("首页项目卡片可继续已有项目，再从全部功能进入独立试衣间", async ({
  page,
}) => {
  const state = await prepareHomeShortcut(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: /项目选择器|选择项目/ }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: /秋冬通勤服装设计/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${PROJECT}$`));
  expect(state.projectRequests).toHaveLength(0);
  await openCanvasFunction(page, "试衣间");
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`);
  await expect(
    page.getByRole("button", { name: "试衣间项目", exact: true }),
  ).toBeVisible();
  expect(state.projectRequests).toHaveLength(0);
});

test("旧图片创作快捷链接打开失败后可重试，刷新保留同一个创作节点", async ({ page }) => {
  const state = await prepareHomeShortcut(page);
  state.loseModule();
  await page.goto(`/${PROJECT}?openTool=image`);
  const alert = page.getByRole("alert").filter({ hasText: "模拟功能准备回执中断" });
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: "重试打开功能", exact: true }).click();
  const composer = page.getByRole("region", { name: "图片创作框", exact: true });
  await expect(composer).toBeVisible();
  await expect(page).toHaveURL(`/${PROJECT}`);
  expect(state.projectRequests).toHaveLength(0);
  expect(state.creationRequests).toHaveLength(2);
  expect(state.creationRequests[0]).toEqual(state.creationRequests[1]);
  await page.reload();
  await expect(page.getByRole("group", { name: "图片创作", exact: true })).toHaveCount(1);
  expect(state.creationRequests).toHaveLength(2);
});

test("独立试衣间的空状态创建仍留在独立试衣间", async ({ page }) => {
  const state = await prepareHomeShortcut(page);
  await page.route("**/api/projects?**", (route) =>
    route.fulfill({
      json: {
        items: [],
        page: 1,
        pageSize: 50,
        hasMore: false,
        total: 0,
        stats: { activeProjects: 0, totalAssets: 0, coverRate: 0 },
      },
    }),
  );
  await page.goto("/fitting-room");
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  await expect(page).toHaveURL(/\/fitting-room\?projectId=shortcut-project-1$/);
  await expect(
    page.getByRole("button", { name: "试衣间项目", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-canvas-project-panel]")).toHaveCount(0);
  expect(state.projectRequests).toHaveLength(1);
  expect(state.errors).toEqual([]);
});
