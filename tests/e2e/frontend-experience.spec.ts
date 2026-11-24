import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { contrastFailures, controlFontFailures } from "./review-accessibility";

const user = {
  id: "experience-user",
  email: "designer@example.com",
  name: "设计师",
};


test("P1 项目重命名防重复、失败留稿、键盘恢复和归档焦点", async ({ page }) => {
  await mockWorkspace(page);
  const now = "2026-10-25T00:00:00.000Z";
  const projects = ["秋冬风衣设计", "春夏针织设计"].map((name, index) => ({ id: `rename-${index}`, name, archived: false, assetCount: 0, createdAt: now, updatedAt: now }));
  await page.route("**/api/projects?*", (route) => route.fulfill({ json: { items: projects.filter((item) => !item.archived), total: projects.filter((item) => !item.archived).length, page: 1, hasMore: false } }));
  let requests = 0;
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/projects/rename-0", async (route) => {
    requests++;
    if (requests === 1) {
      await pending;
      return route.fulfill({ status: 503, json: { message: "暂时无法保存，请重试" } });
    }
    const project = projects.find((item) => item.id === "rename-0");
    if (!project) throw new Error("缺少待重命名的测试项目");
    Object.assign(project, route.request().postDataJSON());
    return route.fulfill({ json: project });
  });
  await page.goto("/projects");
  const card = page.locator('[data-project-id="rename-0"]');
  await card.locator("summary").click();
  await page.getByRole("group", { name: /项目操作选项$/ }).getByRole("button", { name: "重命名", exact: true }).click();
  const input = card.getByRole("textbox", { name: "项目名称", exact: true });
  await input.fill("秋冬风衣的新名称");
  try {
    await input.press("Enter");
    await input.press("Enter");
    await expect.poll(() => requests).toBe(1);
    await expect(card.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
    await input.press("Escape");
    await expect(input).toBeVisible();
  } finally { release?.(); }
  await expect(card.getByRole("alert")).toContainText("暂时无法保存");
  await expect(page.getByRole("alert").filter({ hasText: "暂时无法保存" })).toHaveCount(1);
  await expect(input).toHaveValue("秋冬风衣的新名称");
  await mkdir("output/playwright/optimization", { recursive: true });
  await page.screenshot({ path: "output/playwright/optimization/rename-error.png" });
  await input.press("Enter");
  await expect(card.locator("summary")).toBeFocused();
  expect(requests).toBe(2);
  await card.locator("summary").press("Enter");
  await page.getByRole("group", { name: /项目操作选项$/ }).getByRole("button", { name: "重命名", exact: true }).click();
  await input.press("Escape");
  await expect(card.locator("summary")).toBeFocused();
  await card.locator("summary").press("Enter");
  await page.getByRole("group", { name: /项目操作选项$/ }).getByRole("button", { name: "归档", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('[data-project-id="rename-1"] a').first()).toBeFocused();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "已归档 1 个项目" })).toHaveCount(1);
  await page.screenshot({ path: "output/playwright/optimization/archive-success.png" });
});

async function mockWorkspace(page: Page, status = "running") {
  const now = new Date().toISOString();
  const graph = {
    projectId: "experience",
    revision: 1,
    layoutRevision: 0,

    nodes: [
      {
        id: "brief",
        kind: "asset",
        type: "reference_text",
        title: "设计需求",
        payload: { text: "藏蓝色宽松风衣" },
        x: 40,
        y: 100,
        status: "ready",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "generate",
        kind: "tool",
        type: "generate_design",
        title: "方案生成",
        payload: { params: { prompt: "生成藏蓝风衣效果图" } },
        x: 400,
        y: 100,
        status,
        createdAt: now,
        updatedAt: now,
      },
    ],
    edges: [
      {
        id: "input",
        sourceNodeId: "brief",
        targetNodeId: "generate",
        sourcePort: "out",
        targetPort: "reference",
      },
    ],
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/canvas")) return route.fallback();
    if (path === "/api/me")
      return route.fulfill({
        json: { user },
      });
    if (path === "/api/projects/experience")
      return route.fulfill({
        json: {
          id: "experience",
          name: "城市漫步 春夏设计",
          archived: false,
          assetCount: 0,
          createdAt: now,
          updatedAt: now,
        },
      });
    if (path === "/api/projects/experience/studio")
      return route.fulfill({
        json: {
          capabilities: { edit: true },
          styles: [],
          brandProfiles: [],
          slots: [],
          techPacks: [],
          samples: [],
          comments: [],
          reviews: [],
          patterns: [],
          presentationSets: [],
          members: [],
          collections: [],
          assets: [],
        },
      });
    if (path.endsWith("/workflow") || path.endsWith("/workflow/sync"))
      return route.fulfill({ json: graph });
    if (path.endsWith("/tools"))
      return route.fulfill({ json: { agentVersion: 2, tools: [] } });
    if (path.endsWith("/agent-conversations"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path.endsWith("/fabrics"))
      return route.fulfill({
        json: { items: [], total: 0, page: 1, totalPages: 0 },
      });
    return route.fulfill({ status: 404, json: { message: "未模拟此接口" } });
  });
  return graph;
}

