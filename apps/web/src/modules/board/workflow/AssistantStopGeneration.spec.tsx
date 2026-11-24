// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { privateFetch } from "../../auth/private-fetch";
import { AssistantStopGeneration } from "./AssistantStopGeneration";

vi.mock("../../auth/private-fetch", () => ({ privateFetch: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("stops only the available tasks without displaying their progress", async () => {
  vi.mocked(privateFetch).mockResolvedValue(new Response(null, { status: 204 }));
  const refresh = vi.fn();
  render(<AssistantStopGeneration taskIds={["task-a", "task-b"]} onRefresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(vi.mocked(privateFetch).mock.calls.map(([url]) => url)).toEqual(["/api/generations/task-a", "/api/generations/task-b"]);
  expect(screen.queryByText(/排队中|处理中|已完成/)).toBeNull();
});

it("keeps the stop action available after an uncertain response", async () => {
  vi.mocked(privateFetch).mockResolvedValue(new Response(null, { status: 503 }));
  const refresh = vi.fn();
  render(<AssistantStopGeneration taskIds={["task-a"]} onRefresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
  expect((await screen.findByRole("alert")).textContent).toContain("未能确认停止结果");
  expect(refresh).toHaveBeenCalledOnce();
});

it("cancels the pending request on unmount without refreshing another conversation", async () => {
  let release!: (response: Response) => void;
  vi.mocked(privateFetch).mockReturnValue(new Promise<Response>(resolve => { release = resolve; }));
  const refresh = vi.fn();
  const view = render(<AssistantStopGeneration taskIds={["task-a"]} onRefresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
  const signal = vi.mocked(privateFetch).mock.calls[0]?.[1]?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
  release(new Response(null, { status: 204 }));
  await Promise.resolve();
  expect(refresh).not.toHaveBeenCalled();
});
