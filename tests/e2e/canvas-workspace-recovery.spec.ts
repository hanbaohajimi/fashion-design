import { openCanvasFunction } from "./canvas-function-navigation";
import { canvasAction, canvasZoom } from "./canvas-workspace-controls";
import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { seedVisualApp, PROJECT, NOW } from "../visual/fixtures";
import type {
  CanvasCommand,
  CanvasDocumentView,
  CanvasSave,
} from "../../packages/shared/src/canvas-workspace";
import type {
  WorkflowGraph,
  WorkflowNode,
} from "../../apps/web/src/modules/board/workflow/workflow-api";
import { generateMaterialAppearance } from "../../apps/web/src/modules/board/shapes/material-appearance";
import { openZhiya } from "./zhiya-fixture";

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("验证所需的对象、保存回执或可见元素尚未出现");
  return value;
}

const material = (
  id: string,
  type: string,
  payload: Record<string, unknown>,
  title = id,
): WorkflowNode => ({
  id,
  kind: "asset",
  type,
  title,
  payload,
  x: 0,
  y: 0,
  status: "ready",
  createdAt: NOW,
  updatedAt: NOW,
});
const candidate = material(
  "candidate",
  "candidate",
  { assetId: "visual-look", imageUrl: "/visual-garment.svg" },
  "藏蓝通勤外套",
);

async function canvasFixture(
  page: Page,
  options: {
    nodes?: WorkflowNode[];
    failInitialize?: "project" | "document";
    canEdit?: boolean;
    legacyRecords?: Record<string, unknown>[];
    forkOnUpdate?: boolean;
  } = {},
) {
  await seedVisualApp(page);
  // The visual fixture freezes Date.now; tldraw's frame scheduler needs time
  // to advance for autosave, viewport and undo subscriptions in interaction tests.
  await page.clock.setSystemTime(new Date(NOW));
  await page.setViewportSize({ width: 1440, height: 900 });
  const nodes = options.nodes ?? [candidate];
  let graph: WorkflowGraph = {
    projectId: PROJECT,
    revision: 1,
    layoutRevision: 0,

    nodes,
    edges: [],
  };
  let document: CanvasDocumentView = {
    projectId: PROJECT,

    revision: 0,
    formatVersion: 1,
    initializedFrom: options.legacyRecords ? "legacy" : "workflow",
    canEdit: options.canEdit ?? true,
    snapshot: options.legacyRecords
      ? { legacyRecords: options.legacyRecords }
      : {},
    bindings: nodes.map((node) => ({
      shapeId: `shape:canvas-${node.id}`,
      nodeId: node.id,
      removed: false,
    })),
  };
  const commands: CanvasCommand[] = [];
  const saves: CanvasSave[] = [];
  const commandReplies = new Map<
    string,
    { nodeId: string; graph: WorkflowGraph; canvas: CanvasDocumentView }
  >();
  const saveReplies = new Map<string, CanvasDocumentView>();
  let initializationBlocked = Boolean(options.failInitialize);
  let initializationRequests = 0;
  let failMaterial = false;
  let failLayout = false;
  let materialDelay: Promise<void> | null = null;
  let afterLayoutCommit: (() => void) | undefined;
  const inconsistentLayouts: string[] = [];
  let graphWrites = 0;
  await page.route(`**/api/projects/${PROJECT}/workflow**`, (route) => {
    if (route.request().method() === "PATCH") graphWrites++;
    if (route.request().url().endsWith("/tools"))
      return route.fulfill({ json: { agentVersion: 2, tools: [] } });
    return route.fulfill({ json: graph });
  });
  await page.route(`**/api/projects/${PROJECT}/canvas**`, async (route) => {
    if (route.request().url().endsWith("/canvas/creations")) return route.fallback();
    const isInitialize = route.request().url().endsWith("/initialize");
    if (isInitialize) {
      initializationRequests++;
      if (initializationBlocked && options.failInitialize === "project")
        return route.fulfill({
          status: 503,
          json: { message: "暂时无法连接白板服务，请重试" },
        });
    }
    if (initializationBlocked && options.failInitialize === "document" &&
        (isInitialize || route.request().method() === "GET" && route.request().url().endsWith("/canvas"))) {
      return route.fulfill({ json: { ...document, snapshot: { document: { store: {}, schema: { schemaVersion: 999 } } } } });
    }
    if (route.request().url().endsWith("/commands")) {
      const command = route.request().postDataJSON() as CanvasCommand;
      commands.push(command);
      const replay = commandReplies.get(command.mutationId);
      if (replay) return route.fulfill({ json: replay });
      if (
        command.type !== "create_material" &&
        command.type !== "update_material"
      )
        throw new Error("Unexpected business command");
      const nodeId =
        command.type === "create_material"
          ? `material-${commandReplies.size + 1}`
          : options.forkOnUpdate ? `${command.nodeId}-revision-${commandReplies.size + 1}` : command.nodeId;
      const node =
        command.type === "create_material"
          ? material(
              nodeId,
              command.materialType,
              command.payload,
              command.title,
            )
          : {
              ...present(graph.nodes.find((node) => node.id === command.nodeId)),
              id: nodeId,
              payload: command.payload,
              ...(command.title ? { title: command.title } : {}),
            };
      graph = {
        ...graph,
        revision: graph.revision + 1,
        nodes: [...graph.nodes.filter((node) => node.id !== nodeId), node],
      };
      document = {
        ...document,
        revision: document.revision + 1,
        bindings: [
          ...document.bindings.filter(
            (binding) => binding.shapeId !== command.shapeId,
          ),
          {
            shapeId: command.shapeId ?? `shape:canvas-${nodeId}`,
            nodeId,
            removed: false,
          },
        ],
      };
      const response = structuredClone({ nodeId, graph, canvas: document });
      commandReplies.set(command.mutationId, response);
      if (failMaterial) {
        failMaterial = false;
        return route.fulfill({
          status: 503,
          json: { message: "素材回执丢失，请重试保存" },
        });
      }
      if (materialDelay) {
        const delay = materialDelay;
        materialDelay = null;
        await delay;
      }
      return route.fulfill({ json: response });
    }
    if (route.request().method() === "PATCH") {
      const save = route.request().postDataJSON() as CanvasSave;
      saves.push(save);
      const replay = saveReplies.get(save.mutationId);
      if (replay) return route.fulfill({ json: replay });
      if (save.baseRevision !== document.revision)
        return route.fulfill({
          status: 409,
          json: { message: "布局版本冲突" },
        });
      const records =
        (
          save.snapshot.document as
            | {
                store?: Record<
                  string,
                  { type?: string; props?: { label?: string } }
                >;
              }
            | undefined
        )?.store ?? {};
      for (const binding of save.bindings) {
        const shape = records[binding.shapeId];
        const node = graph.nodes.find((node) => node.id === binding.nodeId);
        if (
          shape?.type === "fashion-swatch" &&
          shape.props?.label !== node?.title
        )
          inconsistentLayouts.push(save.mutationId);
      }
      document = {
        ...document,
        revision: document.revision + 1,
        snapshot: save.snapshot,
        bindings: save.bindings.map((binding) => ({
          ...binding,
          removed: false,
        })),
      };
      saveReplies.set(save.mutationId, structuredClone(document));
      afterLayoutCommit?.();
      afterLayoutCommit = undefined;
      if (failLayout) {
        failLayout = false;
        return route.fulfill({
          status: 503,
          json: { message: "布局回执丢失，请重试保存" },
        });
      }
    }
    return route.fulfill({ json: document });
  });
  return {
    commands,
    saves,
    initializationRequests: () => initializationRequests,
    graph: () => graph,
    document: () => document,
    afterNextLayoutCommit: (work: () => void) => { afterLayoutCommit = work; },
    updateRemoteShape: (shapeId: string, fields: Record<string, unknown>) => {
      const snapshot = structuredClone(document.snapshot);
      const layout = snapshot.document as { store: Record<string, Record<string, unknown>> };
      Object.assign(present(layout.store[shapeId]), fields);
      document = { ...document, snapshot, revision: document.revision + 1 };
    },
    graphWrites: () => graphWrites,
    inconsistentLayouts,
    allowInitialization: () => {
      initializationBlocked = false;
    },
    loseMaterialReceipt: () => {
      failMaterial = true;
    },
    loseLayoutReceipt: () => {
      failLayout = true;
    },
    delayMaterialReceipt: () => {
      let release = () => {};
      materialDelay = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => release();
    },
    records: () =>
      Object.values(
        (
          document.snapshot.document as
            | {
                store?: Record<
                  string,
                  {
                    id: string;
                    type: string;
                    x: number;
                    y: number;
                    isLocked?: boolean;
                    meta?: Record<string, unknown>;
                    props: Record<string, unknown>;
                  }
                >;
              }
            | undefined
        )?.store ?? {},
      ),
  };
}

