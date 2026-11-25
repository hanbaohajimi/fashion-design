// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { AssetPicker } from "./studio-ui";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);
const assets = Array.from({ length: 100 }, (_, index) => ({
  id: `asset-${index}`,
  url: `/image-${index}.png`,
  thumbnailUrl: null,
}));
Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
  configurable: true,
  value() {
    this.setAttribute("open", "");
  },
});
Object.defineProperty(HTMLDialogElement.prototype, "close", {
  configurable: true,
  value() {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  },
});

it.each([0, 1, 30, 100])(
  "%i 张素材时正文最多显示四张，完整目录按需打开",
  (count) => {
    render(
      <AssetPicker
        assets={assets.slice(0, count)}
        selected={[]}
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.queryAllByRole("button", { name: /^选择图片 \d+$/ }),
    ).toHaveLength(Math.min(count, 4));
    if (count) {
      fireEvent.click(screen.getByRole("button", { name: /浏览全部图片/ }));
      expect(
        within(screen.getByRole("dialog")).getAllByRole("button", {
          name: /^选择图片 \d+$/,
        }),
      ).toHaveLength(Math.min(count, 24));
      if (count === 30) {
        const dialog = within(screen.getByRole("dialog"));
        fireEvent.click(dialog.getByRole("button", { name: /加载更多图片/ }));
        expect(dialog.getAllByRole("button", { name: /^选择图片 \d+$/ })).toHaveLength(30);
        expect(dialog.queryByRole("button", { name: /加载更多图片/ })).toBeNull();
        expect(document.activeElement).toBe(dialog.getByRole("button", { name: "选择图片 25" }));
      }
    } else expect(screen.getByText(/还没有设计图片/)).toBeTruthy();
  },
);

it("选择暂存在弹窗中，取消不改草稿，单选可直接替换", () => {
  const change = vi.fn();
  render(
    <AssetPicker assets={assets} selected={["asset-0"]} onChange={change} />,
  );
  fireEvent.click(screen.getByRole("button", { name: /更换或添加图片/ }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "选择图片 2",
    }),
  );
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /更换或添加图片/ }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "选择图片 2",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /确认选择/ }));
  expect(change).toHaveBeenCalledWith(["asset-1"]);
});

it("按 24 张分批显示，跨批选择仍按选择顺序确认，全量名称可检索到未展示的图片", () => {
  const change = vi.fn();
  const named = assets.map((asset, i) => ({ ...asset, name: i === 99 ? "春季 ＴＡＩＬ 样衣" : `款式 ${i + 1}` }));
  render(<AssetPicker assets={named} selected={[]} max={3} onChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: /浏览全部图片/ }));
  const dialog = within(screen.getByRole("dialog"));
  const options = () => dialog.getAllByRole("button", { name: /^选择图片 \d+$/ });
  const search = dialog.getByRole("searchbox");
  expect(options()).toHaveLength(24);
  expect(dialog.queryByRole("img", { name: "春季 ＴＡＩＬ 样衣" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "选择图片 4" }));
  fireEvent.click(dialog.getByRole("button", { name: /加载更多图片/ }));
  expect(options()).toHaveLength(48);
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "选择图片 25" }));
  fireEvent.click(dialog.getByRole("button", { name: "选择图片 40" }));
  fireEvent.change(search, { target: { value: "tail" } });
  expect(options()).toHaveLength(1);
  fireEvent.click(dialog.getByRole("button", { name: "选择图片 100" }));
  fireEvent.click(dialog.getByRole("button", { name: "清除搜索框内容" }));
  expect(options()).toHaveLength(24);
  expect(dialog.getByRole("button", { name: "选择图片 4" }).getAttribute("aria-pressed")).toBe("true");
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "确认选择 3 张" }));
  expect(change).toHaveBeenCalledExactlyOnceWith(["asset-3", "asset-39", "asset-99"]);
});

it("取消跨批修改后重开只显示首批，保留原先选择", () => {
  const change = vi.fn();
  render(<AssetPicker assets={assets} selected={["asset-30"]} max={2} onChange={change} />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: /更换或添加图片/ }));
  open();
  let dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: /加载更多图片/ }));
  const chosen = dialog.getByRole("button", { name: "选择图片 31" });
  expect(chosen.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(chosen);
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  open();
  dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("button", { name: "选择图片 31" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: /加载更多图片/ }));
  expect(dialog.getByRole("button", { name: "选择图片 31" }).getAttribute("aria-pressed")).toBe("true");
  expect(change).not.toHaveBeenCalled();
});

it("中文组词期间保留原列表，结束后搜索；搜索输入框不属于建立系列的表单", () => {
  const submit = vi.fn(), parentKey = vi.fn(), change = vi.fn();
  const named = assets.map((asset, i) => ({ ...asset, name: i === 90 ? "针织春装" : `外套 ${i}` }));
  render(<form onSubmit={event => { event.preventDefault(); submit(); }} onKeyDown={parentKey}>
    <AssetPicker assets={named} selected={[]} onChange={change} /><button type="submit">建立系列</button>
  </form>);
  fireEvent.click(screen.getByRole("button", { name: /浏览全部图片/ }));
  const dialog = within(screen.getByRole("dialog"));
  const input = dialog.getByRole("searchbox") as HTMLInputElement;
  expect(input.form).toBeNull();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "zhen" } });
  expect(dialog.getAllByRole("button", { name: /^选择图片 \d+$/ })).toHaveLength(24);
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 })).toBe(true);
  fireEvent.change(input, { target: { value: "针织" } });
  fireEvent.compositionEnd(input);
  expect(dialog.getAllByRole("button", { name: /^选择图片 \d+$/ })).toHaveLength(1);
  expect(dialog.getByRole("button", { name: "选择图片 91" })).toBeTruthy();
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  expect(parentKey).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});
