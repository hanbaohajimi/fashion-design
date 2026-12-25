// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { DraftScopeProvider } from "../../../components/drafts/use-persistent-draft";
import { listAgentConversations, listWorkflowMessages } from "../agent/agent-api";
import { WorkflowAssistantPanel } from "./WorkflowAssistantPanel";
import type { WorkflowGraph } from "./workflow-api";

vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "designer" } } }) }));
vi.mock("./workflow-api", () => ({ fetchWorkflowToolCatalog: async () => ({ agentVersion: 2 }) }));
vi.mock("../agent/agent-api", () => ({
  MAX_AGENT_MESSAGE_LENGTH: 4000,
  listAgentConversations: vi.fn(async () => ({ items: [{ id: "chat", title: "外套设计" }], nextCursor: null })),
  listWorkflowMessages: vi.fn(async () => ({ items: [], nextCursor: null })),
  fetchWorkflowConversationContext: async () => ({ focusNodeIds: [] }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(titles = ["通勤外套"]) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const projectId = crypto.randomUUID();
  const scope = { accountId: "designer", projectId, editor: "canvas" };
  const key = JSON.stringify([scope.accountId, projectId, scope.editor, "assistant:chat"]);
  const draft = { prompt: "", referencedIds: titles.map((_, index) => `material-${index}`), adjustment: null };
  await draftRepository.write({
    key, accountId: scope.accountId, value: draft, baseline: JSON.stringify({ ...draft, referencedIds: [] }),
  }, 0);
  const graph: WorkflowGraph = {
    projectId, revision: 1, layoutRevision: 1, edges: [],
    nodes: titles.map((title, index) => ({
      id: `material-${index}`, title, kind: "asset", type: "reference_image",
      payload: { imageUrl: "/coat.png" }, x: 0, y: 0, status: "ready", createdAt: "2026-01-01", updatedAt: "2026-01-01",
    })),
  };
  let snapshot: ReturnType<typeof draftRepository.read> | undefined;
  const visit = vi.fn(() => {
    snapshot = draftRepository.read(key);
    return true;
  });
  const view = render(
    <DraftScopeProvider scope={scope}>
      <WorkflowAssistantPanel
        projectId={projectId} graph={graph} canvasSelection={null}
        onGraphChange={vi.fn()} onLocate={vi.fn()} onOpenResult={vi.fn()}
        onVisitReference={visit}
      />
    </DraftScopeProvider>,
  );
  const thumb = await screen.findByRole("button", { name: "通勤外套" });
  const input = screen.getByRole("textbox", { name: "描述设计需求" });
  fireEvent.change(input, { target: { value: "继续调整原款的领口" } });
  return { input, thumb, visit, read: () => draftRepository.read(key), readAtVisit: () => snapshot, unmount: view.unmount };
}

it("左右方向键及 Home、End 仅在引用缩略图之间移动，不会定位画布或改动输入", async () => {
  const { thumb, visit } = await setup(["通勤外套", "亚麻面料", "袖口细节"]);
  const second = screen.getByRole("button", { name: "亚麻面料" });
  const last = screen.getByRole("button", { name: "袖口细节" });
  fireEvent.keyDown(thumb, { key: "ArrowRight" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: "End" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowRight" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: "Home" });
  expect(document.activeElement).toBe(thumb);
  expect(visit).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("继续调整原款的领口")).toBeTruthy();
});

it("接近输入上限显示长度，缩短草稿后恢复换行提示", async () => {
  const { input } = await setup();
  const hint = document.getElementById(input.getAttribute("aria-describedby") ?? "");
  expect(hint?.textContent).toContain("Shift + Enter 换行");
  fireEvent.change(input, { target: { value: "面".repeat(3999) } });
  expect(hint?.textContent).toBe("3999 / 4000");
  fireEvent.change(input, { target: { value: "料".repeat(4000) } });
  expect(hint?.dataset.atLimit).toBe("true");
  fireEvent.change(input, { target: { value: "调整袖口" } });
  expect(hint?.textContent).toContain("Shift + Enter 换行");
});

it("搜索对话只更新历史选项，Escape 返回标题并保留草稿", async () => {
  const date = "2026-01-01T12:00:00.000Z";
  vi.mocked(listAgentConversations).mockResolvedValueOnce({
    items: Array.from({ length: 11 }, (_, index) => ({
      id: index ? `chat-${index}` : "chat",
      title: index ? `方案 ${index}` : "外套设计",
      projectId: "project",
      createdAt: date,
      updatedAt: date,
      archivedAt: null,
    })),
    nextCursor: null,
  });
  await setup();
  const history = screen.getByRole("button", { name: "历史对话" });
  fireEvent.keyDown(history, { key: "ArrowDown" });
  const search = screen.getByRole("searchbox", { name: "搜索历史对话" });
  expect(document.activeElement).toBe(search);
  expect(screen.getByRole("button", { name: "外套设计", current: true })).toBeTruthy();
  fireEvent.change(search, { target: { value: "方案 10" } });
  expect(screen.queryByRole("button", { name: "外套设计" })).toBeNull();
  fireEvent.keyDown(search, { key: "ArrowDown" });
  const option = screen.getByRole("button", { name: "方案 10" });
  expect(document.activeElement).toBe(option);
  fireEvent.keyDown(option, { key: "Escape" });
  expect(document.activeElement).toBe(history);
  expect(screen.getByDisplayValue("继续调整原款的领口")).toBeTruthy();
});

it("本轮结果以真实部分完成状态和张数展示，键盘退出后回到助手设置", async () => {
  const date = "2026-01-01T12:00:00.000Z";
  vi.mocked(listWorkflowMessages).mockResolvedValueOnce({
    items: [{
      id: "receipt", conversationId: "chat", role: "assistant", origin: "execution_result",
      executionId: "batch", status: "completed", content: "生成结果", createdAt: date, updatedAt: date,
      clientRequestId: null, replyToId: null, generationTaskId: null, error: null,
      context: {
        executionResult: {
          version: 1, executionId: "batch", toolNodeId: "design", status: "partial_failed",
          completedAt: date, attempts: { completed: 1, failed: 1, canceled: 0 },
          images: [{ assetId: "asset", nodeId: "material-0", title: "通勤外套", width: 600, height: 800 }],
        },
      },
    }],
    nextCursor: null,
  });
  await setup();
  const settings = screen.getByRole("button", { name: "助手设置" });
  fireEvent.click(settings);
  fireEvent.click(screen.getByRole("button", { name: /本轮结果/ }));
  const result = screen.getByRole("button", { name: /第 1 次执行.*部分完成.*1 张图片/ });
  expect(document.activeElement).toBe(result);
  fireEvent.keyDown(result, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "本轮执行结果" })).toBeNull();
  expect(document.activeElement).toBe(settings);
  expect(screen.getByDisplayValue("继续调整原款的领口")).toBeTruthy();
});

it("刚输入正文就双击引用，移动视野前已保存同一对话的正文和引用", async () => {
  const { thumb, visit, readAtVisit } = await setup();
  fireEvent.doubleClick(thumb);
  await waitFor(() => expect(visit).toHaveBeenCalledOnce());
  await expect(readAtVisit()).resolves.toMatchObject({
    value: { prompt: "继续调整原款的领口", referencedIds: ["material-0"] },
  });
});

it("本机草稿写入失败时仍能定位，保留输入并提示保存问题", async () => {
  const { thumb, visit } = await setup();
  vi.spyOn(draftRepository, "write").mockRejectedValue(new Error("磁盘已满"));
  fireEvent.doubleClick(thumb);
  await waitFor(() => expect(visit).toHaveBeenCalledOnce());
  expect(await screen.findByText("本机草稿暂未保存")).toBeTruthy();
  expect(screen.getByDisplayValue("继续调整原款的领口")).toBeTruthy();
});

it("等待草稿写入时离开工作区，仍保存原稿但不触发过期的定位", async () => {
  const { thumb, visit, read, unmount } = await setup();
  fireEvent.doubleClick(thumb);
  unmount();
  await waitFor(async () => expect(await read()).toMatchObject({ value: { prompt: "继续调整原款的领口" } }));
  expect(visit).not.toHaveBeenCalled();
});
