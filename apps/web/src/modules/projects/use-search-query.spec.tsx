// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLibrarySearchInput, useSearchQuery } from "./use-search-query";
import { useProjectNameValidation, validateProjectName } from "./project-name";
afterEach(() => { cleanup(); vi.useRealTimers(); });
it("300ms防抖、输入法提交前不查询，清空也只提交最终查询", () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ value }) => useSearchQuery(value), { initialProps: { value: "" } });
  act(() => result.current.onCompositionStart());
  rerender({ value: "mian" });
  act(() => vi.advanceTimersByTime(500));
  expect(result.current.query).toBe("");
  rerender({ value: "棉布" }); act(() => result.current.onCompositionEnd());
  act(() => vi.advanceTimersByTime(299)); expect(result.current.query).toBe("");
  act(() => vi.advanceTimersByTime(1)); expect(result.current.query).toBe("棉布");
  rerender({ value: "棉" }); act(() => vi.advanceTimersByTime(150));
  rerender({ value: "" }); act(() => vi.advanceTimersByTime(300));
  expect(result.current.query).toBe("");
});
it("同步显示逐字输入，输入法完成后才把关键词写入当前筛选地址", () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/projects?status=archived");
  const { result, rerender } = renderHook(({ route }) => useLibrarySearchInput("q", route, 80), { initialProps: { route: "" } });
  act(() => result.current.onCompositionStart());
  for (const letter of "mian") {
    act(() => result.current.setValue(result.current.value + letter));
  }
  act(() => vi.advanceTimersByTime(350));
  expect(result.current.value).toBe("mian");
  expect(result.current.query).toBe("");
  expect(location.search).toBe("?status=archived");
  act(() => { result.current.setValue("棉 A17"); result.current.onCompositionEnd(); });
  expect(new URL(location.href).searchParams.get("q")).toBe("棉 A17");
  expect(result.current.query).toBe("");
  act(() => vi.advanceTimersByTime(300));
  expect(new URL(location.href).searchParams.get("q")).toBe("棉 A17");
  expect(result.current.query).toBe("棉 A17");
  act(() => result.current.setValue("棉 A178"));
  rerender({ route: "棉 A17" });
  expect(result.current.value).toBe("棉 A178");
});

it("浏览器返回覆盖待提交的输入，不会把旧搜索写入新地址", () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/assets?q=旧款");
  const { result } = renderHook(() => useLibrarySearchInput("q", "旧款", 120));
  act(() => { result.current.onCompositionStart(); result.current.setValue("等待查询"); });
  act(() => {
    window.history.replaceState(null, "", "/assets?kind=image&q=新款");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  act(() => vi.advanceTimersByTime(300));
  expect(result.current.value).toBe("新款");
  expect(result.current.query).toBe("新款");
  expect(new URL(location.href).searchParams.get("kind")).toBe("image");
  expect(new URL(location.href).searchParams.get("q")).toBe("新款");
});
it("名称400ms晚报错，合法后立即消错，IME不校验", () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ value }) => useProjectNameValidation(value, true), { initialProps: { value: "" } });
  rerender({ value: "衣" });
  act(() => vi.advanceTimersByTime(399)); expect(result.current.error).toBeNull();
  act(() => vi.advanceTimersByTime(1)); expect(result.current.error).toContain("3–80");
  rerender({ value: "秋冬系列" }); expect(result.current.error).toBeNull();
  act(() => { result.current.reset(); result.current.onCompositionStart(); });
  rerender({ value: "冬" }); act(() => vi.advanceTimersByTime(500)); expect(result.current.error).toBeNull();
});
it("创建与重命名保持服务端UTF16字符边界", () => {
  expect(validateProjectName("衣" + "🧵".repeat(40))).toContain("特殊符号");
  expect(validateProjectName("衣衣" + "🧵".repeat(39))).toBeNull();
  expect(validateProjectName("  秋冬系列  ")).toBeNull();
});