async function renamePalette(page: Page, name: string) {
  await page.getByRole("button", { name: /^重命名颜色 / }).first().click();
  await page.getByRole("textbox", { name: "颜色名称", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "颜色名称", exact: true }).press("Enter");
}

async function selectCanvasObject(page: Page, shapeId: string) {
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await objects.locator(`[data-canvas-object-id="${shapeId}"]`).getByRole("button", { name: /^选择/ }).click();
  await objects.getByRole("button", { name: "关闭画布对象", exact: true }).click();
}

test("白板工具栏与功能目录承接现行素材入口", async ({ page }) => {
  const fixture = await canvasFixture(page);
  const legacyWrites: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && /\/boards\//.test(request.url())) legacyWrites.push(request.url());
  });
  await page.goto(`/${PROJECT}`);
  const rail = page.getByRole("complementary", { name: "工具条", exact: true });
  await expect(rail).toHaveCount(1);
  for (const name of ["添加节点", "选择工具", "新建草图", "添加色卡", "打开面料库", "全部功能模块"]) {
    await expect(rail.getByRole("button", { name, exact: true })).toBeEnabled();
  }
  await expect(page.getByRole("button", { name: "添加灵感便签", exact: true })).toHaveCount(0);
  for (const name of ["更多白板操作", "撤销白板操作", "自由手绘"]) {
    await expect(rail.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  const addNode = rail.getByRole("button", { name: "添加节点", exact: true });
  await expect(addNode).toHaveAttribute("data-guide", "workspace-materials");
  const select = rail.getByRole("button", { name: "选择工具", exact: true });
  await page.mouse.move(0, 0);
  await expect(addNode).toHaveCSS("background-color", "rgb(157, 210, 255)");
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(select).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await select.click();
  await page.keyboard.press("f");
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+Alt+g");
  await expect(page.locator('.tl-shape[data-shape-type="frame"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await addNode.hover();
  await expect(addNode).toHaveCSS("background-color", "rgb(141, 201, 250)");
  await addNode.click();
  const add = page.getByRole("group", { name: "添加节点选项", exact: true });
  for (const name of ["文本", "图片", "视频", "上传", "从已有资源选择"]) await expect(add.getByRole("button", { name, exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  const functions = rail.getByRole("button", { name: "全部功能模块", exact: true });
  await functions.click();
  const catalog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
  for (const name of ["图片", "工作台", "项目资料", "画布管理"]) await expect(catalog.getByRole("heading", { name, exact: true })).toBeAttached();
  for (const name of ["图片创作", "系列工作台", "画布对象", "生成文件", "导出画布 PNG", "自由手绘"]) await expect(catalog.getByRole("button", { name, exact: true })).toBeAttached();
  for (const name of ["添加设计素材", "画框", "放入画框", "画布总览"]) await expect(catalog.getByRole("button", { name, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(functions).toBeFocused();
  await openCanvasFunction(page, "画布操作说明");
  const help = page.getByRole("dialog", { name: "工作室使用帮助", exact: true });
  await expect(help).toContainText("Ctrl+Z");
  await expect(help).toContainText("Ctrl+Shift+Z");
  await help.getByRole("button", { name: "关闭画布操作说明", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await functions.click();
  await expect(catalog).toBeInViewport({ ratio: 1 });
  const selectBounds = present(await rail.getByRole("button", { name: "选择工具", exact: true }).boundingBox());
  expect(selectBounds.width).toBeGreaterThanOrEqual(44);
  expect(selectBounds.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  expect(fixture.commands).toHaveLength(0);
  expect(fixture.graphWrites()).toBe(0);
  expect(legacyWrites).toHaveLength(0);
});

test("底栏打开通用草图并以自定义名称保存绘制内容", async ({ page }) => {
  const fixture = await canvasFixture(page);
  await page.route("**/api/files/sign-upload", route => route.fulfill({ json: {
    deduplicated: true,
    file: { id: "pattern-sketch", status: "READY", thumbnail1024Url: "/visual-garment.svg" },
  } }));
  await page.goto(`/${PROJECT}`);
  await page.getByRole("button", { name: "新建草图", exact: true }).click();

  const sketch = page.getByRole("dialog", { name: "绘制草图", exact: true });
  await expect(sketch.getByRole("heading", { name: "草图", exact: true })).toBeVisible();
  const title = sketch.getByRole("textbox", { name: "素材名称", exact: true });
  await expect(title).toHaveValue("草图");
  const save = sketch.getByRole("button", { name: "保存到工作流", exact: true });
  await expect(save).toBeDisabled();

  await title.fill("织纹探索");
  const paper = present(await sketch.getByLabel("草图画布", { exact: true }).boundingBox());
  await page.mouse.move(paper.x + 40, paper.y + 48);
  await page.mouse.down();
  await page.mouse.move(paper.x + 104, paper.y + 112, { steps: 6 });
  await page.mouse.up();
  await save.click();
  await expect(sketch).toBeHidden();
  expect(fixture.commands).toEqual([expect.objectContaining({
    type: "create_material",
    materialType: "sketch",
    title: "织纹探索",
    payload: expect.objectContaining({
      fileAssetId: "pattern-sketch",
      sketchDocument: expect.objectContaining({ strokes: expect.arrayContaining([expect.objectContaining({ width: expect.any(Number) })]) }),
    }),
  })]);
});

test("打开工作区只初始化一次并使用该响应展示画布", async ({ page }) => {
  const fixture = await canvasFixture(page);
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("group", { name: "藏蓝通勤外套", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "添加色卡", exact: true })).toBeEnabled();
  expect(fixture.initializationRequests()).toBe(1);
});

test("打开期间权限变化时，画布应用更新的只读版本", async ({ page }) => {
  const fixture = await canvasFixture(page);
  let refreshed = false;
  await page.route(`**/api/projects/${PROJECT}/canvas`, route => {
    if (route.request().method() !== "GET") return route.fallback();
    refreshed = true;
    const initialized = fixture.document();
    return route.fulfill({ json: { ...initialized, revision: initialized.revision + 1, canEdit: false } });
  });
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("group", { name: "藏蓝通勤外套", exact: true })).toBeVisible();
  await expect(page.getByRole("status", { name: "画布保存状态" })).toHaveText("只读");
  await expect(page.getByRole("button", { name: "添加色卡", exact: true })).toBeDisabled();
  expect(refreshed).toBe(true);
  expect(fixture.initializationRequests()).toBe(1);
});

for (const failedLayer of ["project", "document"] as const) {
  test(`${failedLayer === "project" ? "项目" : "白板文档"}初始化失败后可在原界面重试`, async ({
    page,
  }) => {
    const fixture = await canvasFixture(page, { failInitialize: failedLayer });
    await page.goto(`/${PROJECT}`);
    await expect(
      page.getByRole("heading", { name: "暂时无法打开白板" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "重试载入白板", exact: true }),
    ).toBeVisible();
    if (failedLayer === "document")
      await expect(
        page.getByRole("button", { name: "添加色卡", exact: true }),
      ).toBeDisabled();
    fixture.allowInitialization();
    await page
      .getByRole("button", { name: "重试载入白板", exact: true })
      .click();
    await expect(
      page.getByRole("group", { name: "藏蓝通勤外套", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "添加色卡", exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole("heading", { name: "暂时无法打开白板" }),
    ).toHaveCount(0);
    expect(fixture.commands).toHaveLength(0);
    expect(fixture.graphWrites()).toBe(0);
    expect(fixture.initializationRequests()).toBe(failedLayer === "project" ? 2 : 1);
  });
}

test("新增色卡回执丢失后后台沿用原编号，后续颜色可保存", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.goto(`/${PROJECT}`);
  fixture.loseMaterialReceipt();
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.commands.length).toBeGreaterThan(0);
  const mutation = present(fixture.commands[0]).mutationId;
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  await expect.poll(() => fixture.commands.length).toBe(2);
  expect(present(fixture.commands[1]).mutationId).toBe(mutation);
  expect(fixture.graph().nodes).toHaveLength(1);
  await renamePalette(page, "秋日燕麦");
  await expect.poll(() => fixture.graph().nodes[0]?.title).toBe("秋日燕麦");
  await expect.poll(() => fixture.records().find(record => record.type === "fashion-swatch")?.props.label).toBe("秋日燕麦");
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name: "重命名颜色 秋日燕麦", exact: true })).toBeVisible();
  expect(fixture.graph().nodes).toHaveLength(1);
  expect(fixture.graph().edges).toHaveLength(0);
});

async function openSavedImage(page: Page, fixture: Awaited<ReturnType<typeof canvasFixture>>) {
  await page.goto(`/${PROJECT}`);
  const image = page.locator('.tl-shape[data-shape-id="shape:canvas-candidate"]');
  await expect(image).toBeVisible();
  const bounds = present(await image.boundingBox());
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect.poll(() => fixture.records().some(row => row.id === "shape:canvas-candidate")).toBe(true);
  return image;
}

test("项目保存不可用时本机草稿保护改动，恢复连接后继续保存", async ({ page }) => {
  const fixture = await canvasFixture(page);
  await openSavedImage(page, fixture);
  let serverAvailable = false;
  await page.route(`**/api/projects/${PROJECT}/canvas`, route =>
    route.request().method() === "PATCH" && !serverAvailable
      ? route.fulfill({ status: 503, json: {} }) : route.fallback());
  const failedSave = page.waitForResponse(response => response.url().endsWith("/canvas") && response.status() === 503);
  await canvasAction(page, "复制所选对象");
  await failedSave;
  await expect.poll(() => page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  )).toBe(true);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  expect(fixture.records().filter(record => record.type === "fashion-image")).toHaveLength(1);
  serverAvailable = true;
  await page.reload();
  await expect.poll(() => fixture.records().filter(record => record.type === "fashion-image").length).toBe(2);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
});

test("项目与本机都无法保存时只显示一条风险提示，并可下载副本", async ({ page }) => {
  const fixture = await canvasFixture(page);
  await page.setViewportSize({ width: 1024, height: 720 });
  await openSavedImage(page, fixture);
  let serverAvailable = false;
  await page.route(`**/api/projects/${PROJECT}/canvas`, route =>
    route.request().method() === "PATCH" && !serverAvailable
      ? route.fulfill({ status: 503, json: {} }) : route.fallback());
  await page.evaluate(() => {
    const storage = window.indexedDB;
    let storageAvailable = false;
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      get: () => storageAvailable ? storage : undefined,
    });
    window.addEventListener("online", () => { storageAvailable = true; }, { once: true });
  });
  await canvasAction(page, "复制所选对象");
  const notice = page.getByRole("status", { name: "画布保存状态", exact: true });
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("关闭页面可能会丢失最新改动");
  await expect(page.getByLabel("本机草稿恢复")).toHaveCount(0);
  await expect(page.getByText("暂时无法保存画布。", { exact: true })).toHaveCount(0);
  const beforeUnloadAllowed = await page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  );
  expect(beforeUnloadAllowed).toBe(false);
  const download = page.waitForEvent("download");
  const backup = notice.getByRole("button", { name: "下载副本", exact: true });
  await expect(backup).toBeInViewport({ ratio: 1 });
  await mkdir("output/playwright/canvas-notices", { recursive: true });
  await page.screenshot({ path: "output/playwright/canvas-notices/unsaved-draft.png", animations: "disabled" });
  await backup.click();
  const content = JSON.parse(await readFile(present(await (await download).path()), "utf8")) as {
    document: { store: Record<string, { type: string }> };
  };
  expect(Object.values(content.document.store).filter(record => record.type === "fashion-image")).toHaveLength(2);
  serverAvailable = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => fixture.records().filter(record => record.type === "fashion-image").length).toBe(2);
  await expect(notice).toHaveCount(0);
});

test("添加色卡保留另一窗口已经保存的图片坐标", async ({ page }) => {
  const fixture = await canvasFixture(page);
  const image = await openSavedImage(page, fixture);
  fixture.updateRemoteShape("shape:canvas-candidate", { x: 450 });
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.records().some(row => row.type === "fashion-swatch")).toBe(true);
  expect(fixture.records().find(row => row.type === "fashion-image")?.x).toBe(450);
  await expect.poll(() => image.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e)).toBe(450);
  await expect(page.getByRole("button", { name: "导出草稿并载入最新" })).toHaveCount(0);
});

