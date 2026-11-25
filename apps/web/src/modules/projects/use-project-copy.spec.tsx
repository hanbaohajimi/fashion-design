// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notifyOperation } from "../../components/operation-notice";
import { setPrivateRequestUser } from "../auth/private-fetch";
import { ProjectApiError } from "./projects-api";
import { useProjectCopy } from "./use-project-copy";

const { mutate } = vi.hoisted(() => ({
  mutate: vi.fn<(_: { idempotencyKey: string; projectId: string; signal: AbortSignal }) => Promise<unknown>>(),
}));
vi.mock("./use-projects", () => ({ useDuplicateProject: () => ({ mutateAsync: mutate }) }));
vi.mock("../../components/operation-notice", () => ({ notifyOperation: vi.fn() }));

beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  setPrivateRequestUser("owner-a");
});
afterEach(cleanup);

it("刷新后沿用丢失回执的原请求，确认成功后才给下一次复制分配新键", async () => {
  mutate.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ id: "copied" });
  const notice = vi.fn();
  const initial = renderHook(() => useProjectCopy("owner-a", notice));
  await act(() => initial.result.current.copyProject("source"));
  const first = mutate.mock.calls[0]?.[0].idempotencyKey;
  expect(first).toBeTruthy();
  expect(notice).toHaveBeenLastCalledWith(expect.stringContaining("核对原请求"));
  initial.unmount();

  const reopened = renderHook(() => useProjectCopy("owner-a", notice));
  expect(mutate).toHaveBeenCalledOnce();
  await act(() => reopened.result.current.copyProject("source"));
  expect(mutate.mock.calls[1]?.[0].idempotencyKey).toBe(first);
  expect(notifyOperation).toHaveBeenCalledOnce();
  await act(() => reopened.result.current.copyProject("source"));
  expect(mutate.mock.calls[2]?.[0].idempotencyKey).not.toBe(first);
});

it("复制超时、限流和服务故障保留请求键，明确冲突才释放", async () => {
  mutate.mockRejectedValueOnce(new ProjectApiError("暂停处理", 429))
    .mockRejectedValueOnce(new DOMException("等待复制回执超时。", "TimeoutError"))
    .mockRejectedValueOnce(new ProjectApiError("无法核对回执", 503))
    .mockRejectedValueOnce(new ProjectApiError("该幂等键已被占用", 409))
    .mockResolvedValueOnce({ id: "copied" });
  const notice = vi.fn();
  const { result } = renderHook(() => useProjectCopy("owner-a", notice));
  for (let attempt = 0; attempt < 4; attempt++) await act(() => result.current.copyProject("source"));
  expect(new Set(mutate.mock.calls.map(args => args[0].idempotencyKey)).size).toBe(1);
  expect(notice).toHaveBeenLastCalledWith("该幂等键已被占用");
  await act(() => result.current.copyProject("source"));
  expect(mutate.mock.calls[4]?.[0].idempotencyKey).not.toBe(mutate.mock.calls[0]?.[0].idempotencyKey);
});

it("同一项目的并发点击只启动一次，换账号后保留原账号的待确认键", async () => {
  let resolvePrevious: (project: unknown) => void = () => undefined;
  mutate.mockReturnValueOnce(new Promise(resolve => { resolvePrevious = resolve; }))
    .mockRejectedValueOnce(new Error("当前账号网络中断"))
    .mockResolvedValue({ id: "copied" });
  const notice = vi.fn();
  const { result, rerender } = renderHook(
    (account: string) => useProjectCopy(account, notice),
    { initialProps: "owner-a" },
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.copyProject("shared-project-id");
    expect(result.current.copyProject("shared-project-id")).toBe(pending);
  });
  expect(mutate).toHaveBeenCalledOnce();
  expect(result.current.duplicatingProjectIds.has("shared-project-id")).toBe(true);
  const first = mutate.mock.calls[0]?.[0];
  setPrivateRequestUser("owner-b");
  rerender("owner-b");
  expect(first?.signal.aborted).toBe(true);
  expect(result.current.duplicatingProjectIds.size).toBe(0);
  setPrivateRequestUser("owner-a");
  rerender("owner-a");
  expect(result.current.duplicatingProjectIds.size).toBe(0);
  setPrivateRequestUser("owner-b");
  rerender("owner-b");
  await act(() => result.current.copyProject("shared-project-id"));
  expect(mutate.mock.calls[1]?.[0].idempotencyKey).not.toBe(first?.idempotencyKey);
  await act(async () => { resolvePrevious({ id: "late-copy" }); await pending; });
  expect(notifyOperation).not.toHaveBeenCalled();

  setPrivateRequestUser("owner-a");
  rerender("owner-a");
  await act(() => result.current.copyProject("shared-project-id"));
  expect(mutate.mock.calls[2]?.[0].idempotencyKey).toBe(first?.idempotencyKey);
  await act(() => result.current.copyProject("another-project"));
  expect(mutate.mock.calls[3]?.[0].idempotencyKey).not.toBe(first?.idempotencyKey);
});
