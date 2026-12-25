// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FittingFrontStage, FittingPins } from "./FittingFrontStage";

const model = { id: "studio", name: "工作室模特", url: "/model.webp", thumbnailUrl: "/thumb.webp" };
const asset = { assetId: "look", url: "/look.webp" };
const pins = [{ revisionId: "blazer", x: .5, y: .5, name: "西装", number: 1 }];
const base = { model, zoom: 1, pins, onPick: vi.fn(), showReference: false };
const done = { id: "run-1", status: "ready" } as const;
const decode = vi.fn<() => Promise<void>>();

beforeEach(() => {
  decode.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("Image", class {
    naturalWidth = 400;
    naturalHeight = 600;
    decode = decode;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("只有显示单品标记时才监听画面尺寸，切换参考图后释放监听", () => {
  const observe = vi.fn(), disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    observe = observe;
    disconnect = disconnect;
  });
  const props = { width: 400, height: 600, pins, onPick: vi.fn() };
  const view = render(<FittingPins {...props} pins={[]} show />);
  expect(observe).not.toHaveBeenCalled();
  view.rerender(<FittingPins {...props} show />);
  expect(observe).toHaveBeenCalledOnce();
  view.rerender(<FittingPins {...props} show={false} />);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(screen.queryByRole("group", { name: "查看穿着单品" })).toBeNull();
});

it("读取既有结果直接显示成图，切换参考图不显示成衣编号", async () => {
  const view = render(<FittingFrontStage {...base} run={done} front={asset} />);
  await screen.findByAltText("工作室模特正面试穿");
  expect(screen.getByRole("button", { name: "更换西装" })).toBeTruthy();
  view.rerender(<FittingFrontStage {...base} run={done} front={asset} showReference />);
  expect(screen.getByAltText("工作室模特参考图").getAttribute("src")).toBe(model.url);
  expect(screen.queryByRole("button", { name: "更换西装" })).toBeNull();
  view.rerender(<FittingFrontStage {...base} run={done} front={asset} />);
  expect(screen.getByRole("button", { name: "更换西装" })).toBeTruthy();
  expect(decode).toHaveBeenCalledTimes(1);
});

it("解码失败可重试，切换参考图可打断新结果的揭幕", async () => {
  decode.mockRejectedValueOnce(new Error("image unavailable"));
  const view = render(<FittingFrontStage {...base} run={{ ...done, status: "queued" }} fallbackUrl="/previous.webp" />);
  view.rerender(<FittingFrontStage {...base} run={done} front={asset} />);
  await screen.findByRole("alert");
  expect(screen.getByAltText("上一次试穿").getAttribute("src")).toBe("/previous.webp");
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  await screen.findByAltText("工作室模特正面试穿");
  expect(screen.queryByRole("button", { name: "更换西装" })).toBeNull();
  view.rerender(<FittingFrontStage {...base} run={done} front={asset} showReference />);
  view.rerender(<FittingFrontStage {...base} run={done} front={asset} />);
  expect(screen.getByRole("button", { name: "更换西装" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("迟到的解码结果不能覆盖新搭配", async () => {
  let finishFirst!: () => void;
  decode.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }));
  const view = render(<FittingFrontStage {...base} run={done} front={asset} />);
  const next = { assetId: "look-2", url: "/look-2.webp" };
  view.rerender(<FittingFrontStage {...base} run={{ id: "run-2", status: "ready" }} front={next} />);
  await screen.findByAltText("工作室模特正面试穿");
  await act(async () => { finishFirst(); });
  expect(screen.getByAltText("工作室模特正面试穿").getAttribute("src")).toBe(next.url);
});
