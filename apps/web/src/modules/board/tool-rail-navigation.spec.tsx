// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, expect, it } from "vitest";
import { navigateToolRail } from "./tool-rail-navigation";

afterEach(cleanup);

it("底部工具条左右循环并跳过禁用项，Home 和 End 到达两端", () => {
  render(
    <aside onKeyDown={navigateToolRail}>
      <details><summary>添加节点</summary></details>
      <button disabled>草图</button>
      <button>选择工具</button>
      <button>设计助手</button>
    </aside>,
  );
  const add = screen.getByText("添加节点");
  const select = screen.getByText("选择工具");
  const assistant = screen.getByText("设计助手");
  add.focus();
  fireEvent.keyDown(add, { key: "ArrowRight" });
  expect(document.activeElement).toBe(select);
  fireEvent.keyDown(select, { key: "End" });
  expect(document.activeElement).toBe(assistant);
  fireEvent.keyDown(assistant, { key: "ArrowRight" });
  expect(document.activeElement).toBe(add);
  fireEvent.keyDown(add, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(assistant);
  fireEvent.keyDown(assistant, { key: "Home" });
  expect(document.activeElement).toBe(add);
});

it("添加节点菜单、组合键与 Tab 保持原始行为", () => {
  render(
    <aside onKeyDown={navigateToolRail}>
      <details><summary aria-disabled="true">添加节点</summary></details>
      <button>选择工具</button>
      <button>设计助手</button>
      {createPortal(<button>上传</button>, document.body)}
    </aside>,
  );
  const upload = screen.getByText("上传");
  upload.focus();
  expect(fireEvent.keyDown(upload, { key: "Home" })).toBe(true);
  expect(document.activeElement).toBe(upload);
  const assistant = screen.getByText("设计助手");
  assistant.focus();
  expect(fireEvent.keyDown(assistant, { key: "ArrowLeft", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(assistant, { key: "Tab" })).toBe(true);
  fireEvent.keyDown(assistant, { key: "Home" });
  expect(document.activeElement).toBe(screen.getByText("选择工具"));
});
