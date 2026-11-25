// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { RunwayRunPanel } from "./RunwayRunPanel";
import { runwayMediaFixture, runwayRunFixture } from "./runway-test-fixtures";
import { actOnRunway } from "./runway-api";

vi.mock("./runway-api", () => ({ actOnRunway: vi.fn(), cancelRunway: vi.fn(), forkRunway: vi.fn() }));
beforeAll(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(cleanup);
const first = runwayMediaFixture("current-board", "storyboard");
const current = runwayRunFixture({ stage: "storyboard", version: 8, media: [first],
  state: { mediaByStage: { storyboard: [first.id] } },
  pendingInput: { interruptId: "round-8", stage: "storyboard", kind: "confirm", mediaIds: [first.id], message: "" } });
const props = { projectId: current.projectId, run: current, canEdit: false,
  capabilities: { enabled: true, mode: "live" as const, workerOnline: true, canEdit: false, capabilities: { image: true, video: true } },
  onDirty: vi.fn(), onRun: vi.fn(), onRefresh: vi.fn() };

it("只读审片保留打开时的原图，新版到达后经主动核对才换图", () => {
  const view = render(<RunwayRunPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "对照查看分镜 1" }));
  const dialog = within(screen.getByRole("dialog", { name: "核对分镜 1" }));
  const next = runwayMediaFixture("updated-board", "storyboard");
  view.rerender(<RunwayRunPanel {...props} run={{ ...current, version: 9, media: [first, next], state: { mediaByStage: { storyboard: [next.id] } },
    pendingInput: { interruptId: "round-9", stage: "storyboard", kind: "confirm", message: "", mediaIds: [next.id] } }} />);
  expect(dialog.getByRole("img", { name: "分镜 1" }).getAttribute("src")).toBe(first.contentUrl);
  fireEvent.click(dialog.getByRole("button", { name: "查看当前版本" }));
  expect(dialog.getByRole("img", { name: "分镜 1" }).getAttribute("src")).toBe(next.contentUrl);
  expect(screen.queryByRole("button", { name: "确认分镜，生成视频" })).toBeNull();
  expect(actOnRunway).not.toHaveBeenCalled();
});

it("待确认的媒体未完整返回时保留当前出场序号，仅重新读取", () => {
  const run = { ...current, state: { mediaByStage: { storyboard: ["missing", first.id] } },
    pendingInput: { interruptId: "round-8", stage: "storyboard" as const, kind: "confirm" as const,
      message: "", mediaIds: ["missing", first.id] } };
  render(<RunwayRunPanel {...props} run={run} canEdit />);
  expect(screen.getByRole("button", { name: "对照查看分镜 2" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "确认分镜，生成视频" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "重新读取审核资料" }));
  expect(props.onRefresh).toHaveBeenCalledOnce();
  expect(actOnRunway).not.toHaveBeenCalled();
});

it("配对保留缺失素材的原序号，旧审核记录不能悄悄跳过出场", () => {
  const base = runwayRunFixture();
  const run = { ...base, state: { mediaByStage: { model: [null, "model-b"], cloth: ["cloth-a", "cloth-b"] } } };
  render(<RunwayRunPanel {...props} run={run} canEdit />);
  expect(screen.queryByRole("checkbox", { name: "模特 1 出场" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "模特 2 出场" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "确认搭配，开始试衣" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "重新读取配对素材" })).toBeTruthy();
});
