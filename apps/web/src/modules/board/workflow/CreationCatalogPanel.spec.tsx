// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CatalogSelection, CreationCatalogHost, CreationCatalogPanel, type CreationCatalogHandle } from "./CreationCatalogPanel";
import { canvasProjectFunctions } from "./canvas-project-functions";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const method of ["showModal", "close", "animate"]) {
    Reflect.deleteProperty(HTMLDialogElement.prototype, method);
  }
});

function setupDialog(reduced: boolean) {
  const animations: { onfinish: (() => void) | null; cancel: () => void }[] = [];
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLDialogElement.prototype.animate = () => {
    const animation = { onfinish: null, cancel: vi.fn() };
    animations.push(animation);
    return animation as unknown as Animation;
  };

  return animations;
}

function openCatalog(reduced = false, editable = true) {
  const animations = setupDialog(reduced);
  const onClose = vi.fn();
  const onOpen = vi.fn();
  function Workspace() {
    const [visible, setVisible] = useState(true);
    const [search, setSearch] = useState("");
    return (
      <>
        <button data-guide="workspace-functions">全部功能模块</button>
        {visible ? (
          <CreationCatalogPanel
            editable={editable}
            recent={[]}
            projectFunctions={canvasProjectFunctions}
            search={search}
            onSearch={setSearch}
            onClose={() => { onClose(); setVisible(false); }}
            onOpen={id => { onOpen(id); setVisible(false); }}
            onOpenObjects={vi.fn()}
          />
        ) : null}
      </>
    );
  }
  render(<Workspace />);
  return { animations, onClose, onOpen };
}

it("连续开关只显示一次原生弹窗，保留搜索并在选择工具时立即释放焦点", () => {
  const animations = setupDialog(false);
  const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
  const close = vi.spyOn(HTMLDialogElement.prototype, "close");
  const catalog = createRef<CreationCatalogHandle>();
  const onOpen = vi.fn(() => catalog.current?.leave());
  const renderCanvas = vi.fn();
  function Canvas() {
    renderCanvas();
    return <button data-guide="workspace-functions" onClick={() => catalog.current?.open()}>全部功能模块</button>;
  }
  render(
    <StrictMode>
      <CreationCatalogHost ref={catalog} editable recent={[]} onOpen={onOpen} onOpenObjects={vi.fn()}>
        <Canvas />
        <CatalogSelection preserve><input aria-label="图片创作草稿" defaultValue="保留内容" /></CatalogSelection>
      </CreationCatalogHost>
    </StrictMode>,
  );
  const initialRenders = renderCanvas.mock.calls.length;
  const trigger = screen.getByRole("button", { name: "全部功能模块" });
  const draft = screen.getByRole("textbox", { name: "图片创作草稿" });
  expect(showModal).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  const search = screen.getByRole<HTMLInputElement>("searchbox");
  expect(document.activeElement).toBe(search);
  expect(screen.queryByRole("textbox", { name: "图片创作草稿" })).toBeNull();
  fireEvent.change(search, { target: { value: "图片创作" } });
  fireEvent.keyDown(search, { key: "Escape" });
  act(() => animations.at(-1)?.onfinish?.());
  expect(showModal).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
  expect(screen.getByRole("textbox", { name: "图片创作草稿" })).toBe(draft);
  fireEvent.click(trigger);
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("图片创作");
  expect(showModal).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "图片创作" }));
  expect(onOpen).toHaveBeenCalledWith("image");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(close).toHaveBeenCalledTimes(2);
  expect(renderCanvas).toHaveBeenCalledTimes(initialRenders);
});

it("撤销尚未结束的入场，退出期间保留遮罩，关闭后只恢复一次焦点", () => {
  const { animations, onClose } = openCatalog();
  const dialog = screen.getByRole("dialog");
  const entering = animations[0];
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(entering?.cancel).toHaveBeenCalled();
  expect(dialog.dataset.phase).toBe("closing");
  expect(dialog.hasAttribute("open")).toBe(true);
  expect((dialog.firstElementChild as HTMLElement).inert).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(onClose).not.toHaveBeenCalled();
  act(() => animations.at(-1)?.onfinish?.());
  expect(onClose).toHaveBeenCalledOnce();
  expect(dialog.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "全部功能模块" }));
});

