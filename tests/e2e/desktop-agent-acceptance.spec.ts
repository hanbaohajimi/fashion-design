import { openCanvasFunction } from "./canvas-function-navigation";
import { openSurface } from "./desktop-agent-surfaces";
import { assistantExecutionFixture } from "./assistant-execution-fixture";
import { test, expect } from "@playwright/test";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";

test.beforeEach(async ({ page }) => {
  await seedVisualApp(page);
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: workspaceFixture() }));
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("助手草稿刷新恢复且组合输入确认不会发送", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/agent-conversations/*/workflow-messages", async route => { sends++; await route.fulfill({ status: 503, json: { message: "测试请求" } }); });
  await page.goto(`/${PROJECT}`);
  const input = page.getByRole("textbox", { name: "描述设计需求" });
  await expect(input).toBeEnabled();
  await input.fill("秋冬亚麻风衣，保留领型");
  await input.evaluate(node => {
    node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  await input.press("Enter");
  expect(sends).toBe(0);
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("fashion-workspace-drafts", 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    return new Promise<boolean>(resolve => { const request = db.transaction("drafts").objectStore("drafts").getAll(); request.onsuccess = () => { resolve(request.result.some((row: { value: { prompt?: string } }) => row.value.prompt === "秋冬亚麻风衣，保留领型")); db.close(); }; });
  })).toBe(true);
  await page.reload();
  await expect(input).toHaveValue("秋冬亚麻风衣，保留领型");
  await expect(page.getByRole("complementary", { name: "本机草稿恢复" })).toHaveCount(0);
});


test("助手浮窗Escape恢复，键盘调整后可刷新恢复", async ({ page }) => {
  await page.goto(`/${PROJECT}`);
  const separator = page.getByRole("separator", { name: "调整助手浮窗左边" });
  await expect(separator).toBeVisible();
  const bounds = await separator.boundingBox();
  if (!bounds) throw new Error("分栏手柄不可见");
  await page.mouse.move(bounds.x + 3, bounds.y + 80);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 64, bounds.y + 80);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(async () => Math.abs(((await separator.boundingBox())?.x ?? 0) - bounds.x)).toBeLessThan(2);
  await separator.focus();
  await separator.press("ArrowLeft");
  await expect.poll(async () => (await separator.boundingBox())?.x ?? Infinity).toBeLessThan(bounds.x);
  const changed = await separator.boundingBox();
  await separator.press("Tab");
  await expect.poll(() => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("fashion:workspace-split:")).map(([, value]) => JSON.parse(value) as { floatingBounds?: { width: number } }).some(item => (item.floatingBounds?.width ?? 0) > 400))).toBe(true);
  await page.reload();
  await expect(separator).toBeVisible();
  await expect.poll(async () => Math.abs(((await separator.boundingBox())?.x ?? 0) - (changed?.x ?? 0))).toBeLessThan(2);
});

test("旧展示包入口回到画布，服装秀表单本机恢复且不自动提交", async ({ page }) => {
  await openSurface(page, "presentation", `/${PROJECT}/studio?tab=presentation`);
  const writes: string[] = [];
  await page.route(`**/api/projects/${PROJECT}/runway/shows**`, route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto(`/${PROJECT}/studio?tab=runway`);
  const name = page.getByRole("textbox", { name: "服装秀名称" });
  const prompt = page.getByRole("textbox", { name: "秀场需求" });
  await expect(page.getByRole("button", { name: "服装", exact: true })).toBeEnabled();
  await name.fill("本机未保存服装秀");
  await prompt.fill("晨光庭院里的亚麻外套");
  await expect.poll(async () => page.evaluate(async () => {
    const request = indexedDB.open("fashion-workspace-drafts", 1);
    const db = await new Promise<IDBDatabase>(resolve => { request.onsuccess = () => resolve(request.result); });
    return new Promise<boolean>(resolve => { const read = db.transaction("drafts").objectStore("drafts").getAll(); read.onsuccess = () => {
      resolve(read.result.some(row => row.value?.title === "本机未保存服装秀" && row.value?.draft?.prompt === "晨光庭院里的亚麻外套"));
      db.close();
    }; });
  })).toBe(true);
  page.once("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(name).toHaveValue("本机未保存服装秀");
  await expect(prompt).toHaveValue("晨光庭院里的亚麻外套");
  expect(writes).toEqual([]);
});

test("项目任务按真实能力停止，操作说明关闭后恢复焦点", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  state.progress.cancelTaskIds = ["task-1"];
  state.update();
  await state.open();
  const stop = page.locator("[data-assistant-task]").getByRole("button", { name: "停止生成", exact: true });
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect.poll(() => state.cancelRequests).toEqual(["task-1"]);
  await expect(page.getByText("已停止生成。", { exact: true })).toHaveCount(0);
  state.finish("canceled");
  await expect(page.getByText("已停止生成。", { exact: true })).toBeVisible();
  await expect(stop).toHaveCount(0);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);

  const trigger = page.getByRole("button", { name: "全部功能模块", exact: true });
  await openCanvasFunction(page, "画布操作说明");
  const dialog = page.getByRole("dialog", { name: "工作室使用帮助", exact: true });
  await expect(dialog.getByText("生成与改图", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭画布操作说明", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
