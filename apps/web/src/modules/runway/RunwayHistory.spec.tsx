// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RunwayHistory } from "./RunwayHistory";
import { runwayMediaFixture, runwayRunFixture } from "./runway-test-fixtures";
import { runwayMediaSlots } from "./runway-ui";

const tried = runwayMediaFixture("try-3", "tryon");
const board = runwayMediaFixture("board-3", "storyboard");
const old = runwayMediaFixture("past-board", "storyboard");
const slots = { tryon: [null, null, tried.id], storyboard: ["missing", tried.id, board.id] };
const run = runwayRunFixture({ status: "SUCCEEDED", stage: "finished", pendingInput: null, media: [old, board, tried], state: { mediaByStage: slots } });
const props = { run, canFork: true, musicAvailable: false, busy: false, error: null, isReady: () => true, onClose: vi.fn(), onFork: vi.fn() };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("保留空位、无效引用及错误类型的原始场次；历史列表回退须显式启用", () => {
  expect(runwayMediaSlots(run, "storyboard")).toEqual([null, null, board]);
  const legacy = { ...run, state: {} };
  expect(runwayMediaSlots(legacy, "storyboard")).toEqual([]);
  expect(runwayMediaSlots(legacy, "storyboard", "all")).toEqual([old, board]);
  expect(runwayMediaSlots({ ...run, state: { mediaByStage: { storyboard: [] } } }, "storyboard", "all")).toEqual([]);
});

it("只读用户可对照同一场的两张原图，历史遗留和被替换的分镜不会混入对照", () => {
  render(<RunwayHistory {...props} canFork={false} />);
  fireEvent.click(screen.getByText("按出场对照试衣与分镜（1 组）"));
  const pair = within(screen.getByRole("group", { name: "第 3 场试衣与分镜" }));
  expect(pair.getByRole("link", { name: "下载第 3 场试衣原图" }).getAttribute("href")).toBe(tried.contentUrl + "?download=1");
  expect(pair.getByRole("link", { name: "下载第 3 场分镜原图" }).getAttribute("href")).toBe(board.contentUrl + "?download=1");
  expect(screen.queryByRole("button", { name: /重做范围|重新制作/ })).toBeNull();
  expect(props.onFork).not.toHaveBeenCalled();
});

it("选择分镜后等待确认；实时更新移除该分镜时阻止旧请求及意外整阶段重做", () => {
  const view = render(<RunwayHistory {...props} />);
  fireEvent.click(screen.getByText("按出场对照试衣与分镜（1 组）"));
  fireEvent.click(screen.getByRole("button", { name: "选择第 3 场分镜作为重做范围" }));
  expect(props.onFork).not.toHaveBeenCalled();
  view.rerender(<RunwayHistory {...props} run={{ ...run, state: { mediaByStage: { ...slots, storyboard: [null, null, null] } } }} />);
  const submit = screen.getByRole("button", { name: "重新制作" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  expect(screen.getByText("所选素材已变化，请重新选择重做范围。")).toBeTruthy();
  fireEvent.click(submit);
  expect(props.onFork).not.toHaveBeenCalled();
});