test("两个窗口移动同一素材时保留本机草稿和服务端位置", async ({ page }) => {
  const fixture = await canvasFixture(page);
  const image = await openSavedImage(page, fixture);
  const xOnCanvas = () => image.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e);
  const initialX = await xOnCanvas();
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  await page.route(`**/api/projects/${PROJECT}/canvas`, async route => {
    if (route.request().method() === "PATCH") {
      const save = route.request().postDataJSON() as CanvasSave;
      const layout = save.snapshot.document as { store: Record<string, { x: number }> };
      if (layout.store["shape:canvas-candidate"]?.x !== initialX) { entered(); await release; }
    }
    return route.fallback();
  });
  const recover = page.getByRole("button", { name: "导出草稿并载入最新" });
  let localX = initialX;
  try {
    const bounds = present(await image.boundingBox());
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 70, y + 12, { steps: 5 });
    await page.mouse.up();
    await waiting;
    localX = await xOnCanvas();
    expect(localX).not.toBe(initialX);
    fixture.updateRemoteShape("shape:canvas-candidate", { x: 450 });
    await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh")));
    await expect(recover).toBeVisible();
    expect(await xOnCanvas()).toBe(localX);
    expect(fixture.records().find(row => row.type === "fashion-image")?.x).toBe(450);
  } finally { resume(); }
  const previousZoom = await canvasZoom(page);
  await canvasAction(page, "放大画布");
  await expect.poll(() => canvasZoom(page)).toBeGreaterThan(previousZoom);
  const reviewZoom = await canvasZoom(page);
  const download = page.waitForEvent("download");
  await recover.click();
  const exported = await download;
  expect(exported.suggestedFilename()).toContain("白板草稿");
  const draft = JSON.parse(await readFile(present(await exported.path()), "utf8")) as { document: { store: Record<string, { x: number }> } };
  expect(draft.document.store["shape:canvas-candidate"]?.x).toBe(localX);
  await expect.poll(xOnCanvas).toBe(450);
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(reviewZoom);
});

