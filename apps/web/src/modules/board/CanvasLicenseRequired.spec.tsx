// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CanvasLicenseRequired } from "./CanvasLicenseRequired";

const push = vi.hoisted(() => vi.fn());
vi.mock("../use-guarded-router", () => ({ useGuardedRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  push.mockClear();
});

it("授权缺失时先说明资料状态，管理员可展开配置步骤", () => {
  render(<CanvasLicenseRequired compact />);
  const message = screen.getByRole("alert");
  expect(message.textContent).toContain("设计资料仍保留在项目中");
  expect(message.textContent).not.toContain("NEXT_PUBLIC_TLDRAW_LICENSE_KEY");
  const summary = screen.getByText("管理员配置说明");
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(screen.getByText("NEXT_PUBLIC_TLDRAW_LICENSE_KEY")).toBeDefined();
  expect(push).not.toHaveBeenCalled();
});

it.each([
  ["返回项目库", "/projects"],
  ["查看资产库", "/assets"],
])("通过保留保存保护的路由%s", (name, href) => {
  render(<CanvasLicenseRequired />);
  fireEvent.click(screen.getByRole("button", { name }));
  expect(push).toHaveBeenCalledExactlyOnceWith(href);
});
