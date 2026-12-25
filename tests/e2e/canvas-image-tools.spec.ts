import { chooseAdvancedImageTool, expectImageFact } from "./image-workspace-controls";
import { expect, test, type Page } from "@playwright/test";
import { prepareImageEditing } from "./image-editing-fixture";
import { prepareImageOrientation } from "./image-orientation-fixture";
import { prepareZhiya, loadZhiya, openZhiya } from "./zhiya-fixture";
import { imageToolEntries } from "../../apps/web/src/modules/board/workflow/image-tool-entry";
import { PROJECT } from "../visual/fixtures";
import { openCanvasFunction } from "./canvas-function-navigation";
import { canvasAction } from "./canvas-workspace-controls";

test.setTimeout(70_000);
const workspace = (page: Page) => page.getByRole("dialog", { name: "图片工作区", exact: true }).filter({ visible: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "常用图片工具", exact: true });
const select = async (page: Page, title = "藏蓝通勤外套") => {
  const image = page.getByRole("group", { name: title, exact: true });
  const box = await image.boundingBox(); if (!box) throw new Error("图片未就绪");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("region", { name: "图片创作框" })).toBeVisible();
  await expect(toolbar(page)).toHaveCount(0);
};
const openTool = async (page: Page, label: string) => {
  await openCanvasFunction(page, label);
  await expect(workspace(page)).toBeVisible();
};

test("图片工作区接收指针移动时不会悬停到底层白板，关闭后恢复命中", async ({ page }) => {
  const state = await prepareImageEditing(page, 1440, 900, 2);
  const other = page.locator('[data-canvas-image="plain"][data-canvas-node-id="material-1"] [data-hovered]');
  const moveOverOther = async () => {
    const box = await other.boundingBox();
    if (!box) throw new Error("参考图片未布局");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  };
  await expect(other).toBeVisible();
  await moveOverOther();
  await expect(other).toHaveAttribute("data-hovered", "true");
  await state.open();
  await expect(other).toHaveAttribute("data-hovered", "false");
  await moveOverOther();
  // tldraw processes pointer events on the next animation frame.
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ));
  expect(await other.getAttribute("data-hovered")).toBe("false");
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await expect(workspace(page)).toHaveCount(0);
  await moveOverOther();
  await expect(other).toHaveAttribute("data-hovered", "true");
  expect(state.errors).toEqual([]);
});

