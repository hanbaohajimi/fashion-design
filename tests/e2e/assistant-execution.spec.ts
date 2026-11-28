import { expect, test, type Page } from "@playwright/test";
import type { WorkflowMessageView } from "../../apps/web/src/modules/board/agent/agent-api";
import { assistantExecutionFixture } from "./assistant-execution-fixture";
const task = (page: Page) => page.locator("[data-assistant-task]");
const stop = (page: Page) => task(page).getByRole("button", { name: "停止生成", exact: true });
const input = (page: Page) => page.getByRole("textbox", { name: "描述设计需求", exact: true });

test("执行期间仅显示停止操作，更新可停止任务不会重建输入框", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  await state.open();
  await input(page).fill("稍后调整袖口");
  const element = await input(page).elementHandle();
  await expect(task(page)).toHaveText("停止生成");
  const reads = state.messageReads;
  state.progress.cancelTaskIds = ["task-2"];
  state.update();
  await expect.poll(() => state.messageReads).toBeGreaterThan(reads);
  await expect(task(page)).toHaveText("停止生成");
  await expect(input(page)).toHaveValue("稍后调整袖口");
  expect(await element?.evaluate(el => el.isConnected)).toBe(true);
  expect(state.cancelRequests).toEqual([]);
});

test("停止实际生成并显示最终回执", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  await state.open();
  await stop(page).click();
  await expect.poll(() => [...state.cancelRequests].sort()).toEqual(["task-1", "task-2"]);
  await expect(page.getByText("已停止生成。", { exact: true })).toHaveCount(0);
  state.finish("canceled");
  await expect(page.getByText("已停止生成。", { exact: true })).toBeVisible();
  await expect(stop(page)).toHaveCount(0);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("部分停止失败可以重试剩余任务，界面不显示中间状态", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  await state.open();
  state.failCancel = true;
  await stop(page).click();
  await expect(task(page).getByRole("alert")).toContainText("未能确认停止结果");
  await expect(task(page)).not.toContainText(/排队|处理中|已取消 \d/);
  state.failCancel = false;
  await stop(page).click();
  await expect.poll(() => state.cancelRequests.filter(id => id === "task-2")).toHaveLength(2);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("停止请求挂起时仍可核对已停止项，并继续操作其余任务", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  let secondStops = 0;
  let secondReads = 0;
  let release = () => {};
  const stalled = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/generations/task-2", async route => {
    const method = route.request().method();
    if (method === "GET") {
      secondReads++;
      return route.fulfill({ json: { id: "task-2", status: "running" } });
    }
    if (method === "DELETE" && ++secondStops === 1) {
      await stalled;
      return route.abort().catch(() => undefined);
    }
    return route.fallback();
  });
  await state.open();
  await page.clock.install();
  try {
    await stop(page).click();
    await expect.poll(() => secondStops).toBe(1);
    await expect(stop(page)).toBeDisabled();
    await page.clock.fastForward(12_100);
    await expect(task(page).getByRole("alert")).toContainText("未能确认停止结果");
    expect(secondReads).toBe(1);
    await stop(page).click();
    await expect.poll(() => secondStops).toBe(2);
    expect(state.cancelRequests.filter(id => id === "task-1")).toHaveLength(1);
    state.finish("canceled");
    await expect(page.getByText("已停止生成。", { exact: true })).toBeVisible();
    expect(state.executionRequests).toEqual([]);
  } finally { release(); }
});

test("对话同步失败保留可执行的停止按钮和后续结果", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  await state.open();
  const failedRead = page.waitForResponse(response => response.url().includes("/visual-chat/messages") && response.status() === 503);
  state.failMessages = true;
  await failedRead;
  await expect(page.getByText("暂时无法刷新对话", { exact: false })).toHaveCount(0);
  await expect(stop(page)).toBeVisible();
  await expect(task(page)).not.toContainText("执行失败");
  state.failMessages = false;
  state.finish("completed");
  await expect(page.getByRole("region", { name: "本次图片结果", exact: true })).toHaveCount(1);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("历史确认只显示固定内容和本次结果，忽略工具当前参数", async ({ page }) => {
  const state = await assistantExecutionFixture(page, { legacy: true });
  state.finish("completed", 2, false);
  await state.open();
  const card = page.getByRole("region", { name: "方案确认", exact: true });
  await card.getByText("查看已确认内容", { exact: true }).click();
  await expect(card).toContainText("保留立领与藏蓝色");
  await expect(card).not.toContainText("后来红色夹克");
  await expect(
    card.getByRole("region", { name: "本次图片结果", exact: true }),
  ).toHaveCount(1);
  await expect(
    card.getByRole("button", { name: /重试生成|继续生成/ }),
  ).toHaveCount(0);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});
test("确认后的版本变化保留旧记录，无核实关联不借用当前成功状态", async ({
  page,
}) => {
  const state = await assistantExecutionFixture(page, { legacy: true });
  state.binding.binding = "changed";
  state.update();
  await state.open();
  const card = page.getByRole("region", { name: "方案确认", exact: true });
  await expect(card).toContainText("已有后续修改");
  await expect(
    card.getByRole("button", { name: /重试生成|继续生成/ }),
  ).toHaveCount(0);
  const message = state.messages[0];
  if (!message?.proposal) throw new Error("缺少确认");
  state.messages[0] = {
    ...message,
    proposal: {
      ...message.proposal,
      execution: {
        version: 1,
        binding: "unrecorded",
        nodeVersionId: null,
        canExecute: false,
        progress: null,
        result: null,
      },
    },
  };
  await page.reload();
  await expect(card).toContainText("找不到这条确认所对应的结果");
  await expect(
    card.getByRole("region", { name: "本次图片结果", exact: true }),
  ).toHaveCount(0);
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});
test("同一执行已有结果回执时旧确认只提供定位，不重复图片", async ({ page }) => {
  const state = await assistantExecutionFixture(page, { legacy: true });
  state.finish("completed", 2);
  await state.open();
  await expect(
    page.getByRole("region", { name: "本次图片结果", exact: true }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "查看本次结果", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "本次图片结果", exact: true })
      .getByRole("img")
      .first(),
  ).toBeInViewport();
  expect(state.executionRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});
test("损坏的旧结果摘要保留可读聊天，不虚构图片或重新执行", async ({ page }) => {
  const state = await assistantExecutionFixture(page);
  const message = state.messages[0];
  if (!message) throw new Error("缺少执行消息");
  state.messages.push({
    ...message,
    id: "damaged-old-result",
    origin: "execution_result",
    executionId: "old-execution",
    content: "这是旧执行的历史记录。",
    context: {
      executionResult: { version: 0, images: "damaged" },
    } as unknown as WorkflowMessageView["context"],
  });
  await state.open();
  await expect(page.getByText("这是旧执行的历史记录。", { exact: true })).toBeVisible();
  await expect(stop(page)).toBeVisible();
  await expect(task(page)).not.toContainText(/排队中|已完成 0/);
  await expect(
    page.getByRole("region", { name: "本次图片结果", exact: true }),
  ).toHaveCount(0);
  await input(page).fill("继续保留我的设计草稿");
  await expect(input(page)).toHaveValue("继续保留我的设计草稿");
  expect(state.executionRequests).toEqual([]);
  expect(state.cancelRequests).toEqual([]);
  expect(state.errors).toEqual([]);
});