test("布局回执已经包含其他窗口随后的保存时采用最新位置", async ({ page }) => {
  const fixture = await canvasFixture(page);
  const image = await openSavedImage(page, fixture);
  fixture.afterNextLayoutCommit(() => fixture.updateRemoteShape("shape:canvas-candidate", { x: 510 }));
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.records().some(row => row.type === "fashion-swatch")).toBe(true);
  await expect.poll(() => image.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e)).toBe(510);
  expect(fixture.records().find(row => row.type === "fashion-image")?.x).toBe(510);
  await expect(page.getByRole("button", { name: "导出草稿并载入最新" })).toHaveCount(0);
});

test("保存后到达的旧布局读取不会回退位置和版本", async ({ page }) => {
  const fixture = await canvasFixture(page);
  const image = await openSavedImage(page, fixture);
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const path = `**/api/projects/${PROJECT}/canvas`;
  let held = false;
  await page.route(path, async route => {
    if (route.request().method() !== "GET" || held) return route.fallback();
    held = true;
    const snapshot = structuredClone(fixture.document());
    entered();
    await release;
    await route.fulfill({ json: snapshot, headers: { "X-Audit-Read": "delayed" } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh")));
  await waiting;
  const delayedResponse = page.waitForResponse(response => response.headers()["x-audit-read"] === "delayed");
  try {
    const bounds = present(await image.boundingBox());
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 85, y + 24, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => fixture.records().find(row => row.type === "fashion-image")?.x).toBeGreaterThan(60);
  } finally { resume(); }
  await (await delayedResponse).finished();
  const savedX = present(fixture.records().find(row => row.type === "fashion-image")).x;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect.poll(() => image.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e)).toBe(savedX);
  await expect(page.getByRole("button", { name: "导出草稿并载入最新" })).toHaveCount(0);
});

test("布局超限后删除副本会用新编号保存缩小的快照", async ({ page }) => {
  const fixture = await canvasFixture(page);
  await openSavedImage(page, fixture);
  fixture.updateRemoteShape("shape:canvas-candidate", { meta: { canvasNodeId: "candidate", sample: "a".repeat(2_100_000) } });
  await page.reload();
  const image = page.locator('.tl-shape[data-shape-id="shape:canvas-candidate"]');
  await expect(image).toBeVisible();
  const bounds = present(await image.boundingBox());
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const rejected = new Set<string>();
  await page.route(`**/api/projects/${PROJECT}/canvas`, async route => {
    if (route.request().method() === "PATCH" && (route.request().postDataBuffer()?.length ?? 0) > 4_000_000) {
      rejected.add((route.request().postDataJSON() as CanvasSave).mutationId);
      return route.fulfill({ status: 400, json: { message: "白板超过 4MB" } });
    }
    return route.fallback();
  });
  await canvasAction(page, "复制所选对象");
  await expect(page.getByRole("button", { name: "下载副本", exact: true })).toBeVisible();
  expect(rejected.size).toBeGreaterThan(0);
  const count = fixture.saves.length;
  await canvasAction(page, "移除所选摆放");
  await expect.poll(() => fixture.saves.length).toBeGreaterThan(count);
  const saved = present(fixture.saves.at(-1));
  expect(rejected.has(saved.mutationId)).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(4_000_000);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
});

test("旧布局回执恢复后继续保存较新的移动，不显示虚假的已保存", async ({
  page,
}) => {
  const fixture = await canvasFixture(page);
  await page.goto(`/${PROJECT}`);
  const image = page.getByRole("group", { name: "藏蓝通勤外套", exact: true });
  await expect(image).toBeVisible();
  const box = await image.boundingBox();
  if (!box) throw new Error("图片没有布局");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => fixture.saves.length).toBeGreaterThan(0);
  fixture.loseLayoutReceipt();
  const drag = async (dx: number) => {
    const bounds = await image.boundingBox();
    if (!bounds) throw new Error("图片没有布局");
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2 + 35;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + 10, { steps: 5 });
    await page.mouse.up();
  };
  const lostReceipt = page.waitForResponse(response => response.url().endsWith("/canvas") && response.status() === 503);
  await drag(35);
  const failed = (await lostReceipt).request().postDataJSON() as CanvasSave;
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  await drag(45);
  await expect
    .poll(
      () =>
        fixture.saves.filter((save) => save.mutationId === failed.mutationId)
          .length,
    )
    .toBe(2);
  await expect
    .poll(() => new Set(fixture.saves.map((save) => save.mutationId)).size)
    .toBe(3);
  const savedX = fixture
    .records()
    .find((record) => record.type === "fashion-image")?.x;
  const latest = present(fixture.saves.at(-1));
  expect(latest.mutationId).not.toBe(failed.mutationId);
  const oldStore = (
    failed.snapshot.document as {
      store: Record<string, { type: string; x: number }>;
    }
  ).store;
  expect(savedX).toBeGreaterThan(
    present(Object.values(oldStore).find((record) => record.type === "fashion-image"))
      .x,
  );
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
  const savedShape = present(fixture.records().find(record => record.type === "fashion-image"));
  const savedView = present(await image.boundingBox());
  await page.reload();
  await expect(image).toBeVisible();
  const restoredView = present(await image.boundingBox());
  expect(restoredView.width).toBe(savedView.width);
  expect(restoredView.height).toBe(savedView.height);
  expect(fixture.records().find(record => record.type === "fashion-image")).toMatchObject({ x: savedShape.x, y: savedShape.y });
  expect(fixture.commands).toHaveLength(0);
});