for (const width of [1440, 960]) test(`${width}px 单击只选图，双击图片后可用七种编辑工具`, async ({ page }) => {
  const state = await prepareImageEditing(page, width, 900);
  await select(page);
  await expect(workspace(page)).toHaveCount(0);
  await state.open();
  for (const entry of imageToolEntries) {
    const tools = workspace(page).getByRole("navigation", { name: "图片工具" });
    if (entry.action === "remove_background") {
      await tools.getByRole("button", { name: entry.label, exact: true }).click();
      await expect(workspace(page).getByRole("button", { name: "查看编辑结果" })).toBeVisible();
      expect(state.commands).toHaveLength(1);
      expect(state.commands[0]?.parameters.intent).toBe("remove_background");
      continue;
    }
    if (entry.action === "crop" || entry.action === "outpaint") {
      await chooseAdvancedImageTool(tools, "精确尺寸与裁剪");
      await workspace(page).getByRole("radio", {
        name: entry.action === "crop" ? "裁剪" : "AI 扩图",
        exact: true,
      }).click();
    } else if (entry.action === "orient" || entry.action === "adjust") {
      await chooseAdvancedImageTool(tools, entry.label);
    } else {
      await tools.getByRole("button", { name: entry.label, exact: true }).click();
    }
    if (entry.action === "inpaint" || entry.action === "erase") {
      await expect(workspace(page).getByRole(entry.action === "inpaint" ? "form" : "region", { name: `${entry.label}工具`, exact: true })).toBeVisible();
      await expect(tools).toBeVisible();
    }
    else if (entry.action === "crop") await expect(workspace(page).getByRole("button", { name: "裁剪比例", exact: true })).toBeVisible();
    else {
      await expect(workspace(page).getByRole("toolbar", { name: "图片工具参数" })).toBeVisible();
      await expect(workspace(page).getByRole("complementary", { name: "图片工具参数" })).toHaveCount(0);
    }
    if (entry.action === "erase") await tools.getByRole("button", { name: "退出擦除" }).click();
    else await workspace(page).getByRole("button", { name: "收起工具", exact: true }).click();
    await expect(workspace(page)).toHaveAttribute("data-canvas-image-tool", "view");
  }
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await expect(workspace(page)).toHaveCount(0);
  expect(state.commands).toHaveLength(1); expect(state.masks).toEqual([]); expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test("去背景快捷入口只打开参数，明确提交时仍使用原图和现有命令", async ({ page }) => {
  const state = await prepareImageEditing(page); await select(page); await openTool(page, "移除背景");
  expect(state.commands).toEqual([]);
  await workspace(page).getByRole("button", { name: "移除背景并生成新版本", exact: true }).click();
  await expect.poll(() => state.commands.length).toBe(1);
  expect(state.commands[0]).toMatchObject({ type: "run_tool", toolKey: "edit_design", inputs: [{ nodeId: "material-0", port: "source" }], parameters: { intent: "remove_background" } });
  expect(state.errors).toEqual([]);
});

test("不同快捷工具复用原编辑器并保留方向、扩图和聊天草稿", async ({ page }) => {
  const state = await prepareImageOrientation(page); await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("先看看细节，保留这条需求"); const chat = await input.elementHandle();
  await select(page); const shape = page.locator('.tl-shape[data-shape-id="shape:canvas-material-0"]'), before = await shape.boundingBox();
  await openTool(page, "旋转与翻转"); const editor = await workspace(page).elementHandle();
  await workspace(page).getByRole("button", { name: "向右旋转 90 度" }).click();
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await openTool(page, "扩展画面");
  await workspace(page).getByRole("textbox", { name: "扩图要求", exact: true }).fill("延续米白背景，保留衣服");
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await openTool(page, "旋转与翻转");
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("90");
  expect(await editor?.evaluate(element => element.isConnected)).toBe(true);
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await openTool(page, "扩展画面"); await expect(workspace(page).getByRole("textbox", { name: "扩图要求", exact: true })).toHaveValue("延续米白背景，保留衣服");
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  expect(await shape.boundingBox()).toEqual(before); await expect(input).toHaveValue("先看看细节，保留这条需求");
  expect(await chat?.evaluate(element => element.isConnected)).toBe(true); expect(state.commands).toEqual([]); expect(state.errors).toEqual([]);
});

test("只读图片可预览和读历史，不显示编辑、分享或恢复入口", async ({ page }) => {
  const state = await prepareZhiya(page, { canEdit: false, realClock: true }); await loadZhiya(page);
  await expect(page.getByRole("button", { name: "图片工具", exact: true })).toHaveCount(0);
  const image = page.getByRole("group", { name: "通勤外套 1", exact: true });
  const bounds = await image.boundingBox();
  if (!bounds) throw new Error("只读图片不可见");
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expectImageFact(workspace(page), "仅查看");
  await expect(workspace(page).getByRole("navigation", { name: "图片工具", exact: true })).toBeHidden();
  await expect(workspace(page).getByRole("button", { name: "下载图片", exact: true })).toBeEnabled();
  await expect(workspace(page).getByRole("button", { name: "分享链接", exact: true })).toHaveCount(0);
  await expect(workspace(page).getByRole("link", { name: "保存为款式", exact: true })).toHaveCount(0);
  await workspace(page).getByRole("button", { name: "设计过程", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "设计过程", exact: true }).getByRole("button", { name: /恢复此版|恢复为新版本/ })).toHaveCount(0);
  expect(state.mutations).toEqual([]); expect(state.errors).toEqual([]);
});

test("全部功能支持键盘，单图保持简洁且多选可以分组", async ({ page }) => {
  const state = await prepareImageOrientation(page, 1440, 900, 3); await select(page);
  await page.getByRole("button", { name: "全部功能模块", exact: true }).click();
  const catalog = page.getByRole("dialog", { name: "全部功能模块", exact: true });
  const search = catalog.getByRole("searchbox");
  await search.fill("裁剪图片");
  await search.press("ArrowDown");
  const first = catalog.getByRole("button", { name: "裁剪图片", exact: true });
  await expect(first).toBeFocused();
  await first.press("Escape");
  await expect(catalog).toBeHidden();
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await objects.getByRole("button", { name: "锁定 藏蓝通勤外套", exact: true }).click();
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  await expect(toolbar(page)).toHaveCount(0);
  await openCanvasFunction(page, "画布对象");
  await objects.getByRole("button", { name: "解锁 藏蓝通勤外套", exact: true }).click();
  await objects.getByRole("button", { name: "选择 藏蓝通勤外套", exact: true }).click();
  await objects.getByRole("button", { name: "选择 参考素材 1", exact: true }).click({ modifiers: ["Shift"] });
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  await expect(toolbar(page)).toHaveCount(0);
  await canvasAction(page, "分组");
  await openCanvasFunction(page, "画布对象");
  await expect(objects.getByRole("button", { name: "选择 分组", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(state.commands).toEqual([]); expect(state.errors).toEqual([]);
});

test("进入编辑后撤销权限立即回到查看，已有方向草稿不提交", async ({ page }) => {
  const state = await prepareImageOrientation(page); await select(page); await openTool(page, "旋转与翻转");
  await workspace(page).getByRole("button", { name: "向右旋转 90 度" }).click();
  const graph = state.getGraph();
  state.setCanEdit(false);
  state.replaceGraph({ ...graph, revision: graph.revision + 1 });
  const response = page.waitForResponse(response => response.url().includes(`/api/projects/${PROJECT}/workflow/sync`));
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh"))); await response;
  await expectImageFact(workspace(page), "仅查看");
  await expect(workspace(page).getByRole("button", { name: "保存为新版本", exact: true })).toHaveCount(0);
  await expect(workspace(page).getByRole("button", { name: "关闭图片工作区" })).toBeEnabled();
  const restricted = state.getGraph();
  state.setCanEdit(true);
  state.replaceGraph({ ...restricted, revision: restricted.revision + 1 });
  const restored = page.waitForResponse(response => response.url().includes(`/api/projects/${PROJECT}/workflow/sync`));
  await page.evaluate(() => window.dispatchEvent(new Event("fashion-workflow:refresh"))); await restored;
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("90");
  expect(state.commands).toEqual([]); expect(state.errors).toEqual([]);
});

test("未确认提交优先于新入口，完成后旧入口不会突然切换模式", async ({ page }) => {
  const state = await prepareImageOrientation(page); await select(page); await openTool(page, "旋转与翻转");
  await workspace(page).getByRole("button", { name: "向右旋转 90 度" }).click();
  state.failNextSubmission();
  await workspace(page).getByRole("button", { name: "保存为新版本", exact: true }).click();
  await expect(workspace(page).getByRole("button", { name: "重试原操作", exact: true })).toBeVisible();
  const first = structuredClone(state.commands[0]);
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await openTool(page, "移除背景");
  await expect(workspace(page)).toContainText("请先继续原操作");
  await expect(workspace(page).getByRole("button", { name: "移除背景并生成新版本" })).toHaveCount(0);
  expect(state.commands).toHaveLength(1);
  await workspace(page).getByRole("button", { name: "重试原操作", exact: true }).click();
  await expect(workspace(page)).toContainText("任务已提交");
  await expect(workspace(page).getByRole("button", { name: "移除背景并生成新版本" })).toHaveCount(0);
  expect(state.commands).toHaveLength(2); expect(state.commands[1]).toEqual(first); expect(state.errors).toEqual([]);
});

test("等待标注读取时关闭，新工具请求不会在下次普通打开时补执行", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/design-assets/look-0/feedback", async route => { await held; await route.fulfill({ json: { revision: 0, annotations: [], comments: [] } }); });
  await select(page); await openTool(page, "旋转与翻转");
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await expect(workspace(page)).toHaveCount(0); release();
  await state.open();
  await expect(workspace(page).getByRole("complementary", { name: "图片工具参数" })).toHaveCount(0);
  expect(state.commands).toEqual([]); expect(state.errors).toEqual([]);
});

test("标注读取失败时仍能打开裁剪，重试标注也不会退出工具", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  let unavailable = true;
  await page.route("**/api/design-assets/look-0/feedback", route => unavailable
    ? route.fulfill({ status: 503, json: { message: "标注暂时无法读取" } })
    : route.fallback());
  await select(page);
  await openTool(page, "裁剪图片");
  await expect(workspace(page).getByLabel("裁剪宽度", { exact: true })).toHaveValue("600");
  unavailable = false;
  await workspace(page).getByRole("button", { name: "重新读取标注", exact: true }).click();
  await expect(workspace(page).getByText("标注暂时无法读取")).toHaveCount(0);
  await expect(workspace(page).getByLabel("裁剪宽度", { exact: true })).toHaveValue("600");
  expect(state.commands).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("中文组合输入期间Escape不退出工具或关闭图片，正常Escape返回", async ({ page }) => {
  const state = await prepareImageOrientation(page); await select(page); await openTool(page, "扩展画面");
  const prompt = workspace(page).getByRole("textbox", { name: "扩图要求" });
  await prompt.fill("正在输入设计要求");
  await prompt.dispatchEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, isComposing: true, keyCode: 229 });
  await expect(prompt).toBeVisible(); await expect(prompt).toHaveValue("正在输入设计要求");
  await prompt.press("Escape"); await expect(workspace(page)).toBeVisible();
  await expect(workspace(page).getByRole("complementary", { name: "图片工具参数" })).toHaveCount(0);
  expect(state.commands).toEqual([]); expect(state.errors).toEqual([]);
});

test("局部修改回执未知时快捷入口回到原操作，不跳到新的编辑", async ({ page }) => {
  const state = await prepareImageEditing(page); await select(page); await openTool(page, "局部修改");
  await workspace(page).getByLabel("局部修改说明").fill("调整袖口，保留面料和衣身");
  await workspace(page).getByLabel("画面标记", { exact: true }).click();
  state.loseNextResponse();
  await workspace(page).getByRole("button", { name: "发送修改" }).click();
  await expect(workspace(page).getByRole("button", { name: "重试局部修改" })).toBeVisible();
  await workspace(page).getByRole("button", { name: "收起工具", exact: true }).click();
  await chooseAdvancedImageTool(workspace(page), "旋转与翻转");
  await expect(workspace(page).getByRole("button", { name: "重试局部修改" })).toBeVisible();
  await expect(workspace(page).getByRole("group", { name: "方向调整参数", exact: true })).toHaveCount(0);
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await openTool(page, "色彩与明暗");
  await expect(workspace(page)).toContainText("请先继续原操作");
  await expect(workspace(page).getByRole("button", { name: "重试局部修改" })).toBeVisible();
  await expect(workspace(page).getByRole("group", { name: "色彩调整参数", exact: true })).toHaveCount(0);
  expect(state.commands).toHaveLength(1); expect(state.errors).toEqual([]);
});

test("上传参考图可直接在白板改名，随后双击图片只关联一次编辑资产", async ({ page }) => {
  const state = await prepareZhiya(page, { count: 1, realClock: true });
  const node = state.graph.nodes[0];
  if (!node) throw new Error("缺少参考图");
  node.type = "reference_image";
  delete node.payload.assetId;
  node.payload.fileAssetId = "uploaded-look";
  let imported = 0;
  let attached = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/design-assets/import", async route => {
    imported++;
    expect(route.request().postDataJSON()).toEqual({ projectId: PROJECT, fileId: "uploaded-look" });
    await held;
    return route.fulfill({ json: { id: "look-0" } });
  });
  await page.route(`**/api/projects/${PROJECT}/canvas/commands`, route => {
    const command = route.request().postDataJSON();
    if (command.type === "rename_image") {
      expect(command).toMatchObject({ nodeId: node.id, fileId: "uploaded-look", expectedTitle: node.title, title: "外套版型参考" });
      node.title = command.title;
      node.payload.artworkNameEdited = true;
    } else {
      expect(command).toMatchObject({ type: "update_material", nodeId: node.id, payload: { assetId: "look-0", artworkNameEdited: true } });
      attached++;
      node.payload.assetId = "look-0";
    }
    state.graph.revision++;
    return route.fulfill({ json: { nodeId: node.id, graph: state.graph, canvas: state.getCanvasDocument() } });
  });
  await loadZhiya(page);
  const nameButton = page.getByRole("button", { name: `重命名作品 ${node.title}`, exact: true });
  await nameButton.hover();
  await expect(nameButton).not.toHaveAttribute("data-warm-tooltip-trigger");
  await expect(nameButton).not.toHaveAttribute("title");
  await nameButton.dblclick();
  const input = page.locator("[data-image-caption]").getByRole("textbox", { name: "作品名", exact: true });
  await input.fill("外套版型参考");
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "重命名作品 外套版型参考", exact: true })).toBeVisible();
  expect(imported).toBe(0);
  const image = page.getByRole("group", { name: node.title, exact: true });
  await select(page, node.title);
  const bounds = await image.boundingBox();
  if (!bounds) throw new Error("上传图片不可见");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.dblclick(x, y);
  await expect.poll(() => imported).toBe(1);
  await page.mouse.dblclick(x, y);
  release();
  await expect(workspace(page)).toBeVisible();
  await expect(workspace(page).getByRole("button", { name: "作品名：外套版型参考" })).toBeVisible();
  expect(imported).toBe(1);
  expect(attached).toBe(1);
  expect(state.errors).toEqual([]);
});