test("技术错误显示中文恢复指引，保留重试入口", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: { user },
    }),
  );
  await page.route("**/api/fabrics?*", (route) =>
    route.fulfill({
      status: 503,
      json: { message: "Cannot read properties of undefined (reading '6')" },
    }),
  );
  await page.goto("/fabrics");
  await expect(
    page.getByRole("alert").filter({ hasText: "面料暂时无法加载" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "重新加载", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/Cannot read|TypeError/)).toHaveCount(0);
});

test("工作室保留旧规划链接、返回画布的未保存保护与手机工作台", async ({ page }) => {
  await mockWorkspace(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/experience/studio?tab=tasks");
  await expect(
    page.getByRole("textbox", { name: "本次任务", exact: true }),
  ).toBeInViewport();
  await page
    .getByRole("textbox", { name: "本次任务", exact: true })
    .fill("尚未保存的风衣要求");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  const guard = page.getByRole("dialog", { name: "保留未保存的修改" });
  await guard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "本次任务", exact: true }),
  ).toHaveValue("尚未保存的风衣要求");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await guard.getByRole("button", { name: "丢弃并离开", exact: true }).click();
  await expect(page).toHaveURL(/\/experience$/);
  await page.route("**/api/collections*", (route) => route.fulfill({ json: [] }));
  await page.goto("/experience/studio?tab=planning");
  await expect(page).toHaveURL(/tab=planning/);
  await expect(page.getByRole("heading", { name: "选择系列", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "选择系列", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("上传主推款")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto("/experience/studio?tab=tech");
  await expect(page).toHaveURL(/tab=tech/);
  await expect(page.getByRole("heading", { name: "编辑技术包资料", exact: true })).toBeVisible();
});

test("面料规格默认收起，应用后显示条件摘要，空结果可重置", async ({ page }) => {
  await mockWorkspace(page);
  const mediaRequests: string[] = [];
  page.on("request", (request) => {
    if (/painting-loaders|p5\.brush|p5\.min/u.test(request.url()))
      mediaRequests.push(request.url());
  });
  await page.goto("/fabrics");
  await expect(
    page.getByText("面料档案还是空的", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "成分", exact: true }),
  ).toBeHidden();
  await page.getByText("规格筛选", { exact: true }).click();
  await page.getByRole("textbox", { name: "成分", exact: true }).fill("棉");
  await page.getByRole("button", { name: "应用筛选", exact: true }).click();
  const summary = page
    .locator("summary")
    .filter({ hasText: /规格筛选.*1 项已启用/ });
  await expect(summary).toBeVisible();
  await expect(
    page.getByRole("button", { name: "移除成分筛选" }),
  ).toContainText("棉");
  await expect(
    page.getByText("没有符合当前规格的面料", { exact: false }),
  ).toBeVisible();
  await summary.click();
  await page.getByRole("button", { name: "重置", exact: true }).click();
  await expect(
    page.getByText("面料档案还是空的", { exact: false }),
  ).toBeVisible();
  expect(mediaRequests).toEqual([]);
});

test("工作室首屏在各尺寸可直接输入且无横向溢出", async ({ page }) => {
  await mockWorkspace(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/experience/studio");
  await expect(
    page.getByRole("heading", { name: "草图变效果图", exact: true }),
  ).toBeVisible();
  await mkdir("output/playwright/frontend-experience", { recursive: true });
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
    { width: 683, height: 384 },
  ]) {
    await page.setViewportSize(viewport);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(await contrastFailures(page)).toEqual([]);
    expect(await controlFontFailures(page)).toEqual([]);
    await page.screenshot({
      path: `output/playwright/frontend-experience/studio-${viewport.width}.png`,
      fullPage: true,
    });
  }
});