test("保存过程中继续编辑，必须先提交最新色卡再确认布局已保存", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.goto(`/${PROJECT}`);
  const release = fixture.delayMaterialReceipt();
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.commands.length).toBe(1);
  await renamePalette(page, "第二版燕麦");
  release();
  await expect.poll(() => fixture.graph().nodes[0]?.title).toBe("第二版燕麦");
  await expect.poll(() => fixture.records().find(record => record.type === "fashion-swatch")?.props.label).toBe("第二版燕麦");
  expect(fixture.inconsistentLayouts).toEqual([]);
  expect(fixture.graph().nodes).toHaveLength(1);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
});

test("累计引用记住具体素材副本，刷新后编辑新版本先同步预览再发送", async ({ page }) => {
  const fixture = await canvasFixture(page, {
    nodes: [material("brief", "swatch", { color: "#c8ab84", colors: [{ hex: "#c8ab84", name: "第一版领口" }] }, "第一版领口"), candidate],
    forkOnUpdate: true,
  });
  const requests: { referencedNodeIds: string[] }[] = [];
  await page.route("**/api/agent-conversations/visual-chat/workflow-messages", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { message: "测试已记录提交" } });
  });
  await page.goto(`/${PROJECT}`);
  const noteShape = page.locator('.tl-shape[data-shape-id="shape:canvas-brief"]');
  await noteShape.click({ position: { x: 14, y: 12 } });
  await page.keyboard.press("Control+d");
  await expect(page.getByRole("button", { name: "重命名颜色 第一版领口", exact: true })).toHaveCount(2);
  await expect.poll(() => fixture.records().filter(record => record.type === "fashion-swatch").length).toBe(2);
  const copyId = present(fixture.records().find(record => record.type === "fashion-swatch" && record.id !== "shape:canvas-brief")).id;
  await selectCanvasObject(page, copyId);
  await openZhiya(page);
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText("第一版领口");
  await page.getByRole("button", { name: "添加素材", exact: true }).click();
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  await page.getByRole("dialog", { name: "添加引用", exact: true }).getByRole("button", { name: "使用所选引用", exact: true }).click();
  await selectCanvasObject(page, "shape:canvas-candidate");
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText("藏蓝通勤外套");
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("比较色卡要求与外套");
  await page.waitForTimeout(500);
  await page.reload();
  await expect(input).toHaveValue("比较色卡要求与外套");
  await page.locator(`.tl-shape[data-shape-id="${copyId}"]`).getByRole("button", { name: "重命名颜色 第一版领口", exact: true }).click();
  await page.getByRole("textbox", { name: "颜色名称", exact: true }).fill("第二版方领");
  await page.getByRole("textbox", { name: "颜色名称", exact: true }).press("Enter");
  await expect.poll(() => fixture.graph().nodes.some(node => node.title === "第二版方领")).toBe(true);
  // A new unrelated selection must not replace the saved placement identity.
  await selectCanvasObject(page, "shape:canvas-candidate");
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: "引用素材已更新，预览已同步。" })).toBeVisible();
  expect(requests).toEqual([]);
  const discussion = page.getByLabel("正在讨论", { exact: true });
  await expect(discussion).toContainText("第二版方领");
  await expect(discussion).toContainText("藏蓝通勤外套");
  await expect(discussion).not.toContainText("第一版领口");
  await send.click();
  await expect.poll(() => requests.length).toBe(1);
  const revised = present(fixture.graph().nodes.find(node => node.title === "第二版方领"));
  expect(requests[0]?.referencedNodeIds).toEqual([revised.id, "candidate"]);
  expect(fixture.graph().nodes.find(node => node.id === "brief")?.title).toBe("第一版领口");
});

test("平移视野会恢复，收起助手及切换窄屏保持画布中心且不修改业务记录", async ({
  page,
}) => {
  const fixture = await canvasFixture(page);
  await page.goto(`/${PROJECT}`);
  const image = page.getByRole("group", { name: "藏蓝通勤外套", exact: true });
  const workspace = page.getByLabel("无限白板", { exact: true });
  await expect(image).toBeVisible();
  const imageShape = page.locator('.tl-shape[data-shape-id="shape:canvas-candidate"]');
  const originalTransform = await imageShape.evaluate(element => (element as HTMLElement).style.transform);
  await workspace.click({ position: { x: 30, y: 120 } });
  await page.keyboard.down("Space");
  const box = await image.boundingBox();
  if (!box) throw new Error("图片没有布局");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 45, y + 30, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await expect
    .poll(async () => Math.round(present(await image.boundingBox()).x - box.x))
    .toBe(45);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some((key) =>
          key.startsWith("fashion:canvas-view:"),
        ),
      ),
    )
    .toBe(true);
  const centerOffset = async () => {
    const shape = present(await image.boundingBox()),
      bounds = present(await workspace.boundingBox());
    return {
      x: shape.x + shape.width / 2 - bounds.x - bounds.width / 2,
      y: shape.y + shape.height / 2 - bounds.y - bounds.height / 2,
      width: shape.width,
    };
  };
  const original = await centerOffset();
  await page.reload();
  await expect(image).toBeVisible();
  await expect
    .poll(async () => Math.round((await centerOffset()).x))
    .toBe(Math.round(original.x));
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect
    .poll(async () => Math.round((await centerOffset()).x))
    .toBe(Math.round(original.x));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => Math.round((await centerOffset()).x))
    .toBe(Math.round(original.x));
  await expect
    .poll(async () => Math.round((await centerOffset()).y))
    .toBe(Math.round(original.y));
  expect((await centerOffset()).width).toBeCloseTo(original.width, 0);
  await expect(
    page.getByRole("button", { name: "全部功能模块", exact: true }),
  ).toBeInViewport();
  const functions = await page
    .getByRole("button", { name: "全部功能模块", exact: true })
    .boundingBox();
  expect(present(functions).width).toBeGreaterThanOrEqual(44);
  expect(present(functions).height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(await imageShape.evaluate(element => (element as HTMLElement).style.transform)).toBe(originalTransform);
  expect(fixture.commands).toHaveLength(0);
  expect(fixture.graphWrites()).toBe(0);
});