test("冷启动恢复草稿后执行明确入口，原方向草稿继续保留", async ({ page }) => {
  const state = await prepareImageOrientation(page); await select(page); await openTool(page, "旋转与翻转");
  await workspace(page).getByRole("button", { name: "向右旋转 90 度" }).click();
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await page.reload(); await select(page); await openTool(page, "色彩与明暗");
  await expect(workspace(page).getByRole("group", { name: "色彩调整参数", exact: true })).toBeVisible();
  await chooseAdvancedImageTool(workspace(page), "旋转与翻转");
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("90");
  expect(state.commands).toEqual([]);
  await workspace(page).getByRole("button", { name: "保存为新版本", exact: true }).click();
  await expect(workspace(page)).toContainText("任务已提交");
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await page.reload(); await select(page); await openTool(page, "旋转与翻转");
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("0");
  expect(state.commands).toHaveLength(1); expect(state.errors).toEqual([]);
});

test("放弃修改后重开和刷新均不会恢复方向草稿", async ({ page }) => {
  const state = await prepareImageOrientation(page);
  await state.open();
  await chooseAdvancedImageTool(workspace(page), "旋转与翻转");
  await workspace(page).getByRole("button", { name: "向右旋转 90 度" }).click();
  await workspace(page).getByRole("button", { name: "关闭图片工作区" }).click();
  await state.open();
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("90");
  await workspace(page).getByRole("button", { name: "图片信息", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await chooseAdvancedImageTool(workspace(page), "旋转与翻转");
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("0");
  await page.reload();
  await state.open();
  await chooseAdvancedImageTool(workspace(page), "旋转与翻转");
  await expect(workspace(page).getByLabel("旋转角度", { exact: true })).toHaveValue("0");
  expect(state.commands).toHaveLength(0);
});
