// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageColorSampler } from "./ImageColorSampler";

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function sampler() {
  const read = vi.fn(() => ({ data: new Uint8ClampedArray([33, 52, 79, 255]) }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: read,
  } as never);
  const onApply = vi.fn(() => true);
  const props = { heroId: "coat", referenceFileIds: [], palette: [], locked: false, onApply, onClose: vi.fn() };
  const { rerender } = render(<ImageColorSampler {...props} />);
  const image = screen.getByAltText("核心款原图");
  Object.defineProperties(image, { naturalWidth: { value: 100 }, naturalHeight: { value: 120 } });
  fireEvent.load(image);
  const picture = screen.getByRole("button", { name: "取色图像" });
  const tray = screen.getByRole("region", { name: "待加入色样" });
  return { onApply, props, read, rerender, picture, tray };
}

it("取色点与色样共用序号，空名称说明阻止应用的原因，修正后只提交一次", () => {
  const { picture, tray, onApply } = sampler();
  fireEvent.click(picture);
  expect(within(picture).getByText("1")).toBeTruthy();
  expect(within(tray).getByText("1")).toBeTruthy();
  const name = screen.getByRole("textbox", { name: "色样 1 名称" });
  const add = screen.getByRole("button", { name: "加入色板（1）" });
  fireEvent.change(name, { target: { value: "  " } });
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(name.getAttribute("aria-describedby") ?? "")?.textContent).toBe("请填写色样名称");
  expect(add).toHaveProperty("disabled", true);
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: "  领面蓝  " } });
  expect(name.hasAttribute("aria-invalid")).toBe(false);
  expect(name.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(add);
  expect(onApply).toHaveBeenCalledExactlyOnceWith([{ hex: "#21344F", name: "领面蓝" }]);
});

it("键盘移除色样后连续编号，原色板出现同色项时反馈可见且不能重复加入", () => {
  const { picture, tray, read, props, rerender, onApply } = sampler();
  fireEvent.click(picture);
  read.mockReturnValueOnce({ data: new Uint8ClampedArray([250, 248, 240, 255]) });
  fireEvent.keyDown(picture, { key: "ArrowRight" });
  fireEvent.click(picture);
  fireEvent.click(screen.getByRole("button", { name: "移除色样 1" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "色样 1 名称" }));
  expect(within(tray).queryByText("2")).toBeNull();
  expect(within(tray).getByText("#FAF8F0")).toBeTruthy();
  rerender(<ImageColorSampler {...props} palette={[{ hex: "#FAF8F0", name: "原色" }]} />);
  expect(within(tray).getByText("色板已有此色")).toBeTruthy();
  expect(screen.getByRole("button", { name: "加入色板（1）" })).toHaveProperty("disabled", true);
  expect(onApply).not.toHaveBeenCalled();
});
