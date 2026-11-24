// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkflowMaterialEntry } from "./WorkflowMaterialDialogs";
import { AssistantTaskMessage } from "./AssistantTaskMessage";
import type { AssistantTask } from "./assistant-transcript";
import type { WorkflowGraph } from "./workflow-api";

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("submits an ordered multicolor palette while retaining the legacy first color", async () => {
  const add = vi.fn(async () => undefined);
  render(<WorkflowMaterialEntry type="swatch" initialTitle="通勤色卡" busy={false} onClose={() => undefined} onAdd={add} />);
  fireEvent.click(screen.getByRole("button", { name: "添加颜色" }));
  fireEvent.change(screen.getByLabelText("色号 2"), { target: { value: "#ffffff" } });
  fireEvent.change(screen.getByLabelText("颜色名称 2"), { target: { value: "暖白" } });
  fireEvent.click(screen.getAllByRole("button", { name: "上移" })[1] as HTMLButtonElement);
  fireEvent.click(screen.getByRole("button", { name: "加入工作流" }));
  await waitFor(() => expect(add).toHaveBeenCalledWith("通勤色卡", { text: "", color: "#ffffff", colors: [{ hex: "#ffffff", name: "暖白" }, { hex: "#40536D", name: "色彩 1" }] }));
});

it("retries the exact failed workflow in the message and reuses its request key on network failure", async () => {
  const graph: WorkflowGraph = {
    projectId: "p", revision: 1, layoutRevision: 0, edges: [],
    nodes: [{ id: "tool", kind: "tool", type: "generate_design", title: "生成", payload: {},
      status: "failed", x: 0, y: 0, createdAt: "", updatedAt: "" }],
  };
  const task: AssistantTask = {
    id: "message", executionId: "execution", messages: [], activity: null, result: null,
    progress: {
      version: 1, executionId: "execution", toolNodeId: "tool", operation: "image",
      status: "failed", updatedAt: "2026-11-18T00:00:00.000Z", cancelTaskIds: [],
    },
  };
  const fetcher = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new Error("连接中断"))
    .mockImplementationOnce(async () => Response.json(graph));
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const refresh = vi.fn();
  const noop = () => {};
  render(<AssistantTaskMessage task={task} graph={graph} projectId="p" disabled={false}
    onRefresh={refresh} onOpen={noop} onContinue={noop} onCompare={noop} onLocate={noop} />);
  const retry = screen.getByRole("button", { name: "重试执行" });
  fireEvent.click(retry);
  await screen.findByText("连接中断");
  fireEvent.click(retry);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/projects/p/workflow/nodes/tool/execute",
    "/api/projects/p/workflow/nodes/tool/execute",
  ]);
  expect(fetcher.mock.calls[0]?.[1]?.body).toBe(fetcher.mock.calls[1]?.[1]?.body);
});
