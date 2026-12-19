import { expect, test, type Locator } from "@playwright/test";
import sharp from "../../apps/worker/node_modules/sharp";
import type { WorkflowConversationContext } from "../../apps/web/src/modules/board/agent/agent-api";


test("项目库可以安全退出并返回登录页", async ({ page }) => {
  let logoutRequestCount = 0;

  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        user: {
          authId: "auth-logout",
          avatar: null,
          createdAt: "2026-07-01T00:00:00.000Z",
          deletedAt: null,
          email: "logout@example.com",
          id: "user-logout",
          name: "Logout Atelier",
        },
      },
    }),
  );
  await page.route("**/api/projects?*", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, total: 0 },
    }),
  );
  await page.route("**/api/auth/logout", async (route) => {
    logoutRequestCount += 1;
    await route.fulfill({ status: 204 });
  });

  await page.goto("/projects");
  await expect(page.getByLabel("logout@example.com", { exact: true })).toBeVisible();

  const workspaceNavigation = page.getByRole("navigation", {
    name: "工作区导航",
  });
  await expect(
    workspaceNavigation.getByRole("link", { name: "项目", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    workspaceNavigation.getByRole("link", { name: "发现", exact: true }),
  ).toHaveAttribute("href", "/trends");
  await expect(workspaceNavigation.getByRole("link")).toHaveText(["首页", "项目", "资产库", "发现"]);

  await expect(
    page.getByRole("heading", { name: "还没有项目" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "新建项目" }).click();
  await expect(
    page.getByRole("dialog", { name: "给新系列一个名字" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("dialog", { name: "给新系列一个名字" })).toBeHidden();
  const projectSearch = page.getByRole("searchbox", { name: "搜索项目" });
  await page.keyboard.press("Control+K");
  await expect(projectSearch).toBeFocused();
  await page.keyboard.press("Escape");

  await page.getByLabel("logout@example.com", { exact: true }).click();
  await page.getByRole("button", { name: "退出登录" }).click();

  await expect.poll(() => logoutRequestCount).toBe(1);
  await expect(page).toHaveURL(/\/login$/u);
});

test("登录表单在交互代码就绪前禁用，提交采用 POST", async ({ browser, baseURL }) => {
  if (!baseURL) throw new Error("登录测试需要配置 baseURL");
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await expect(page.getByLabel("邮箱地址")).toBeDisabled();
    await expect(page.getByLabel("密码", { exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeDisabled();
    await expect(page.locator("form")).toHaveAttribute("method", "post");
  } finally {
    await context.close();
  }
});

test("设密邮件发送后可更换邮箱并重发到已确认地址", async ({ page }) => {
  const recipients: string[] = [];

  await page.route("**/api/auth/login", async (route) => {
    const body = route.request().postDataJSON() as {
      readonly action: string;
      readonly email?: string;
    };
    if (body.action === "recover" && body.email) {
      recipients.push(body.email);
    }
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/login");
  const skipLink = page.getByRole("link", { name: "跳到主要内容" });
  await expect(skipLink).toHaveAttribute("href", "#main-content");
  await page.getByRole("button", { name: "首次设密或忘记密码" }).click();
  const emailInput = page.getByRole("textbox", { name: "邮箱地址" });
  await emailInput.fill("first@example.com");
  await page.getByRole("button", { name: "发送设密邮件" }).click();

  await expect(page.getByRole("status")).toContainText("first@example.com");
  await expect(emailInput).toHaveCount(0);
  await expect(page.getByRole("status")).toBeFocused();
  await page.getByRole("button", { name: "换个邮箱" }).click();
  await expect(emailInput).toBeFocused();
  await emailInput.fill("second@example.com");
  await page.getByRole("button", { name: "发送设密邮件" }).click();
  await expect(page.getByRole("status")).toContainText("second@example.com");

  await page.getByRole("button", { name: "重新发送" }).click();
  await expect
    .poll(() => recipients)
    .toEqual(["first@example.com", "second@example.com", "second@example.com"]);
});

test("面料档案支持快捷搜索并可快速清空关键词", async ({ page }) => {
  const requestedSearches: string[] = [];

  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        user: {
          authId: "auth-fabric-search",
          avatar: null,
          createdAt: "2026-07-01T00:00:00.000Z",
          deletedAt: null,
          email: "fabric-search@example.com",
          id: "user-fabric-search",
          name: "Fabric Search",
        },
      },
    }),
  );
  await page.route("**/api/fabrics?*", (route) => {
    requestedSearches.push(
      new URL(route.request().url()).searchParams.get("search") ?? "",
    );
    return route.fulfill({
      json: { items: [], limit: 48, page: 1, total: 0, totalPages: 1 },
    });
  });

  await page.goto("/fabrics");
  const search = page.getByRole("searchbox", { name: "搜索面料" });
  // The initial fetch can precede the keyboard effect; retry the real shortcut
  // within a bounded window instead of assuming the first request means ready.
  await expect.poll(() => requestedSearches.length).toBeGreaterThan(0);
  await expect(async () => {
    await page.keyboard.press("Control+K");
    await expect(search).toBeFocused({ timeout: 250 });
  }).toPass({ timeout: 5000 });
  await search.fill("  亚麻  ");
  await expect.poll(() => requestedSearches).toContain("亚麻");
  await expect(page.getByRole("heading", { name: "没有匹配的面料", exact: true })).toBeVisible();
  await expect(page.getByText("可以更换“亚麻”或调整筛选条件。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看全部面料", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("heading", { name: "还没有面料", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看全部面料", exact: true })).toHaveCount(0);
});

test("新建项目成功后立即进入新版无限白板", async ({ page }) => {
  const now = "2026-08-05T00:00:00.000Z";
  const project = {
    archived: false,
    assetCount: 0,
    coverAssetId: null,
    coverUrl: null,
    createdAt: now,
    id: "created-project",
    name: "真实流程胶囊系列",
    updatedAt: now,
  };
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        user: {
          authId: "auth-project-create",
          avatar: null,
          createdAt: now,
          deletedAt: null,
          email: "project-create@example.com",
          id: "user-project-create",
          name: "Project Creator",
        },
      },
    }),
  );
  await page.route("**/api/projects?*", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, total: 0 } }),
  );
  await page.route(/\/api\/projects$/u, (route) =>
    route.fulfill({ json: project, status: 201 }),
  );
  await page.route("**/api/projects/created-project", (route) =>
    route.fulfill({ json: project }),
  );
  await page.route("**/api/projects/created-project/workflow/sync", route =>
    route.fulfill({ json: { projectId: project.id, revision: 0, layoutRevision: 0, nodes: [], edges: [] } }),
  );
  await page.route("**/api/projects/created-project/workflow/tools", route =>
    route.fulfill({ json: { agentVersion: 2, tools: [] } }),
  );
  await page.route("**/api/projects/created-project/canvas/creations", route =>
    route.fulfill({ json: { items: [], canEdit: true } }),
  );
  await page.route("**/api/projects/created-project/canvas{,/initialize}", route =>
    route.fulfill({
      json: { projectId: project.id, revision: 0, formatVersion: 1, snapshot: {}, bindings: [], initializedFrom: "empty", canEdit: true },
    }),
  );
  await page.route("**/api/collections?projectId=created-project", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/generations?*", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(
    "**/api/projects/created-project/agent-conversations*",
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              archivedAt: null,
              createdAt: now,
              id: "created-project-conversation",
              messageCount: 0,
              projectId: project.id,
              title: "新的设计对话",
              updatedAt: now,
            },
          ],
          nextCursor: null,
        },
      }),
  );
  await page.route("**/api/agent-conversations/*/messages*", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  const contextUrl = "**/api/agent-conversations/created-project-conversation/context";
  const emptyContext: WorkflowConversationContext = {
    revision: 0,
    graphRevision: 0,
    summaryRevision: 0,
    currentObjective: null,
    objectiveOrigin: null,
    currentTask: null,
    focusNodeIds: [],
    requirements: [],
    preferences: [],
    state: { requirements: [], preferences: [] },
    scopedMemory: [],
    nodes: [],
    visualCoverage: { total: 0, ready: 0, pending: 0, failed: 0, attachedNodeIds: [], unreadNodeIds: [] },
  };
  await page.route(contextUrl, (route) => route.fulfill({ json: emptyContext }));

  await page.goto("/projects");
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  await page.getByRole("textbox", { name: "项目名称" }).fill(project.name);
  const contextLoaded = page.waitForResponse(contextUrl);
  await page.getByRole("button", { name: "创建项目", exact: true }).click();

  await expect(page).toHaveURL(/\/created-project$/u);
  await expect(page.getByRole("main").getByText(project.name, { exact: true })).toBeVisible();
  const canvas = page.getByRole("region", { name: "设计工作流画布" });
  await expect(canvas).toBeVisible();
  await expect(canvas.getByRole("heading", { name: "从一个想法开始" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "描述设计想法", exact: true })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "流程画布", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "添加节点", exact: true }).click();
  const menu = page.getByRole("group", { name: "添加节点选项", exact: true });
  for (const name of ["文本", "图片", "视频"]) {
    await expect(menu.getByRole("button", { name, exact: true })).toBeEnabled();
  }
  await page.keyboard.press("Escape");
  await canvas.getByRole("button", { name: "描述设计想法", exact: true }).click();
  expect((await contextLoaded).ok()).toBe(true);
  const prompt = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await expect(prompt).toBeEditable();
  await expect(prompt).toHaveValue("");
  await expect(page.locator("[data-discussion-references]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toHaveCount(0);
});

