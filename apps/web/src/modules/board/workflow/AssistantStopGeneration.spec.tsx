// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { privateFetch, setPrivateRequestUser } from "../../auth/private-fetch";
import { AssistantStopGeneration } from "./AssistantStopGeneration";

vi.mock("../../auth/private-fetch", async importOriginal => ({
  ...await importOriginal<typeof import("../../auth/private-fetch")>(), privateFetch: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

it("a hanging cancellation releases the stop button, reconciles once, and retries only the unresolved child", async () => {
  vi.useFakeTimers();
  vi.mocked(privateFetch).mockResolvedValueOnce(Response.json({ id: "task-a", status: "canceled" }))
    .mockImplementationOnce(async (_url, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    })).mockResolvedValueOnce(Response.json({ id: "task-b", status: "running" }))
    .mockResolvedValueOnce(Response.json({ id: "task-b", status: "succeeded" }));
  const refresh = vi.fn();
  render(<AssistantStopGeneration taskIds={["task-a", "task-b", "task-b"]} onRefresh={refresh} />);
  const stop = screen.getByRole("button", { name: "停止生成" }) as HTMLButtonElement;
  fireEvent.click(stop);
  expect(stop.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(screen.getByRole("alert").textContent).toContain("未能确认停止结果");
  expect(stop.disabled).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.click(stop); });
  expect(vi.mocked(privateFetch).mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ["/api/generations/task-a", "DELETE"], ["/api/generations/task-b", "DELETE"],
    ["/api/generations/task-b", "GET"], ["/api/generations/task-b", "DELETE"],
  ]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("a lost cancellation response can be confirmed as terminal by reading instead of resending", async () => {
  vi.mocked(privateFetch).mockRejectedValueOnce(new TypeError("connection reset"))
    .mockResolvedValueOnce(Response.json({ id: "task-a", status: "canceled" }));
  const refresh = vi.fn();
  render(<AssistantStopGeneration taskIds={["task-a"]} onRefresh={refresh} />);
  const stop = screen.getByRole("button", { name: "停止生成" });
  fireEvent.click(stop);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  fireEvent.click(stop);
  expect(vi.mocked(privateFetch).mock.calls.map(([, init]) => init?.method)).toEqual(["DELETE", "GET"]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("an account change cancels the flight without reading or refreshing the previous conversation", async () => {
  setPrivateRequestUser("operator-a");
  vi.mocked(privateFetch).mockImplementation(async (_url, init) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  }));
  const refresh = vi.fn();
  render(<AssistantStopGeneration taskIds={["task-a"]} onRefresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
  await act(async () => { setPrivateRequestUser("operator-b"); });
  expect(vi.mocked(privateFetch)).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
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
