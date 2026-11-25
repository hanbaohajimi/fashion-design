// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { RunwayRunPanel } from "./RunwayRunPanel";
import { runwayMediaFixture, runwayRunFixture } from "./runway-test-fixtures";

beforeAll(() => vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
afterEach(cleanup);
const silent = { ...runwayMediaFixture("silent-record", "silent_video"), mimeType: "video/mp4" };
const music = { ...runwayMediaFixture("music-record", "final_video"), mimeType: "video/mp4" };
const terminal = runwayRunFixture({ stage: "finished", status: "SUCCEEDED", pendingInput: null,
  media: [silent, music], state: { mediaByStage: { silent_video: [silent.id], final_video: [music.id] } } });
const props = () => ({ projectId: terminal.projectId, canEdit: false,
  capabilities: { enabled: true, workerOnline: true, mode: "live" as const, canEdit: false, capabilities: {} },
  onRefresh: vi.fn(), onDirty: vi.fn(), onRun: vi.fn() });

it.each(["dangling", "wrong-type", "no-url"])("配乐成片 %s 时，无配乐预览保持只读，重新读取后才展示正式交付", condition => {
  const media = condition === "dangling" ? [silent] : [silent, condition === "wrong-type"
    ? { ...music, mimeType: "image/png" } : { ...music, contentUrl: "" }];
  const controls = props();
  const view = render(<RunwayRunPanel {...controls} run={{ ...terminal, media }} />);
  expect(screen.getByText("成片未列出")).toBeTruthy();
  expect(screen.getByLabelText("无配乐成片预览").getAttribute("src")).toBe(silent.contentUrl);
  expect(screen.getByRole("button", { name: "下载无配乐预览" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "下载成片" })).toBeNull();
  expect(screen.queryByRole("button", { name: "保留无配乐成片" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取成片" }));
  expect(controls.onRefresh).toHaveBeenCalledOnce();
  expect(controls.onRun).not.toHaveBeenCalled();
  view.rerender(<RunwayRunPanel {...controls} run={terminal} />);
  expect(screen.getByLabelText("服装秀成片").getAttribute("src")).toBe(music.contentUrl);
  expect(screen.getByRole("button", { name: "下载成片" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "下载无配乐预览" })).toBeNull();
});

it.each([true, false])("原需求配乐为 %s，已选择无配乐交付时按对应媒体下载", withMusic => {
  render(<RunwayRunPanel {...props()} run={{ ...terminal, inputSnapshot: { ...terminal.inputSnapshot, withMusic },
    state: { ...terminal.state, keepSilent: withMusic } }} />);
  expect(screen.getByText("制作完成")).toBeTruthy();
  expect(screen.getByLabelText("服装秀成片").getAttribute("src")).toBe(silent.contentUrl);
  expect(screen.getByRole("button", { name: "下载成片" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新读取成片" })).toBeNull();
});

it("终态完全没有视频时保留重新读取和制作记录，隐藏播放器和下载", () => {
  render(<RunwayRunPanel {...props()} run={{ ...terminal, media: [] }} />);
  expect(screen.getByRole("button", { name: "重新读取成片" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "制作记录" })).toBeTruthy();
  expect(screen.queryByLabelText("服装秀成片")).toBeNull();
  expect(screen.queryByRole("button", { name: /下载/ })).toBeNull();
});