async function fabricSample(name: string, width: number, height: number, background: string) {
  const buffer = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
  return { name, width, height, buffer };
}

async function expectFabricImage(image: Locator, sample: { width: number; height: number }) {
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty("naturalWidth", sample.width);
  await expect(image).toHaveJSProperty("naturalHeight", sample.height);
}

test("独立面料库支持点击和拖放上传", async ({ page }) => {
  const userFabrics: Array<Record<string, unknown>> = [];
  const click = await fabricSample("click-fabric", 24, 16, "#263950");
  const drop = await fabricSample("drop-fabric", 16, 24, "#947042");
  const images = new Map<string, Buffer>();
  let uploadCount = 0;

  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        user: {
          authId: "auth-fabric",
          avatar: null,
          createdAt: "2026-07-01T00:00:00.000Z",
          deletedAt: null,
          email: "fabric@example.com",
          id: "user-fabric",
          name: "Fabric E2E",
        },
      },
    }),
  );
  await page.route("**/api/fabrics?*", (route) => {
    const scope = new URL(route.request().url()).searchParams.get("scope");
    const items = scope === "preset" ? [] : userFabrics;
    return route.fulfill({
      json: { items, limit: 48, page: 1, total: items.length, totalPages: 1 },
    });
  });
  await page.route("**/api/fabrics/*/image", (route) => {
    const body = images.get(new URL(route.request().url()).pathname);
    if (!body) throw new Error("未找到已上传的面料图片");
    return route.fulfill({ contentType: "image/png", body });
  });
  await page.route(/\/api\/fabrics$/u, async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const body = request.postDataBuffer();
    if (!body) throw new Error("面料上传请求缺少表单");
    const form = await new Response(new Uint8Array(body), {
      headers: { "content-type": request.headers()["content-type"] ?? "" },
    }).formData();
    const file = form.get("mainImage");
    if (!file || typeof file === "string") throw new Error("面料上传缺少主图");
    const sample = uploadCount === 0 ? click : drop;
    expect(file.name).toBe(`${sample.name}.png`);
    expect(file.type).toBe("image/png");
    expect(form.get("tags")).toBe(JSON.stringify([sample.name]));
    uploadCount += 1;
    const created = {
      attributes: {
        composition: { 混合纤维: 100 },
        weight: 180,
        weave: "plain",
      },
      canManage: true,
      category: "blend",
      createdAt: "2026-08-03T00:00:00.000Z",
      id: `fabric-upload-${uploadCount}`,
      mainFileId: `file-upload-${uploadCount}`,
      mainImageUrl: `/api/fabrics/fabric-upload-${uploadCount}/image`,
      name: sample.name,
      scope: "user",
      subCategory: null,
      tags: [sample.name],
      updatedAt: "2026-08-03T00:00:00.000Z",
    };
    images.set(created.mainImageUrl, sample.buffer);
    userFabrics.unshift(created);
    await route.fulfill({ json: created, status: 201 });
  });

  await page.goto("/fabrics");
  await page.getByText("上传面料", { exact: true }).first().click();
  const uploadPanel = page.getByRole("region", { name: "上传面料" });
  await expect(uploadPanel).toBeVisible();

  const fileChooserPromise = page.waitForEvent("filechooser");
  await uploadPanel.getByRole("button", { name: /添加面料/u }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    buffer: click.buffer,
    mimeType: "image/png",
    name: "click-fabric.png",
  });
  const preview = uploadPanel.getByRole("img", { name: "待上传面料预览", exact: true });
  await expectFabricImage(preview, click);
  await uploadPanel.getByRole("textbox", { name: "标签" }).fill("click-fabric");
  await uploadPanel.getByRole("button", { name: "保存到面料库" }).click();
  await expect.poll(() => uploadCount).toBe(1);
  const clickFabricCard = page.getByRole("article", {
    name: "click-fabric，面料卡片",
  });
  await expectFabricImage(clickFabricCard.getByRole("img", { name: click.name, exact: true }), click);
  await clickFabricCard.getByRole("button", { name: "查看面料规格：click-fabric" }).click();

  const manageFabricButton = clickFabricCard.getByRole("button", {
    name: "完整档案：click-fabric",
  });
  await manageFabricButton.click();
  const fabricDialog = page.getByRole("dialog", { name: "管理或删除面料" });
  await expect(fabricDialog.getByText("#click-fabric")).toBeVisible();
  await expectFabricImage(fabricDialog.getByRole("img", { name: click.name, exact: true }), click);
  const closeFabricDialog = fabricDialog.getByRole("button", { name: "关闭" });
  await expect(closeFabricDialog).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    fabricDialog.getByRole("button", { name: "删除" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(fabricDialog).toHaveCount(0);
  await expect(manageFabricButton).toBeFocused();

  await uploadPanel.evaluate((target, bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(
      new File([new Uint8Array(bytes)], "drop-fabric.png", {
        type: "image/png",
      }),
    );
    target.dispatchEvent(
      new DragEvent("dragenter", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );
    target.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );
  }, Array.from(drop.buffer));
  await expectFabricImage(preview, drop);
  await uploadPanel.getByRole("textbox", { name: "标签" }).fill("drop-fabric");
  await uploadPanel.getByRole("button", { name: "保存到面料库" }).click();
  await expect.poll(() => uploadCount).toBe(2);
  const dropFabricCard = page.getByRole("article", { name: "drop-fabric，面料卡片" });
  await expect(dropFabricCard.getByRole("button", { name: "查看面料规格：drop-fabric" })).toBeVisible();
  await expectFabricImage(dropFabricCard.getByRole("img", { name: drop.name, exact: true }), drop);
});
