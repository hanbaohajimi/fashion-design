// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImagePointComments, useImagePointComments } from "./ImagePointComments";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(46);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches("[data-pin-id]")) return new DOMRect(250, 530, 44, 44);
    if (this.matches("header")) return new DOMRect(0, 12, 800, 42);
    if (this.matches("nav")) return new DOMRect(300, this.style.transform ? 350 : 540, 230, 48);
    return new DOMRect(0, 0, 800, 600);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });

function Editor({ locked = false }: { locked?: boolean }) {
  const comments = useImagePointComments("coat");
  return <section aria-label="图片工作区">
    <header />
    <div aria-label="图片查看区域" tabIndex={0}>
      <ImagePointComments editor={comments} scale={1} locked={locked} />
    </div>
    <nav aria-label="图片工具">
      <button onClick={() => comments.place({ x: .01, y: .97 })}>添加评论</button>
    </nav>
  </section>;
}

it("完成编辑保留内容并回到编号，只有删除操作移除已填写的评论", () => {
  render(<Editor />);
  fireEvent.click(button("添加评论"));
  const field = screen.getByRole("textbox");
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "保留肩线" } });
  fireEvent.click(button("完成评论 1"));
  const pin = button("评论 1");
  expect(document.activeElement).toBe(pin);
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(pin);
  expect(screen.getByDisplayValue("保留肩线")).toBe(screen.getByRole("textbox"));
  fireEvent.click(button("删除评论 1"));
  expect(document.activeElement).toBe(screen.getByLabelText("图片查看区域"));
  expect(screen.queryByRole("button", { name: "评论 1" })).toBeNull();
});

it("按住 Shift 加快微调，编号不越出图片，锁定和组合输入期间不改位置", () => {
  const { rerender } = render(<Editor />);
  fireEvent.click(button("添加评论"));
  const pin = button("评论 1");
  fireEvent.keyDown(pin, { key: "ArrowRight", isComposing: true });
  expect(pin.style.left).toBe("1%");
  fireEvent.keyDown(pin, { key: "ArrowRight" });
  expect(pin.style.left).toBe("2%");
  fireEvent.keyDown(pin, { key: "ArrowLeft", shiftKey: true });
  fireEvent.keyDown(pin, { key: "ArrowDown", shiftKey: true });
  expect(pin.style.left).toBe("0%");
  expect(pin.style.top).toBe("100%");
  rerender(<Editor locked />);
  fireEvent.keyDown(pin, { key: "ArrowUp" });
  expect(pin.style.top).toBe("100%");
  expect(button("完成评论 1").hasAttribute("disabled")).toBe(true);
});

it("靠近窗口底部的评论框避开工具栏，工具栏移动后重新贴近编号", async () => {
  render(<Editor />);
  fireEvent.click(button("添加评论"));
  const popup = screen.getByRole("textbox").parentElement;
  expect(popup?.style.top).toBe("486px");
  screen.getByRole("navigation").style.transform = "translateY(-190px)";
  await waitFor(() => expect(popup?.style.top).toBe("529px"));
});