it("选择功能立即释放模态层，避免退出动画拦住下一个工具", () => {
  const { animations, onClose, onOpen } = openCatalog();
  fireEvent.click(screen.getByRole("button", { name: "图片创作" }));
  expect(onOpen).toHaveBeenCalledWith("image");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(animations).toHaveLength(1);
  expect(animations[0]?.cancel).toHaveBeenCalled();
});

it("减弱动态时，关闭按钮直接返回底栏", () => {
  const { animations, onClose } = openCatalog(true);
  fireEvent.click(screen.getByRole("button", { name: "关闭全部功能" }));
  expect(animations).toHaveLength(0);
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "全部功能模块" }));
});

it("按实际行列移动，跨分组时落在相邻行最近的可用列", () => {
  openCatalog(true);
  const search = screen.getByRole("searchbox");
  const rows = [
    ["图片创作", "局部修改", "擦除"],
    ["移除背景", "裁剪图片", "扩展画面"],
    ["旋转与翻转", "色彩与明暗"],
    ["系列工作台", "服装秀"],
  ];
  const button = (name: string) => screen.getByRole("button", { name });
  rows.forEach((row, i) => row.forEach((name, j) => {
    Object.defineProperties(button(name), {
      offsetTop: { value: (i + 1) * 60 },
      offsetLeft: { value: j * 300 },
    });
  }));
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(button("图片创作"));
  const press = (key: string) => {
    if (!document.activeElement) throw new Error("功能目录丢失焦点");
    fireEvent.keyDown(document.activeElement, { key });
  };
  press("ArrowRight");
  press("ArrowRight");
  expect(document.activeElement).toBe(button("擦除"));
  press("ArrowDown");
  expect(document.activeElement).toBe(button("扩展画面"));
  press("ArrowDown");
  expect(document.activeElement).toBe(button("色彩与明暗"));
  press("ArrowDown");
  expect(document.activeElement).toBe(button("服装秀"));
  press("ArrowLeft");
  press("ArrowUp");
  expect(document.activeElement).toBe(button("旋转与翻转"));
  press("End");
  expect(document.activeElement).toBe(button("画布对象"));
  press("Home");
  press("ArrowUp");
  expect(document.activeElement).toBe(search);
});

it("常用词、分组和全角英文都能命中，确认中文输入和重复按键不触发操作", () => {
  const { onOpen } = openCatalog(true);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "ＰＮＧ" } });
  expect(screen.getByRole("button", { name: "导出画布 PNG" })).toBeTruthy();
  fireEvent.change(search, { target: { value: "360° 展示" } });
  expect(screen.getByRole("button", { name: "试衣间" })).toBeTruthy();
  fireEvent.change(search, { target: { value: "画笔" } });
  expect(screen.getByRole("button", { name: "自由手绘" })).toBeTruthy();
  fireEvent.compositionStart(search);
  fireEvent.change(search, { target: { value: "图片 抠图" } });
  expect(screen.getByText("找到 1 项")).toBeTruthy();
  expect(screen.getByRole("button", { name: "移除背景" })).toBeTruthy();
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.compositionEnd(search);
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.keyDown(search, { key: "Enter", repeat: true });
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("image-remove_background");
});

it("无匹配时可回到完整目录，只读模式的回车和方向键不启用写入工具", () => {
  const { onOpen } = openCatalog(true, false);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "未知工具" } });
  expect(screen.getByRole("status").textContent).toBe("没有找到相关功能");
  fireEvent.click(screen.getByRole("button", { name: "查看全部功能" }));
  expect(document.activeElement).toBe(search);
  expect((search as HTMLInputElement).value).toBe("");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "系列工作台" }));
  search.focus();
  fireEvent.change(search, { target: { value: "调色" } });
  const adjust = screen.getByRole("button", { name: "色彩与明暗" });
  expect(screen.getByText("1 项暂不可用")).toBeTruthy();
  expect(adjust.hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(document.activeElement).toBe(search);
  expect(onOpen).not.toHaveBeenCalled();
});
