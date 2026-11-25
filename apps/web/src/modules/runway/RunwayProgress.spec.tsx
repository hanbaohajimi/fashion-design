// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { RunwayProgress } from "./RunwayProgress";
import { runwayMediaFixture, runwayRunFixture } from "./runway-test-fixtures";

beforeAll(() => vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
afterEach(cleanup);
const props = { hasFinalMovie: false, silentDecision: false };
const stage = (id: string) => {
  const cell = screen.getByRole("list", { name: "服装秀制作流程" }).querySelector<HTMLElement>(`[data-stage="${id}"]`);
  if (!cell) throw new Error("缺少制作流程节点");
  return within(cell);
};

it("只使用明确的审核和配对记录，成片成功不能补写旧记录的人工确认", () => {
  const run = runwayRunFixture({ stage: "finished", status: "SUCCEEDED", pendingInput: null, state: {
    approvedStages: ["tryon"], pairings: [{ modelMediaId: "m1", clothMediaId: "c1" }],
  } });
  render(<RunwayProgress {...props} run={run} hasFinalMovie />);
  expect(stage("prepare").getByText("无确认记录")).toBeTruthy();
  expect(stage("pairing").getByText("已确认 1 组")).toBeTruthy();
  expect(stage("tryon").getByText("已确认")).toBeTruthy();
  expect(stage("storyboard").getByText("无确认记录")).toBeTruthy();
  expect(stage("finished").getByText("制作完成")).toBeTruthy();
});

it("当前待核对优先于旧回执，错误阶段的中断不会标成可确认", () => {
  const run = runwayRunFixture({ stage: "tryon", state: { approvedStages: ["tryon"] } });
  const view = render(<RunwayProgress {...props} run={run} />);
  expect(stage("tryon").getByText("等待同步")).toBeTruthy();
  view.rerender(<RunwayProgress {...props} run={{ ...run, pendingInput: {
    stage: "tryon", kind: "confirm", interruptId: "review", message: "", mediaIds: ["t"],
  } }} />);
  expect(stage("tryon").getByText("等待确认")).toBeTruthy();
});

it("旧制作终态与阶段字段不一致时不把缺记录的审核阶段标作完成", () => {
  render(<RunwayProgress {...props} hasFinalMovie run={runwayRunFixture({ status: "SUCCEEDED", stage: "prepare",
    cancelRequestedAt: "2026-10-01T00:00:00Z", state: {} })} />);
  expect(stage("prepare").getByText("无确认记录")).toBeTruthy();
  expect(stage("finished").getByText("制作完成")).toBeTruthy();
  expect(screen.queryByText("正在停止")).toBeNull();
});

it("镜头计数只纳入该版媒体，实际配对未知时不以预期模特数填充分母", () => {
  const video = { ...runwayMediaFixture("v", "video"), mimeType: "video/mp4" };
  const run = runwayRunFixture({ stage: "video", status: "RUNNING", pendingInput: null, media: [video],
    state: { mediaByStage: { video: [null, video.id] }, pairings: [{ modelMediaId: "m1", clothMediaId: "c1" }, { modelMediaId: "m2", clothMediaId: "c1" }] } });
  const view = render(<RunwayProgress {...props} run={run} />);
  expect(stage("finished").getByText("镜头 1 / 2")).toBeTruthy();
  view.rerender(<RunwayProgress {...props} run={{ ...run, state: { mediaByStage: { video: [video.id] } } }} />);
  expect(stage("finished").getByText("正在制作")).toBeTruthy();
  expect(stage("pairing").getByText("无确认记录")).toBeTruthy();
});
