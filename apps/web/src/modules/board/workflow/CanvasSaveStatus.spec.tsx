// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CanvasSaveStatus } from "./CanvasSaveStatus";

afterEach(cleanup);
it("常规保存保持安静，只有受影响的编辑能力或恢复操作显示状态", () => {
  const view = render(<CanvasSaveStatus label={null} />);
  expect(screen.queryByRole("status")).toBeNull();
  view.rerender(<CanvasSaveStatus label="只读" />);
  expect(screen.getByRole("status").textContent).toBe("只读");
  view.rerender(<CanvasSaveStatus label="关闭页面可能会丢失最新改动。" actionable><button>下载副本</button></CanvasSaveStatus>);
  expect(screen.getByRole("button", { name: "下载副本" })).toBeTruthy();
  view.rerender(<CanvasSaveStatus label={null} />);
  expect(screen.queryByRole("status")).toBeNull();
});
