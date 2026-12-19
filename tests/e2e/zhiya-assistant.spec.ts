import { expect, test } from "@playwright/test";
import { PROJECT } from "../visual/fixtures";
import { assistantTool, elementBox, loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test.setTimeout(90_000);

test("工具栏入口与同一聊天：首访、草稿光标、阅读位置与白板中心", async ({ page }) => {
  const state = await prepareZhiya(page, { history: true });
  await loadZhiya(page);
  expect(state.oldModelRequests).toBe(0);
  await expect(page.getByRole("textbox", { name: "描述设计需求" })).toBeHidden();
  expect((await page.locator('#assistant[data-panel]').boundingBox())?.width ?? 0).toBeLessThan(1);
  const artwork = page.getByRole("group", { name: "通勤外套 1", exact: true });
  // Finish the existing material-drop scale before using its box as a zoom baseline.
  await artwork.evaluate(async node => {
    const animations: Animation[] = [];
    for (let element: Element | null = node; element; element = element.parentElement) {
      animations.push(...element.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    }
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
  const relativeArtwork = async () => {
    return artwork.evaluate(element => {
      // Read both rectangles in the same frame while resize observers settle.
      const board = element.closest('[aria-label="无限白板"]')?.getBoundingClientRect();
      const art = element.getBoundingClientRect();
      if (!board) throw new Error("白板几何信息缺失");
      return {
        x: art.x + art.width / 2 - board.x - board.width / 2,
        y: art.y + art.height / 2 - board.y - board.height / 2,
        width: art.width,
        boardWidth: board.width,
      };
    });
  };
  const before = await relativeArtwork();
  await page.screenshot({ path: "output/playwright/zhiya/whiteboard-idle.png" });
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await expect(input).toBeFocused();
  const after = await relativeArtwork();
  expect(Math.abs(after.x - before.x)).toBeLessThan(3);
  expect(Math.abs(after.y - before.y)).toBeLessThan(3);
  expect(Math.abs(after.width - before.width)).toBeLessThan(1);
  const sidebar = page.getByRole("complementary", { name: "设计助手", exact: true });
  const initialAssistantWidth = (await elementBox(sidebar)).width;
  expect(Math.abs(initialAssistantWidth - 400)).toBeLessThan(3);
  await input.fill("下一轮的中文设计草稿，先不要发送");
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(4, 8));
  const original = await input.elementHandle();
  const transcript = page.getByLabel("设计对话", { exact: true });
  await transcript.hover();
  await page.mouse.wheel(0, -10000);
  await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeLessThan(500);
  const reading = await transcript.evaluate(node => node.scrollTop);
  const close = page.getByRole("button", { name: "收起设计助手", exact: true });
  await close.click();
  await expect(assistantTool(page)).toBeFocused();
  expect(await original?.evaluate(node => node.isConnected)).toBe(true);
  await assistantTool(page).press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("下一轮的中文设计草稿，先不要发送");
  expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([4, 8]);
  await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeCloseTo(reading, -1);
  await expect.poll(async () => Math.abs((await relativeArtwork()).x - before.x)).toBeLessThan(3);
  const separator = page.getByRole("separator", { name: "调整侧栏宽度" });
  await page.getByRole("button", { name: "停靠到右侧", exact: true }).click();
  await expect(separator).toBeVisible();
  // The board shrinks immediately, but tldraw reports its new viewport on a throttled resize.
  // Check docking against the original view before recording the baseline for the drag.
  const dockedBoardWidth = before.boardWidth - initialAssistantWidth - (await elementBox(separator)).width;
  await expect.poll(async () => Math.abs((await relativeArtwork()).boardWidth - dockedBoardWidth)).toBeLessThan(3);
  await expect.poll(async () => Math.abs((await relativeArtwork()).x - before.x), {
    message: "停靠助手后应保持白板中心",
  }).toBeLessThan(3);
  const docked = await elementBox(sidebar);
  const beforeResize = await relativeArtwork();
  expect(Math.abs(beforeResize.y - before.y)).toBeLessThan(3);
  expect(Math.abs(beforeResize.width - before.width)).toBeLessThan(1);
  const resizeY = docked.y + 180;
  const expectTransparentSeparator = async () => {
    await expect(separator).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(separator).toHaveCSS("border-inline-end-width", "0px");
    await expect(separator).toHaveCSS("outline-style", "none");
    expect(await separator.evaluate(node => getComputedStyle(node, "::after").content)).toBe("none");
  };
  await page.mouse.move(docked.x - 1, resizeY);
  await expectTransparentSeparator();
  await page.mouse.move(docked.x, resizeY);
  await page.mouse.down();
  await page.mouse.move(docked.x - 60, resizeY, { steps: 8 });
  await expect.poll(async () => (await elementBox(sidebar)).width).toBeGreaterThan(docked.width + 30);
  await expectTransparentSeparator();
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await relativeArtwork()).x - beforeResize.x)).toBeLessThan(3);
  const resized = await relativeArtwork();
  expect(Math.abs(resized.x - beforeResize.x)).toBeLessThan(3);
  expect(Math.abs(resized.width - beforeResize.width)).toBeLessThan(1);
  await page.screenshot({ path: "output/playwright/zhiya/docked-same-chat.png" });
  await close.click();
  await page.reload(); await expect(assistantTool(page)).toBeVisible();
  await openZhiya(page); await expect(input).toHaveValue("下一轮的中文设计草稿，先不要发送");
  const restored = await elementBox(sidebar);
  expect(restored.width).toBeGreaterThan(430);
  await separator.press("ArrowLeft");
  await expect(separator).toBeFocused();
  await expect.poll(async () => (await elementBox(sidebar)).width).toBeGreaterThan(restored.width);
  expect(await separator.evaluate(node => getComputedStyle(node, "::after").content)).toBe('""');
  expect(state.mutations).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(state.saves.every(save => !JSON.stringify(save.snapshot).includes("zhiya"))).toBe(true);
});