test("绘制与撤销重做只保存笔画，选择后才提交草图节点", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  let uploads = 0;
  let releaseUpload = () => {};
  const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve; });
  await page.route("**/api/files/sign-upload", async (route) => {
    uploads++;
    await uploadGate;
    return route.fulfill({
      json: {
        deduplicated: true,
        upload: null,
        file: {
          id: "canvas-sketch",
          status: "READY",
          thumbnail1024Url: "/visual-garment.svg",
          thumbnail256Url: "/visual-garment.svg",
        },
      },
    });
  });
  await page.goto(`/${PROJECT}`);
  await canvasAction(page, "自由手绘");
  await expect(page.getByLabel("绘制设置", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "蓝色", exact: true }).click();
  await page.getByRole("button", { name: "粗", exact: true }).click();
  await page.mouse.move(480, 450);
  await page.mouse.down();
  await page.mouse.move(580, 550, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(
      () =>
        fixture.records().find((record) => record.type === "draw")?.props.color,
    )
    .toBe("blue");
  expect(
    fixture.records().find((record) => record.type === "draw")?.props.size,
  ).toBe("l");
  expect(fixture.commands).toHaveLength(0);
  await canvasAction(page, "撤销白板操作");
  await expect
    .poll(
      () => fixture.records().filter((record) => record.type === "draw").length,
    )
    .toBe(0);
  await canvasAction(page, "重做白板操作");
  await expect
    .poll(
      () => fixture.records().filter((record) => record.type === "draw").length,
    )
    .toBe(1);
  expect(fixture.commands).toHaveLength(0);
  expect(fixture.graph().nodes).toHaveLength(0);
  expect(uploads).toBe(0);
  await openZhiya(page);
  await page.getByRole("textbox", { name: "描述设计需求", exact: true }).fill("沿用草图的线条");
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await expect(send).toBeEnabled();
  try {
    await page.getByRole("button", { name: "选择工具", exact: true }).click();
    await page.mouse.click(530, 500);
    await expect(page.getByRole("status").filter({ hasText: "正在准备所选素材" })).toBeVisible();
    await expect(send).toBeDisabled();
  } finally {
    releaseUpload();
  }
  await expect.poll(() => fixture.graph().nodes[0]?.type).toBe("sketch");
  expect(uploads).toBe(1);
  expect(fixture.graph().nodes[0]?.payload.canvasStrokeVersion).toMatchObject({
    version: 1,
    color: "blue",
    size: "l",
  });
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText(
    "白板草图",
  );
  await expect(send).toBeEnabled();
});

test("手绘在素材回执到达前锁定和隐藏，元数据与新版图片投影仍保留状态", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.route("**/api/files/new-sketch-version/thumbnail/256", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#263950"/></svg>',
  }));
  let uploads = 0;
  await page.route("**/api/files/sign-upload", route => {
    uploads++;
    return route.fulfill({ json: { deduplicated: true, upload: null, file: {
      id: "locked-canvas-sketch", status: "READY", thumbnail1024Url: "/visual-garment.svg", thumbnail256Url: "/visual-garment.svg",
    } } });
  });
  await page.goto(`/${PROJECT}`);
  await canvasAction(page, "自由手绘");
  await page.mouse.move(480, 450); await page.mouse.down();
  await page.mouse.move(580, 550, { steps: 12 }); await page.mouse.up();
  await expect.poll(() => fixture.records().some(record => record.type === "draw")).toBe(true);
  const id = present(fixture.records().find(record => record.type === "draw")).id;
  const release = fixture.delayMaterialReceipt();
  await page.getByRole("button", { name: "选择工具", exact: true }).click();
  await page.mouse.click(530, 500);
  await expect.poll(() => fixture.commands.length).toBe(1);
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  const target = objects.locator(`[data-canvas-object-id="${id}"]`);
  await target.getByRole("button", { name: /^锁定/ }).click();
  await expect(target).toHaveAttribute("data-locked", "true");
  await target.getByRole("button", { name: /^隐藏/ }).click();
  await expect(target).toHaveAttribute("data-hidden", "true");
  release();
  await expect.poll(() => fixture.records().find(record => record.id === id)?.meta?.canvasFileAssetId).toBe("locked-canvas-sketch");
  expect(fixture.records().find(record => record.id === id)?.isLocked).toBe(true);
  const original = present(fixture.records().find(record => record.id === id));
  const updatedNode = present(fixture.graph().nodes[0]);
  updatedNode.title = "已经调整的廓形";
  updatedNode.payload = { ...updatedNode.payload, fileAssetId: "new-sketch-version", imageUrl: "/visual-garment.svg", imageWidth: 600, imageHeight: 800 };
  fixture.graph().revision++;
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh")));
  await expect(target).toContainText("已经调整的廓形");
  await expect(target).toHaveAttribute("data-locked", "true");
  await expect.poll(() => fixture.records().find(record => record.id === id)?.type).toBe("fashion-image");
  const projected = present(fixture.records().find(record => record.id === id));
  expect(projected).toMatchObject({ x: original.x, y: original.y, isLocked: true, meta: {
    canvasNodeId: updatedNode.id, canvasFileAssetId: "new-sketch-version", originalCanvasStroke: { type: "draw" }, canvasHidden: true,
  } });
  await page.reload();
  await openCanvasFunction(page, "画布对象");
  await expect(target).toContainText("已经调整的廓形");
  await expect(target).toHaveAttribute("data-locked", "true");
  await expect(target).toHaveAttribute("data-hidden", "true");
  await target.getByRole("button", { name: /^显示/ }).click();
  await expect(page.locator(`.tl-shape[data-shape-id="${id}"]`)).toBeVisible();
  expect(uploads).toBe(1); expect(fixture.commands).toHaveLength(1);
});

test("布局回执丢失期间新增色卡，旧回执不能倒退版本或产生自身冲突", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.goto(`/${PROJECT}`);
  fixture.loseLayoutReceipt();
  const lostReceipt = page.waitForResponse(response => response.url().endsWith("/canvas") && response.status() === 503);
  await canvasAction(page, "自由手绘");
  await page.mouse.move(420, 390); await page.mouse.down();
  await page.mouse.move(650, 620, { steps: 6 }); await page.mouse.up();
  await lostReceipt;
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  const original = present(fixture.saves[0]);
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.commands.length).toBe(1);
  await expect.poll(() => fixture.saves.filter(save => save.mutationId === original.mutationId).length).toBe(2);
  await expect.poll(() => fixture.records().some(record => record.type === "fashion-swatch")).toBe(true);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "导出草稿并载入最新", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "重命名颜色 OAT", exact: true })).toBeVisible();
  expect(fixture.graph().nodes).toHaveLength(1);
});

test("色卡素材回执丢失后刷新仍恢复同一操作，不重复创建素材", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.goto(`/${PROJECT}`);
  fixture.loseMaterialReceipt();
  const lostReceipt = page.waitForResponse(response => response.url().endsWith("/canvas/commands") && response.status() === 503);
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await lostReceipt;
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  const original = present(fixture.commands[0]);
  page.once("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(page.getByRole("button", { name: "重命名颜色 OAT", exact: true })).toBeVisible();
  // Reload may confirm the committed server binding without re-sending the receipt.
  expect(fixture.commands.every(command => command.mutationId === original.mutationId)).toBe(true);
  expect(fixture.graph().nodes).toHaveLength(1);
  await expect(page.getByLabel("画布保存状态", { exact: true })).toBeHidden();
});

