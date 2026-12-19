// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { DraftScopeProvider } from "../../../components/drafts/use-persistent-draft";
import { WorkflowAssistantPanel } from "./WorkflowAssistantPanel";
import type { WorkflowGraph } from "./workflow-api";

vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "designer" } } }) }));
vi.mock("./workflow-api", () => ({ fetchWorkflowToolCatalog: async () => ({ agentVersion: 2 }) }));
vi.mock("../agent/agent-api", () => ({
  MAX_AGENT_MESSAGE_LENGTH: 4000,
  listAgentConversations: async () => ({ items: [{ id: "chat", title: "外套设计" }], nextCursor: null }),
  listWorkflowMessages: async () => ({ items: [], nextCursor: null }),
  fetchWorkflowConversationContext: async () => ({ focusNodeIds: [] }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const projectId = crypto.randomUUID();
  const scope = { accountId: "designer", projectId, editor: "canvas" };
  const key = JSON.stringify([scope.accountId, projectId, scope.editor, "assistant:chat"]);
  const draft = { prompt: "", referencedIds: ["material-0"], adjustment: null };
  await draftRepository.write({
    key, accountId: scope.accountId, value: draft, baseline: JSON.stringify({ ...draft, referencedIds: [] }),
  }, 0);
  const graph: WorkflowGraph = {
    projectId, revision: 1, layoutRevision: 1, edges: [],
    nodes: [{
      id: "material-0", title: "通勤外套", kind: "asset", type: "reference_image",
      payload: { imageUrl: "/coat.png" }, x: 0, y: 0, status: "ready", createdAt: "2026-01-01", updatedAt: "2026-01-01",
    }],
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
  return { thumb, visit, read: () => draftRepository.read(key), readAtVisit: () => snapshot, unmount: view.unmount };
}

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
