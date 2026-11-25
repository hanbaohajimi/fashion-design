import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { duplicateProject, fetchProject } from "./projects-api";
import { setPrivateRequestUser } from "../auth/private-fetch";

const fetch = vi.fn();
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("fetch", fetch); fetch.mockReset(); setPrivateRequestUser("test-designer"); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("重开项目遇到代理连接重置时，仅重读这次项目资料", async () => {
  fetch.mockResolvedValueOnce(new Response("Internal Server Error", { status: 500 }))
    .mockResolvedValueOnce(Response.json({ id: "studio", name: "工作室" }));
  const read = fetchProject("studio");
  await vi.advanceTimersByTimeAsync(350);
  await expect(read).resolves.toMatchObject({ id: "studio" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/projects/studio", "/api/projects/studio"]);
});

it("权限拒绝直接返回，再次代理故障最多重读一次", async () => {
  fetch.mockResolvedValueOnce(Response.json({ message: "无权查看" }, { status: 403 }));
  await expect(fetchProject("studio")).rejects.toMatchObject({ status: 403 });
  fetch.mockImplementation(() => Promise.resolve(new Response("Bad Gateway", { status: 502 })));
  const rejected = expect(fetchProject("studio")).rejects.toMatchObject({ status: 502 });
  await vi.advanceTimersByTimeAsync(5_000);
  await rejected;
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("离开项目或切换账号时取消待重试的读取", async () => {
  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const rejected = expect(fetchProject("studio")).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(10);
  setPrivateRequestUser("new-designer");
  await vi.advanceTimersByTimeAsync(1_000);
  await rejected;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("复制回执超过网络等待上限时取消请求，超时后只由用户沿用原键确认", async () => {
  fetch.mockImplementation((_url, options: RequestInit) => new Promise((_, reject) => {
    options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
  }));
  const rejected = expect(duplicateProject("studio", "original-key")).rejects.toMatchObject({ name: "TimeoutError" });
  await vi.advanceTimersByTimeAsync(45_001);
  await rejected;
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({ "Idempotency-Key": "original-key" });
});

it("无目标编号或只回传源项目的成功响应不能清除待确认复制", async () => {
  fetch.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ id: "studio" }));
  await expect(duplicateProject("studio", "original-key")).rejects.toThrow("复制回执尚未确认");
  await expect(duplicateProject("studio", "original-key")).rejects.toThrow("复制回执尚未确认");
  expect(fetch).toHaveBeenCalledTimes(2);
});