test("新增色卡颜色在圆形色盘上取色，取消不写入，确认保存选中的颜色", async ({ page }) => {
  const fixture = await canvasFixture(page, {
    nodes: [material("palette", "swatch", { colors: [{ hex: "#263646", name: "衣身" }] })],
  });
  await page.goto(`/${PROJECT}`);
  const swatch = page.locator('.tl-shape[data-shape-id="shape:canvas-palette"]');
  const add = swatch.getByRole("button", { name: "添加颜色", exact: true });
  const dialog = page.getByRole("dialog", { name: "色卡颜色" });
  const wheel = dialog.getByRole("group", { name: "圆形色盘" });
  const brightness = dialog.getByRole("slider", { name: "明度" });
  const hex = dialog.getByRole("textbox", { name: "HEX 色号" });
  const confirm = dialog.getByRole("button", { name: "添加到色卡" });
  await add.click();
  await expect(wheel).toBeFocused();
  await expect(dialog.getByRole("heading", { name: "添加颜色" })).toBeVisible();
  await expect(wheel).toHaveCSS("border-radius", "50%");
  await expect(wheel).toHaveCSS("background-image", /conic-gradient/);
  await expect(hex).toHaveValue("");
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await hex.fill("#123");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(add).toBeFocused();
  expect(fixture.commands).toHaveLength(0);
  await expect(swatch.locator("[data-swatch-hex]")).toHaveCount(1);

  await add.press("Enter");
  await expect(hex).toHaveValue("");
  await expect(confirm).toBeDisabled();
  await brightness.press("Home");
  await expect(hex).toHaveValue("");
  await expect(confirm).toBeDisabled();
  await brightness.press("End");
  const bounds = present(await wheel.boundingBox());
  const centerX = bounds.x + bounds.width / 2;
  await page.mouse.move(centerX, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(centerX, bounds.y - 12, { steps: 4 });
  await page.mouse.up();
  await expect(hex).toHaveValue("#FF0000");
  await wheel.press("Shift+ArrowDown");
  await expect(hex).toHaveValue(/^#FF1[9A]1[9A]$/);
  await wheel.press("Shift+ArrowUp");
  await expect(hex).toHaveValue("#FF0000");
  await brightness.press("PageDown");
  await expect(brightness).toHaveValue("90");
  await expect(hex).toHaveValue("#E60000");
  await dialog.getByRole("textbox", { name: "颜色名称" }).fill("朱红");
  expect(fixture.commands).toHaveLength(0);
  await mkdir("output/playwright/canvas-colors", { recursive: true });
  await dialog.screenshot({ path: "output/playwright/canvas-colors/round-color-picker.png", animations: "disabled" });
  await confirm.click();
  await expect.poll(() => fixture.graph().nodes[0]?.payload.colors).toEqual([
    { hex: "#263646", name: "衣身" }, { hex: "#e60000", name: "朱红" },
  ]);
  await expect(swatch.getByRole("button", { name: "核对第 2 色 #E60000" })).toBeFocused();
});

test("多色色卡可以添加和键盘重命名，手机工具菜单可用", async ({ page }) => {
  const fixture = await canvasFixture(page, { nodes: [] });
  await page.goto(`/${PROJECT}`);
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => fixture.graph().nodes[0]?.type).toBe("swatch");
  await page.getByRole("button", { name: "添加颜色", exact: true }).click();
  await page.getByRole("textbox", { name: "HEX 色号" }).fill("#a78c70");
  await page.getByRole("button", { name: "添加到色卡", exact: true }).click();
  await expect
    .poll(() => (fixture.graph().nodes[0]?.payload.colors as unknown[])?.length)
    .toBe(2);
  const rename = page.getByRole("button", {
    name: "重命名颜色 OAT",
    exact: true,
  });
  await rename.focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("textbox", { name: "颜色名称", exact: true })
    .fill("秋日燕麦");
  await page
    .getByRole("textbox", { name: "颜色名称", exact: true })
    .press("Enter");
  await expect
    .poll(
      () =>
        (fixture.graph().nodes[0]?.payload.colors as { name: string }[])?.[0]
          ?.name,
    )
    .toBe("秋日燕麦");
  await expect(
    page.getByRole("button", { name: "重命名颜色 秋日燕麦", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await openCanvasFunction(page, "画布操作说明");
  const help = page.getByRole("dialog", { name: "工作室使用帮助" });
  await expect(help.getByText("移动与选择")).toBeInViewport();
  await help.getByRole("button", { name: "关闭画布操作说明" }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(fixture.graph().edges).toHaveLength(0);
  await canvasAction(page, "查看全图");
  await page.mouse.move(12, 350);
  await page.screenshot({
    path: "output/playwright/canvas-palette-mobile.png",
    fullPage: true,
  });
});

test("十二色色卡可逐色核对，取消或拼音上屏不会改色，确认才保存正确的一色", async ({ page }) => {
  const colors = Array.from({ length: 12 }, (_, index) => ({
    hex: `#${(0x334455 + index * 0x040302).toString(16)}`, name: `色样 ${index + 1}`,
  }));
  const fixture = await canvasFixture(page, { nodes: [material("palette", "swatch", { color: colors[0]?.hex, colors })] });
  await page.goto(`/${PROJECT}`);
  const shape = page.locator('.tl-shape[data-shape-id="shape:canvas-palette"]');
  const chips = shape.locator("[data-swatch-hex]");
  await expect(chips).toHaveCount(12);
  const paper = present(await shape.boundingBox());
  for (const chip of await chips.all()) {
    const box = present(await chip.boundingBox());
    expect(box.x).toBeGreaterThanOrEqual(paper.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(paper.x + paper.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(paper.y + paper.height + 1);
  }
  await expect(shape.getByRole("button", { name: "添加颜色" })).toHaveCount(0);
  await mkdir("output/playwright/canvas-colors", { recursive: true });
  await shape.screenshot({ path: "output/playwright/canvas-colors/twelve-colors.png", animations: "disabled" });
  const last = chips.last(), modal = page.getByRole("dialog", { name: "色卡颜色" });
  await last.press("Enter");
  const hex = modal.getByRole("textbox", { name: "HEX 色号" });
  await hex.fill("#11");
  await expect(modal.getByRole("button", { name: "应用颜色" })).toBeDisabled();
  await hex.fill("#246");
  await modal.getByRole("button", { name: "取消" }).click();
  await expect(last).toHaveText(present(colors[11]).hex.toUpperCase());
  expect(fixture.commands).toHaveLength(0);
  await last.press("Enter");
  await hex.fill("#246");
  await modal.getByRole("textbox", { name: "颜色名称" }).fill("午夜藏蓝");
  await modal.screenshot({ path: "output/playwright/canvas-colors/color-inspector.png", animations: "disabled" });
  await modal.getByRole("button", { name: "应用颜色" }).click();
  await expect(modal).toHaveCount(0);
  await expect.poll(() => fixture.graph().nodes[0]?.payload.colors).toEqual([...colors.slice(0, 11), { hex: "#224466", name: "午夜藏蓝" }]);
  expect(fixture.graph().nodes[0]?.payload.color).toBe(colors[0]?.hex);
  const rename = shape.getByRole("button", { name: "重命名颜色 午夜藏蓝" });
  await rename.press("Enter");
  const field = shape.getByRole("textbox", { name: "颜色名称" });
  await field.fill("仍在组词");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(rename).toBeFocused();
  await last.press("Enter");
  await modal.getByRole("button", { name: "删除此颜色" }).press("Enter");
  await expect.poll(() => fixture.graph().nodes[0]?.payload.colors).toEqual(colors.slice(0, 11));
  await expect(chips.last()).toBeFocused();
  await expect(shape.getByRole("button", { name: "添加颜色" })).toBeEnabled();
});

test("恢复旧宽幅十二色色卡时维持已存宽高，只读也能核对每个色号", async ({ page }) => {
  const colors = Array.from({ length: 12 }, (_, index) => ({ name: `原色 ${index + 1}`, hex: `#${(0x887766 + index).toString(16)}` }));
  const fixture = await canvasFixture(page, { nodes: [material("legacy-palette", "swatch", { colors })] });
  await page.goto(`/${PROJECT}`);
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await objects.locator('[data-canvas-object-id="shape:canvas-legacy-palette"]').getByRole("button", { name: /^锁定/ }).click();
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  const record = () => fixture.records().find(item => item.type === "fashion-swatch");
  await expect.poll(() => record()?.id).toBeTruthy();
  const existing = present(record());
  const oldProps = {
    ...existing.props,
    w: 1080,
    h: 180,
    appearance: generateMaterialAppearance("color-card", 12345),
  };
  fixture.updateRemoteShape(existing.id, { props: oldProps });
  const oldDocument = { ...fixture.document(), canEdit: false };
  await page.route(`**/api/projects/${PROJECT}/canvas/initialize`, route => route.fulfill({ json: oldDocument }));
  await page.route(`**/api/projects/${PROJECT}/canvas`, route => {
    if (route.request().method() === "GET") return route.fulfill({ json: oldDocument });
    return route.fallback();
  });
  const saved = fixture.saves.length;
  await page.reload();
  const swatch = page.locator(`.tl-shape[data-shape-id="${existing.id}"]`);
  await expect(swatch.locator("[data-swatch-hex]")).toHaveCount(12);
  const surface = swatch.locator(".tl-html-container");
  await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(surface).toHaveCSS("background-image", "none");
  await expect(surface).toHaveCSS("box-shadow", "none");
  await expect(swatch.locator("feTurbulence")).toHaveCount(0);
  const head = present(await swatch.locator("[data-swatch-hex]").first().boundingBox());
  const tail = present(await swatch.locator("[data-swatch-hex]").last().boundingBox());
  expect(tail.y).toBeCloseTo(head.y, 0);
  await expect(swatch.getByLabel("原色 12 颜色", { exact: true })).toBeDisabled();
  await swatch.locator("[data-swatch-hex]").last().press("Enter");
  const dialog = page.getByRole("dialog", { name: "色卡颜色" });
  await expect(dialog.getByRole("textbox", { name: "HEX 色号" })).toHaveValue(present(colors[11]).hex.toUpperCase());
  await expect(dialog.getByRole("textbox", { name: "HEX 色号" })).toHaveAttribute("readonly", "");
  await expect(dialog.getByRole("button", { name: "应用颜色" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "删除此颜色" })).toHaveCount(0);
  expect(record()?.props).toMatchObject({ w: 1080, h: 180 });
  expect(fixture.saves).toHaveLength(saved);
});

test("色号检查按条目核对实时更新，保留其他颜色并阻止覆盖已替换的色样", async ({ page }) => {
  const colors = [{ name: "衣身", hex: "#263646" }, { name: "袖口", hex: "#c6b3a1" }];
  const fixture = await canvasFixture(page, { nodes: [material("suit", "swatch", { colors })] });
  await page.goto(`/${PROJECT}`);
  const swatch = page.locator('.tl-shape[data-shape-id="shape:canvas-suit"]');
  const hexes = swatch.locator("[data-swatch-hex]");
  await hexes.last().click();
  const inspector = page.getByRole("dialog", { name: "色卡颜色" });
  await inspector.getByRole("textbox", { name: "HEX 色号" }).fill("#abcdef");
  const remote = async (next: typeof colors) => {
    const node = present(fixture.graph().nodes[0]);
    node.payload = { ...node.payload, colors: next, color: next[0]?.hex };
    fixture.graph().revision++;
    await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh")));
  };
  const coat = { name: "衣身", hex: "#112244" };
  await remote([coat, present(colors[1])]);
  await expect(hexes.first()).toHaveText("#112244");
  await expect(inspector.getByRole("textbox", { name: "HEX 色号" })).toHaveValue("#abcdef");
  await inspector.getByRole("button", { name: "应用颜色" }).click();
  const applied = [coat, { name: "袖口", hex: "#abcdef" }];
  await expect.poll(() => fixture.graph().nodes[0]?.payload.colors).toEqual(applied);
  await hexes.last().click();
  await inspector.getByRole("textbox", { name: "HEX 色号" }).fill("#aaccdd");
  await remote([coat, { name: "新版袖口", hex: "#003377" }]);
  await expect(inspector).toContainText("该颜色已更新或移除");
  await expect(inspector.getByRole("button", { name: "应用颜色" })).toHaveCount(0);
  await expect(hexes.last()).toHaveText("#003377");
  expect(fixture.commands).toHaveLength(1);
});

test("旧快照记录不会进入新版白板", async ({ page }) => {
  const fixture = await canvasFixture(page, {
    nodes: [],
    legacyRecords: [{
      id: "shape:obsolete-image",
      type: "fashion-image",
      x: 120,
      y: 80,
      props: { w: 260, h: 210, url: "/visual-garment.svg", title: "旧画布图片" },
    }],
  });
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("region", { name: "开始创作", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "旧画布图片", exact: true })).toHaveCount(0);
  expect(fixture.commands).toHaveLength(0);
  expect(fixture.saves).toHaveLength(0);
});

test("只读项目不恢复退役便签，多色色卡显示原内容且不提供编辑控件", async ({ page }) => {
  const fixture = await canvasFixture(page, {
    canEdit: false,
    nodes: [
      material("note", "reference_text", { text: "只读灵感" }),
      material("palette", "swatch", {
        color: "#c8ab84",
        colors: [
          { hex: "#c8ab84", name: "燕麦" },
          { hex: "#223344", name: "藏蓝" },
        ],
      }),
    ],
  });
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("textbox", { name: "备注内容", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("燕麦 颜色", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "重命名颜色 燕麦", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "添加颜色", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "添加灵感便签", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "新建草图", exact: true }),
  ).toBeDisabled();
  expect(fixture.saves).toHaveLength(0);
  expect(fixture.commands).toHaveLength(0);
});