test("打开助手同步画布已有选择，会话链接覆盖收起偏好", async ({ page }) => {
  const state = await prepareZhiya(page, { count: 4 });
  await loadZhiya(page);
  const text = await elementBox(page.getByLabel("设计灵感 4", { exact: true }));
  await page.mouse.click(text.x + text.width * 0.025, text.y + text.height * 0.025);
  await expect(page.getByRole("toolbar", { name: "所选对象操作", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "描述设计需求" })).toBeHidden();
  await openZhiya(page);
  await expect(page.getByLabel("正在讨论", { exact: true })).toContainText("设计灵感 4");
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "false");
  await page.goto(`/${PROJECT}?conversationId=visual-chat`);
  await expect(page.getByRole("textbox", { name: "描述设计需求" })).toBeVisible();
  await expect(assistantTool(page)).toHaveAttribute("aria-expanded", "true");
  expect(state.mutations).toEqual([]);
});


test("中文组合输入与停止回复仍属于现有聊天，收起期间回复继续同步", async ({ page }) => {
  const state = await prepareZhiya(page);
  let responseStatus = "pending";
  let sends = 0, stops = 0;
  const userMessage = { id: "live-user", conversationId: "visual-chat", role: "user", status: "completed", content: "继续讨论", clientRequestId: "request-live", referencedNodeIds: [], createdAt: "2026-11-08T12:00:00Z", updatedAt: "2026-11-08T12:00:00Z" };
  const reply = () => ({ id: "live-reply", conversationId: "visual-chat", role: "assistant", status: responseStatus, origin: "conversation", replyToId: "live-user", content: responseStatus === "pending" ? "正在比较廓形" : "保留柔和廓形与自然织物肌理。", referencedNodeIds: [], createdAt: "2026-11-08T12:00:00Z", updatedAt: "2026-11-08T12:00:01Z" });
  await page.route("**/api/agent-conversations/visual-chat/messages*", route => {
    if (route.request().method() === "POST") { sends++; return route.fulfill({ json: { userMessage, assistantMessage: reply() } }); }
    return route.fulfill({ json: { items: [userMessage, reply()], nextCursor: null } });
  });
  await page.route("**/api/agent-conversations/visual-chat/message-streams/request-live/cancel", route => { stops++; responseStatus = "canceled"; return route.fulfill({ json: { status: "canceled", messageId: "live-reply", canceled: true, providerStopped: null, scope: "assistant_reply" } }); });
  await loadZhiya(page);
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("下一条草稿");
  await page.getByRole("button", { name: "停止回复", exact: true }).click();
  expect(stops).toBe(1);
  await expect(page.getByRole("button", { name: "停止回复", exact: true })).toBeHidden();
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await input.dispatchEvent("compositionend");
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter" });
  expect(sends).toBe(0);
  await expect(input).toHaveValue("下一条草稿");
  responseStatus = "pending";
  // A separate reply has its own identity; a stopped reply must never be revived.
  const reads = { pending: 0, completed: 0 };
  await page.route("**/api/agent-conversations/visual-chat/messages*", route => {
    if (responseStatus === "pending") reads.pending++;
    if (responseStatus === "completed") reads.completed++;
    return route.fulfill({ json: { items: [userMessage, { ...reply(), id: "second-reply" }], nextCursor: null } });
  });
  await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
  await expect(input).toBeHidden();
  await expect.poll(() => reads.pending).toBeGreaterThan(0);
  responseStatus = "completed";
  await expect.poll(() => reads.completed).toBeGreaterThan(0);
  await expect(input).toBeHidden();
  await openZhiya(page);
  await expect(page.getByLabel("设计对话", { exact: true })).toContainText("保留柔和廓形与自然织物肌理。");
  await expect(input).toHaveValue("下一条草稿");
  expect(sends).toBe(0);
  expect(state.mutations).toEqual(["POST /api/agent-conversations/visual-chat/message-streams/request-live/cancel"]);
});


test("连续开合后消息正文与下一条草稿保留，不展示引用记录", async ({ page }) => {
  const state = await prepareZhiya(page);
  await page.route("**/api/agent-conversations/visual-chat/messages*", route => route.fulfill({ json: {
    items: [{ id: "result-receipt", conversationId: "visual-chat", role: "assistant", status: "completed", origin: "execution_result", content: "这一轮已完成，可以回到白板继续查看。", referencedNodeIds: [], context: { focusNodeIds: ["material-2"] }, createdAt: "2026-11-08T12:00:00Z", updatedAt: "2026-11-08T12:00:00Z" }], nextCursor: null,
  } }));
  await loadZhiya(page);
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("下一轮再调整袖口");
  for (let count = 0; count < 2; count++) {
    await page.getByRole("button", { name: "收起设计助手", exact: true }).click();
    await openZhiya(page);
  }
  await expect(page.getByText("这一轮已完成，可以回到白板继续查看。", { exact: true })).toBeVisible();
  await expect(page.getByText("查看引用记录", { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue("下一轮再调整袖口");
  expect(state.mutations).toEqual([]);
});
