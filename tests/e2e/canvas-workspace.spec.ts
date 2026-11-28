import { canvasAction } from "./canvas-workspace-controls";
import { openZhiya } from "./zhiya-fixture";
import { expect, test } from "@playwright/test";
import { seedVisualApp, PROJECT, NOW } from "../visual/fixtures";
import type {
  CanvasCommand,
  CanvasDocumentView,
  CanvasSave,
} from "../../packages/shared/src/canvas-workspace";
import type { WorkflowGraph } from "../../apps/web/src/modules/board/workflow/workflow-api";

test("自由白板同步引用、整理容器与只读流程", async ({ page, context }) => {
  test.setTimeout(90_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedVisualApp(page);
  await page.clock.setSystemTime(new Date(NOW));
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.name !== "NetworkError") errors.push(error.message);
  });
  let graph: WorkflowGraph = {
    projectId: PROJECT,
    revision: 1,
    layoutRevision: 0,

    nodes: [
      {
        id: "candidate",
        kind: "asset",
        type: "candidate",
        title: "藏蓝通勤外套",
        status: "completed",
        x: 900,
        y: 0,
        createdAt: NOW,
        updatedAt: NOW,
        payload: { assetId: "visual-look", imageUrl: "/visual-garment.svg" },
      },
    ],
    edges: [],
  };
  let document: CanvasDocumentView = {
    projectId: PROJECT,

    revision: 0,
    formatVersion: 1,
    initializedFrom: "workflow",
    canEdit: true,
    snapshot: {},
    bindings: [
      {
        shapeId: "shape:canvas-candidate",
        nodeId: "candidate",
        removed: false,
      },
    ],
  };
  const commands: CanvasCommand[] = [];
  const saves: CanvasSave[] = [];
  const assistantRequests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    const assistantRequest = /\/api\/(?:generations(?:\/|$)|agent-conversations\/[^/]+\/(?:messages|workflow-messages|chat|message-streams)(?:\/|$))/u.test(path);
    if (request.method() === "POST" && assistantRequest) {
      assistantRequests.push(path);
    }
  });
  let graphWrites = 0;
  await page.route(`**/api/projects/${PROJECT}/workflow**`, (route) => {
    if (route.request().method() === "PATCH") graphWrites++;
    if (route.request().url().endsWith("/tools"))
      return route.fulfill({ json: { agentVersion: 2, tools: [] } });
    return route.fulfill({ json: graph });
  });
  await page.route(`**/api/projects/${PROJECT}/canvas**`, (route) => {
    if (route.request().url().endsWith("/commands")) {
      const command = route.request().postDataJSON() as CanvasCommand;
      commands.push(command);
      if (command.type !== "create_material")
        throw new Error("Unexpected command");
      const nodeId = `material-${commands.length}`;
      graph = {
        ...graph,
        revision: graph.revision + 1,
        nodes: [
          ...graph.nodes,
          {
            id: nodeId,
            kind: "asset",
            type: command.materialType,
            title: command.title,
            payload: command.payload,
            x: 0,
            y: 0,
            status: "ready",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      };
      document = {
        ...document,
        revision: document.revision + 1,
        bindings: [
          ...document.bindings,
          {
            shapeId: command.shapeId ?? `shape:canvas-${nodeId}`,
            nodeId,
            removed: false,
          },
        ],
      };
      return route.fulfill({ json: { nodeId, graph, canvas: document } });
    }
    if (route.request().method() === "PATCH") {
      const save = route.request().postDataJSON() as CanvasSave;
      saves.push(save);
      document = {
        ...document,
        revision: document.revision + 1,
        snapshot: save.snapshot,
        bindings: save.bindings.map((binding) => ({
          ...binding,
          removed: false,
        })),
      };
    }
    return route.fulfill({ json: document });
  });
  await page.goto(`/${PROJECT}`);
  await expect(page.getByRole("complementary", { name: "工具条", exact: true })).toBeVisible();
  const image = page.getByRole("group", { name: "藏蓝通勤外套", exact: true });
  await expect(image).toBeVisible();
  const bounds = await image.boundingBox();
  if (!bounds) throw new Error("Canvas image has no bounds");
  await page.mouse.click(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  const references = page.getByLabel("正在讨论", { exact: true }).locator("[data-assistant-reference-id]");
  const addReference = async () => {
    await openZhiya(page);
    const add = page.getByRole("button", { name: "添加素材", exact: true });
    await add.click();
    await page.getByRole("button", { name: "添加引用", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "添加引用", exact: true });
    await picker.getByRole("checkbox", { name: /藏蓝通勤外套/ }).first().check();
    await picker.getByRole("button", { name: "使用所选引用", exact: true }).click();
    await expect(picker).toBeHidden();
  };
  await expect(page.getByRole("toolbar", { name: "常用图片工具", exact: true })).toHaveCount(0);
  await openZhiya(page);
  await expect(references).toHaveCount(1);
  await page.mouse.click(12, 150);
  await expect(references).toHaveCount(0);
  await addReference();
  await expect(references).toHaveCount(1);
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText("藏蓝通勤外套");
  const beforeDrag = saves.length;
  const dragBounds = await image.boundingBox();
  if (!dragBounds) throw new Error("图片不可见");
  await page.mouse.move(dragBounds.x + dragBounds.width / 2 + 30, dragBounds.y + dragBounds.height / 2 + 30);
  await page.mouse.down();
  await page.mouse.move(dragBounds.x + dragBounds.width / 2 + 70, dragBounds.y + dragBounds.height / 2 + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await image.boundingBox())?.x).not.toBe(dragBounds.x);
  await expect.poll(() => saves.length).toBeGreaterThan(beforeDrag);
  await expect(references).toHaveCount(1);
  expect(commands).toHaveLength(0);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.press("Control+c");
  // Copy resolves assets and writes the clipboard asynchronously. Wait for the
  // actual native clipboard payload before issuing the separate paste gesture.
  await expect.poll(() => page.evaluate(async () => {
    for (const item of await navigator.clipboard.read()) {
      if (item.types.includes("text/html")) {
        const html = await (await item.getType("text/html")).text();
        if (html.includes("data-tldraw")) return true;
      }
    }
    return false;
  })).toBe(true);
  await page.keyboard.press("Control+v");
  await expect(image).toHaveCount(2);
  await expect.poll(() => document.bindings.filter(binding => binding.nodeId === "candidate" && !binding.removed).length).toBe(2);
  await expect(references).toHaveCount(1);
  expect(commands).toHaveLength(0);
  await references.first().getByRole("button", { name: "藏蓝通勤外套", exact: true }).hover();
  await references.first().getByRole("button", { name: "移除引用 藏蓝通勤外套", exact: true }).click();
  await expect(references).toHaveCount(0);
  const copiedBounds = await image.last().boundingBox();
  if (!copiedBounds) throw new Error("复制的图片不可见");
  await page.mouse.click(12, 150);
  await page.mouse.click(copiedBounds.x + copiedBounds.width / 2, copiedBounds.y + copiedBounds.height / 2);
  await expect(references).toHaveCount(1);
  await addReference();
  await expect(references).toHaveCount(1);
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText("藏蓝通勤外套");
  await page.getByRole("button", { name: "选择工具", exact: true }).click();
  await page.keyboard.press("Control+a");
  await canvasAction(page, "分组");
  await expect.poll(() => Object.values((document.snapshot.document as { store?: Record<string, { type?: string }> } | undefined)?.store ?? {}).some(record => record.type === "group")).toBe(true);
  await expect(page.getByLabel("正在讨论", { exact: true }).getByRole("button", { name: /移除/ })).toHaveCount(1);
  await canvasAction(page, "解除分组");
  await page.getByRole("button", { name: "添加色卡", exact: true }).click();
  await expect.poll(() => commands.length).toBe(1);
  await expect.poll(() => saves.length).toBeGreaterThan(0);
  const nodeCount = graph.nodes.length;
  await expect(page.getByRole("button", { name: "分组", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "解除分组", exact: true })).toHaveCount(0);
  expect(graph.nodes).toHaveLength(nodeCount);
  expect(graph.edges).toHaveLength(0);
  await expect(page.getByRole("button", { name: "流程画布", exact: true })).toHaveCount(0);
  document = { ...document, canEdit: false };
  await page.reload();
  await expect(image.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "添加色卡", exact: true })).toBeDisabled();
  const readOnlyBounds = await image.first().boundingBox();
  if (!readOnlyBounds) throw new Error("只读图片不可见");
  await page.mouse.click(readOnlyBounds.x + readOnlyBounds.width / 2, readOnlyBounds.y + readOnlyBounds.height / 2);
  await page.keyboard.press("Delete"); await page.keyboard.press("Control+v");
  await expect(image).toHaveCount(2);
  expect(graph.nodes).toHaveLength(nodeCount);
  expect(commands).toHaveLength(1);
  expect(graphWrites).toBe(0);
  document = { ...document, canEdit: true };
  await page.reload();
  await expect(image.first()).toBeVisible();
  const workspace = page.getByLabel("无限白板", { exact: true });
  const beforeCollapse = await workspace.boundingBox();
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect.poll(async () => (await workspace.boundingBox())?.width ?? 0).toBe(beforeCollapse?.width ?? 0);
  await canvasAction(page, "查看全图");
  const palette = page.locator('.tl-shape[data-shape-type="fashion-swatch"]');
  await expect(palette).toBeInViewport();
  const noteBounds = await palette.boundingBox();
  if (!noteBounds) throw new Error("刷新后色卡丢失");
  const beforeNoteMove = saves.length;
  await page.mouse.move(noteBounds.x + 12, noteBounds.y + 16);
  await page.mouse.down();
  await page.mouse.move(noteBounds.x + 388, noteBounds.y + 16, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => saves.length).toBeGreaterThan(beforeNoteMove);
  await expect.poll(() => JSON.stringify(document.snapshot)).toContain("fashion-swatch");
  await canvasAction(page, "查看全图");
  await page.keyboard.press("Escape");
  // Successful autosaves are silent; verify the persisted snapshot and cleared pending status.
  await expect(page.getByLabel("画布保存状态", { exact: true })).toHaveCount(0);
  await page.mouse.move(190, 110);
  await page.screenshot({
    path: "output/playwright/canvas-workspace.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("complementary", { name: "工具条", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await canvasAction(page, "查看全图");
  await page.mouse.move(5, 350);
  await page.screenshot({ path: "output/playwright/canvas-workspace-mobile.png", fullPage: true });
  expect(errors).toEqual([]);
  // The reference limit blocks submission while canvas layout stays actionable.
  const beforeLimit = commands.length;
  const extras: WorkflowGraph["nodes"] = Array.from({ length: 17 }, (_, index) => ({ id: `extra-${index}`, kind: "asset", type: "candidate", title: `参考 ${index}`, payload: { assetId: `extra-asset-${index}`, imageUrl: "/visual-garment.svg" }, status: "ready", x: 0, y: 0, createdAt: NOW, updatedAt: NOW }));
  graph = { ...graph, nodes: [...graph.nodes, ...extras] };
  document = { ...document, bindings: [...document.bindings, ...extras.map(node => ({ shapeId: `shape:${node.id}`, nodeId: node.id, removed: false }))] };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await canvasAction(page, "查看全图");
  const firstImage = image.first();
  await expect(firstImage).toBeVisible();
  await openZhiya(page);
  await page.mouse.click(12, 150);
  await expect(references).toHaveCount(1);
  await page.getByRole("textbox", { name: "描述设计需求", exact: true }).fill("比较所选参考的版型");
  const send = page.getByRole("button", { name: "发送需求", exact: true });
  await expect(send).toBeEnabled();
  // A note can legitimately overlap an image. Focus the canvas tool instead of
  // clicking through the note's textarea, where Ctrl+A selects its text.
  await page.getByRole("button", { name: "选择工具", exact: true }).click();
  await page.keyboard.press("Control+a");
  const limit = page.getByRole("status").filter({ hasText: /当前引用 \d+ 项，最多 16 项/ });
  await expect(limit).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(references).toHaveCount(1);
  const beforeArrange = saves.length;
  await canvasAction(page, "左对齐");
  await expect.poll(() => saves.length).toBeGreaterThan(beforeArrange);
  expect(commands).toHaveLength(beforeLimit);
  expect(assistantRequests).toEqual([]);
});
