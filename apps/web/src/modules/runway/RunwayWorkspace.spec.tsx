import { chooseValue } from "../../test/choose-value";
// @vitest-environment jsdom
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RunwayRunPanel } from "./RunwayRunPanel";
import { RunwayDraftEditor } from "./RunwayDraftEditor";
import { RunwayWorkspace } from "./RunwayWorkspace";
import {
  actOnRunway,
  cancelRunway,
  fetchRunwayCapabilities,
  fetchRunwayDirectory,
  fetchRunwayShow,
  fetchRunwayRun,
  forkRunway,
  saveRunwayShow,
  watchRunway,
} from "./runway-api";
import {
  runwayMediaFixture,
  runwayRunFixture,
  runwayShowFixture,
} from "./runway-test-fixtures";
import { studioFixture } from "../studio/studio-test-fixtures";
import { StudioApiError } from "../studio/studio-api";

vi.mock("./runway-api", () => ({
  actOnRunway: vi.fn(),
  cancelRunway: vi.fn(),
  forkRunway: vi.fn(),
  saveRunwayShow: vi.fn(),
  fetchRunwayCapabilities: vi.fn(),
  fetchRunwayDirectory: vi.fn(),
  fetchRunwayShow: vi.fn(),
  fetchRunwayRun: vi.fn(),
  startRunway: vi.fn(),
  archiveRunway: vi.fn(),
  watchRunway: vi.fn(async () => {}),
}));
const liveCapabilities = { enabled: true, workerOnline: true, mode: "live" as const, canEdit: true, capabilities: { llm: true, image: true, video: true, music: true } };
const panelProps = () => ({
  projectId: "project-1",
  run: runwayRunFixture(),
  canEdit: true,
  capabilities: liveCapabilities,
  onRefresh: vi.fn(),
  onRun: vi.fn(),
  onDirty: vi.fn(),
});
const workspaceProps = () => ({
  projectId: "project-1",
  data: studioFixture(),
  canEdit: true,
  onDirty: vi.fn(),
  onSaved: vi.fn(async () => {}),
  beforeChange: vi.fn(async () => true),
});

it("pauses an embedded show's event subscription while hidden and resumes it in place", async () => {
  const props = workspaceProps();
  const before = window.location.href;
  const view = render(<RunwayWorkspace {...props} embedded active={false} />);
  await screen.findByRole("heading", { name: "庭院亚麻秀" });
  expect(watchRunway).not.toHaveBeenCalled();
  view.rerender(<RunwayWorkspace {...props} embedded active />);
  await waitFor(() => expect(watchRunway).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(watchRunway).mock.calls[0]?.[2];
  expect(signal?.aborted).toBe(false);
  view.rerender(<RunwayWorkspace {...props} embedded active={false} />);
  expect(signal?.aborted).toBe(true);
  expect(window.location.href).toBe(before);
});

it("后台停止读取进度，回到标签页时核实遗漏的终态并保留事件游标", async () => {
  let hidden = false;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  try {
    vi.mocked(fetchRunwayRun).mockResolvedValue(runwayRunFixture({ status: "SUCCEEDED", stage: "finished", pendingInput: null, version: 5 }));
    render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);
    await screen.findByRole("heading", { name: "确认出场搭配" });
    await waitFor(() => expect(watchRunway).toHaveBeenCalledTimes(1));
    const first = vi.mocked(watchRunway).mock.calls[0];
    if (!first?.[5]) throw new Error("首次订阅未建立");
    first[5].lastEventId = "42";
    hidden = true;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(first[2].aborted).toBe(true);
    act(() => first[3]());
    expect(fetchRunwayRun).not.toHaveBeenCalled();
    hidden = false;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await screen.findByRole("heading", { name: "成片" });
    const second = vi.mocked(watchRunway).mock.calls[1];
    expect(second?.[5]?.lastEventId).toBe("42");
    await waitFor(() => expect(second?.[2].aborted).toBe(true));
    expect(fetchRunwayRun).toHaveBeenCalledTimes(1);
  } finally {
    visibility.mockRestore();
  }
});

it("查看旧成片时仍检查同场的待确认制作，避免错误提供归档", async () => {
  const older = runwayRunFixture({ id: "old-finished", status: "SUCCEEDED", stage: "finished", pendingInput: null });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [runwayRunFixture(), older] }));
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId={older.id} />);
  await screen.findByRole("heading", { name: "成片" });
  expect(screen.getByRole("button", { name: "编辑下一轮需求" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "查看未结束的制作" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "服装秀菜单" })).toBeNull();
  expect(screen.queryByRole("button", { name: "归档服装秀" })).toBeNull();
});

it("从作品打开时优先回到待确认的制作，即使列表第一条已经完成", async () => {
  const finished = runwayRunFixture({ id: "finished", status: "SUCCEEDED", stage: "finished", pendingInput: null });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [finished, runwayRunFixture()] }));
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" />);
  await screen.findByRole("heading", { name: "确认出场搭配" });
  expect(screen.getByRole("button", { name: "新建服装秀" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "全部服装秀" })).toBeTruthy();
  expect(actOnRunway).not.toHaveBeenCalled();
});

it("能力重新启用时，嵌入面板恢复设计师后来选中的作品", async () => {
  const first = runwayShowFixture({ runs: [] });
  const second = runwayShowFixture({ id: "show-2", title: "溪谷系列", runs: [] });
  vi.mocked(fetchRunwayDirectory).mockResolvedValue({ items: [first, second], nextCursor: null });
  vi.mocked(fetchRunwayShow).mockImplementation(async (_project, id) => id === second.id ? second : first);
  render(<RunwayWorkspace {...workspaceProps()} embedded initialShowId={first.id} />);
  await screen.findByRole("heading", { name: first.title });
  fireEvent.click(screen.getByRole("button", { name: "服装秀菜单" }));
  fireEvent.click(await screen.findByRole("button", { name: second.title }));
  await screen.findByRole("heading", { name: second.title });
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue({ ...liveCapabilities, enabled: false });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await screen.findByRole("heading", { name: "服装秀尚未启用" });
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue(liveCapabilities);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await screen.findByRole("heading", { name: second.title });
  expect(vi.mocked(fetchRunwayShow).mock.lastCall?.[1]).toBe(second.id);
});

it("从旧成片可回到尚未结束的历史模拟记录并主动停止，之后才提供归档", async () => {
  const historic = runwayRunFixture({ modelSnapshot: { mode: "mock" } });
  const finished = runwayRunFixture({ id: "finished", status: "SUCCEEDED", stage: "finished", pendingInput: null });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [historic, finished] }));
  vi.mocked(cancelRunway).mockResolvedValue({ ...historic, status: "CANCELED", pendingInput: null, version: historic.version + 1 });
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId={finished.id} />);
  await screen.findByRole("heading", { name: "成片" });
  fireEvent.click(screen.getByRole("button", { name: "查看未结束的制作" }));
  fireEvent.click(await screen.findByRole("button", { name: "停止未结束的记录" }));
  await waitFor(() => expect(cancelRunway).toHaveBeenCalledWith("project-1", historic, expect.any(String)));
  await waitFor(() => expect(screen.queryByRole("button", { name: "停止未结束的记录" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "服装秀菜单" }));
  expect(screen.getByRole("button", { name: "归档服装秀" })).toBeTruthy();
  expect(actOnRunway).not.toHaveBeenCalled();
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.clearAllMocks();
  vi.mocked(fetchRunwayRun).mockReset().mockResolvedValue(runwayRunFixture());
  vi.mocked(watchRunway)
    .mockReset()
    .mockImplementation(async () => {});
  vi.mocked(actOnRunway).mockResolvedValue(
    runwayRunFixture({ status: "QUEUED" }),
  );
  vi.mocked(forkRunway).mockResolvedValue(
    runwayRunFixture({ id: "run-branch", status: "QUEUED" }),
  );
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue({
    enabled: true,
    workerOnline: true,
    mode: "live",
    canEdit: true,
    capabilities: liveCapabilities.capabilities,
  });
  vi.mocked(fetchRunwayDirectory).mockResolvedValue({ items: [runwayShowFixture()], nextCursor: null });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function deferred<T>() {
  const controls: { resolve?: (value: T) => void; reject?: (cause: Error) => void } = {};
  const promise = new Promise<T>((resolve, reject) => {
    controls.resolve = resolve;
    controls.reject = reject;
  });
  return { promise, resolve: (value: T) => controls.resolve?.(value), reject: (cause: Error) => controls.reject?.(cause) };
}

it("submits stable media identifiers and the current interrupt for pairing", async () => {
  const props = panelProps();
  render(<RunwayRunPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "模特 1 的服装" }));
  fireEvent.click(screen.getByRole("button", { name: "选择图片 2" }));
  fireEvent.click(screen.getByRole("button", { name: /确认选择/ }));
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await waitFor(() => expect(props.onRun).toHaveBeenCalledTimes(1));
  expect(actOnRunway).toHaveBeenCalledWith(
    "project-1",
    "run-1",
    expect.objectContaining({
      kind: "pair",
      expectedVersion: 3,
      interruptId: "interrupt-pair",
      pairings: [
        { modelMediaId: "model-a", clothMediaId: "cloth-b" },
        { modelMediaId: "model-b", clothMediaId: "cloth-b" },
      ],
    }),
  );
});

it("keeps an identical action request key after an uncertain network failure", async () => {
  vi.mocked(actOnRunway).mockRejectedValueOnce(new Error("连接中断"));
  render(<RunwayRunPanel {...panelProps()} />);
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await screen.findByText("连接中断");
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await waitFor(() => expect(actOnRunway).toHaveBeenCalledTimes(2));
  expect(vi.mocked(actOnRunway).mock.calls[0]?.[2].requestKey).toBe(
    vi.mocked(actOnRunway).mock.calls[1]?.[2].requestKey,
  );
});

it("rebuilds pairing choices after an edited candidate replaces its media ID", async () => {
  const props = panelProps();
  const view = render(<RunwayRunPanel {...props} />);
  const replacement = runwayMediaFixture("model-edited", "model");
  const next = runwayRunFixture({
    version: 4,
    media: [...props.run.media, replacement],
    state: {
      mediaByStage: {
        model: [replacement.id, "model-b"],
        cloth: ["cloth-a", "cloth-b"],
      },
    },
    pendingInput: {
      kind: "pair",
      stage: "pairing",
      message: "请重新核对配对",
      mediaIds: [replacement.id, "model-b", "cloth-a", "cloth-b"],
      interruptId: "pair-after-edit",
    },
  });
  view.rerender(<RunwayRunPanel {...props} run={next} />);
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await waitFor(() => expect(actOnRunway).toHaveBeenCalledTimes(1));
  expect(
    vi
      .mocked(actOnRunway)
      .mock.calls[0]?.[2].pairings?.map((pair) => pair.modelMediaId),
  ).toEqual(["model-edited", "model-b"]);
  expect(screen.getByRole("button", { name: "模特 1 的服装" }).textContent).toContain("服装 1");
});

it("retains an image edit instruction after a version conflict", async () => {
  vi.mocked(actOnRunway).mockRejectedValue(new StudioApiError("冲突", 409));
  const media = runwayMediaFixture("storyboard-a", "storyboard");
  const props = panelProps();
  render(
    <RunwayRunPanel
      {...props}
      run={runwayRunFixture({
        stage: "storyboard",
        media: [media],
        state: { mediaByStage: { storyboard: [media.id] } },
        pendingInput: {
          kind: "confirm",
          stage: "storyboard",
          interruptId: "storyboard-review",
          message: "核对分镜",
          mediaIds: [media.id],
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "修改这张图" }));
  fireEvent.change(screen.getByLabelText("图片修改要求"), {
    target: { value: "保留衣服结构，将背景改为庭院" },
  });
  fireEvent.click(screen.getByRole("button", { name: "生成修改版本" }));
  await screen.findByText(
    "制作进度已变化，请重新核对。当前修改要求已保留。",
  );
  expect(
    (screen.getByLabelText("图片修改要求") as HTMLTextAreaElement).value,
  ).toBe("保留衣服结构，将背景改为庭院");
  expect(props.onDirty).toHaveBeenCalledWith(true);
  expect(actOnRunway).toHaveBeenCalledWith(
    "project-1",
    "run-1",
    expect.objectContaining({
      mediaId: media.id,
      interruptId: "storyboard-review",
      instruction: "保留衣服结构，将背景改为庭院",
    }),
  );
});

it("renders historical media for read-only members without mutation controls", () => {
  render(<RunwayRunPanel {...panelProps()} canEdit={false} />);
  expect(screen.queryByRole("button", { name: "确认搭配，开始试衣" })).toBeNull();
  expect(screen.queryByRole("button", { name: "停止制作" })).toBeNull();
  fireEvent.click(screen.getByText("查看模特和服装原图"));
  expect(screen.getAllByRole("link", { name: /下载.*原图/ })).toHaveLength(4);
  expect(actOnRunway).not.toHaveBeenCalled();
});

it("disables new generation while the worker is offline", () => {
  render(<RunwayRunPanel {...panelProps()} capabilities={{ ...liveCapabilities, workerOnline: false }} />);
  expect(
    (
      screen.getByRole("button", {
        name: "确认搭配，开始试衣",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("offers candidate edits during confirmation but not during pairing", () => {
  const props = panelProps();
  const view = render(<RunwayRunPanel {...props} />);
  expect(screen.queryByRole("button", { name: "修改这张图" })).toBeNull();
  const run = runwayRunFixture({
    stage: "prepare",
    pendingInput: {
      kind: "confirm",
      stage: "prepare",
      interruptId: "prepare-review",
      message: "核对候选图片",
      mediaIds: props.run.media.map((media) => media.id),
    },
  });
  view.rerender(<RunwayRunPanel {...props} run={run} />);
  expect(screen.getByRole("heading", { name: "核对素材" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "修改这张图" })).toHaveLength(4);
});

it("retains edit instructions but disables stale review controls after execution starts", () => {
  const props = panelProps();
  const run = runwayRunFixture({
    stage: "prepare",
    pendingInput: {
      kind: "confirm",
      stage: "prepare",
      interruptId: "prepare-review",
      message: "核对候选图片",
      mediaIds: props.run.media.map((media) => media.id),
    },
  });
  const view = render(<RunwayRunPanel {...props} run={run} />);
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "修改这张图",
    })[0] as HTMLButtonElement,
  );
  fireEvent.change(screen.getByLabelText("图片修改要求"), {
    target: { value: "保留结构，调整颜色" },
  });
  view.rerender(
    <RunwayRunPanel
      {...props}
      run={{ ...run, status: "RUNNING", version: 4 }}
    />,
  );
  expect(screen.queryByRole("button", { name: "已核对，继续制作" })).toBeNull();
  expect(
    (screen.getByRole("button", { name: "生成修改版本" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByLabelText("图片修改要求") as HTMLTextAreaElement).value,
  ).toBe("保留结构，调整颜色");
});

it("can keep a silent movie after music failure", async () => {
  const media = {
    ...runwayMediaFixture("silent", "silent_video"),
    mimeType: "video/mp4",
  };
  render(
    <RunwayRunPanel
      {...panelProps()}
      run={runwayRunFixture({
        status: "FAILED",
        stage: "music",
        pendingInput: null,
        media: [media],
        state: { mediaByStage: { silent_video: [media.id] } },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "保留无配乐成片" }));
  await waitFor(() =>
    expect(actOnRunway).toHaveBeenCalledWith(
      "project-1",
      "run-1",
      expect.objectContaining({ kind: "keep_silent", expectedVersion: 3 }),
    ),
  );
});

it("restarts an early show from preparation without offering later stages", async () => {
  const props = panelProps();
  render(<RunwayRunPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "制作记录" }));
  expect(screen.getByText("从历史阶段重新制作")).toBeTruthy();
  expect(screen.queryByLabelText("重新制作的起点")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "从头重新制作" }));
  await waitFor(() => expect(forkRunway).toHaveBeenCalledWith("project-1", props.run, "prepare", expect.any(String), undefined));
});

it("forks only the selected historical storyboard by stable media ID", async () => {
  const first = runwayMediaFixture("storyboard-first", "storyboard");
  const second = runwayMediaFixture("storyboard-second", "storyboard");
  const run = runwayRunFixture({
    status: "SUCCEEDED",
    stage: "finished",
    pendingInput: null,
    media: [first, second],
    state: { mediaByStage: { storyboard: [second.id, first.id] } },
  });
  const props = panelProps();
  render(<RunwayRunPanel {...props} run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "制作记录" }));
  chooseValue("重做范围", second.id);
  fireEvent.click(screen.getByRole("button", { name: "重新制作" }));
  await waitFor(() => expect(props.onRun).toHaveBeenCalledTimes(1));
  expect(forkRunway).toHaveBeenCalledWith(
    "project-1",
    run,
    "storyboard",
    expect.any(String),
    "storyboard-second",
  );
});

it("saves the selected canvas image as a clothing reference without starting a run", async () => {
  const props = workspaceProps();
  const onSavedShow = vi.fn();
  vi.mocked(saveRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [] }));
  render(
    <RunwayDraftEditor
      {...props}
      onPickReference={(kind, pick) => {
        expect(kind).toBe("cloth");
        pick(["asset-front", "asset-front"]);
      }}
      onSavedShow={onSavedShow}
    />,
  );
  fireEvent.change(screen.getByLabelText("秀场需求"), {
    target: { value: "保留褶线夹克，在自然光秀场中走秀" },
  });
  fireEvent.click(screen.getByRole("button", { name: "服装" }));
  expect(screen.getByRole("img").getAttribute("src")).toBe("/images/front.png");
  fireEvent.click(screen.getByRole("button", { name: "保存需求" }));
  await waitFor(() => expect(onSavedShow).toHaveBeenCalledTimes(1));
  expect(saveRunwayShow).toHaveBeenCalledWith(
    "project-1",
    expect.objectContaining({
      draft: expect.objectContaining({
        inputs: [
          { kind: "cloth", sourceType: "asset", sourceId: "asset-front" },
        ],
      }),
    }),
    expect.any(String),
    undefined,
  );
});

it.each([
  { stage: "prepare", label: "确认素材，进入配对" },
  { stage: "tryon", label: "确认试衣，生成分镜" },
  { stage: "storyboard", label: "确认分镜，生成视频" },
] as const)("only submits the current $stage review on explicit confirmation", async ({ stage, label }) => {
  const media = runwayMediaFixture("current-image", stage === "prepare" ? "model" : stage);
  const run = runwayRunFixture({ stage, media: [media], state: { mediaByStage: { [media.kind]: [media.id] } },
    pendingInput: { stage, kind: "confirm", interruptId: stage, message: "", mediaIds: [media.id] } });
  render(<RunwayRunPanel {...panelProps()} run={run} />);
  expect(actOnRunway).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(actOnRunway).toHaveBeenCalledWith("project-1", run.id,
    expect.objectContaining({ kind: "confirm", interruptId: stage, expectedVersion: run.version })));
});

it("a mock configuration allows saving a draft while blocking production", async () => {
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue({ ...liveCapabilities, mode: null, workerOnline: false });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [] }));
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" />);
  await screen.findByText("真实生成尚未启用，可以先保存需求。");
  expect((screen.getByRole("button", { name: "开始制作服装秀" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "保存需求" }) as HTMLButtonElement).disabled).toBe(false);
});

it("reports a disabled feature without requesting or presenting editable projects", async () => {
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue({
    enabled: false,
    workerOnline: false,
    mode: "live",
    canEdit: true,
    capabilities: {},
  });
  render(<RunwayWorkspace {...workspaceProps()} />);
  await screen.findByText("服装秀尚未启用");
  expect(fetchRunwayDirectory).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "保存需求" })).toBeNull();
});

it("replaces the single shared background instead of silently retaining unused references", async () => {
  vi.mocked(saveRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [] }));
  const images = ["asset-front", "asset-back"];
  render(<RunwayDraftEditor {...workspaceProps()} onSavedShow={vi.fn()}
    onPickReference={(kind, pick) => {
      expect(kind).toBe("background");
      const assetId = images.shift();
      if (assetId) pick([assetId]);
    }}
  />);
  fireEvent.change(screen.getByLabelText("秀场需求"), {
    target: { value: "庭院服装秀" },
  });
  fireEvent.click(screen.getByRole("button", { name: "秀场背景" }));
  fireEvent.click(screen.getByRole("button", { name: "秀场背景" }));
  fireEvent.click(screen.getByRole("button", { name: "保存需求" }));
  await waitFor(() => expect(saveRunwayShow).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveRunwayShow).mock.calls[0]?.[1].draft.inputs).toEqual([
    { kind: "background", sourceType: "asset", sourceId: "asset-back" },
  ]);
});

it("loads an older show directly and exposes runs beyond the twenty-row list preview", async () => {
  const runs = Array.from({ length: 21 }, (_, index) =>
    runwayRunFixture({ id: `run-${index + 1}`, showId: "show-old" }),
  );
  vi.mocked(fetchRunwayDirectory).mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(fetchRunwayShow).mockResolvedValue(
    runwayShowFixture({ id: "show-old", runs }),
  );
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-old"
      initialRunId="run-21"
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "制作记录" }));
  const records = screen.getByRole("button", { name: "选择制作记录" });
  expect(records.textContent).toContain("第 1 次");
  fireEvent.click(records);
  expect(screen.getAllByRole("option")).toHaveLength(21);
  expect(screen.getAllByRole("option").filter(option => option.getAttribute("aria-selected") === "true")).toHaveLength(1);
  expect(fetchRunwayShow).toHaveBeenCalledWith(
    "project-1",
    "show-old",
    expect.any(AbortSignal),
  );
});

it("fetches a requested run missing from the detail response and rejects mismatched ownership", async () => {
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [] }));
  vi.mocked(fetchRunwayRun).mockResolvedValue(
    runwayRunFixture({ id: "older-run", showId: "other-show" }),
  );
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="older-run"
    />,
  );
  await screen.findByText("请选择当前服装秀的制作记录。");
  expect(fetchRunwayRun).toHaveBeenCalledWith(
    "project-1",
    "older-run",
    expect.any(AbortSignal),
  );
  expect(screen.queryByLabelText("模特 1 的服装")).toBeNull();
});

it("does not roll back a newer action result when an older refresh resolves later", async () => {
  const refresh = deferred<ReturnType<typeof runwayRunFixture>>();
  vi.mocked(fetchRunwayRun).mockReturnValue(refresh.promise);
  vi.mocked(actOnRunway).mockResolvedValue(
    runwayRunFixture({ status: "QUEUED", version: 4 }),
  );
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="run-1"
    />,
  );
  await screen.findByLabelText("模特 1 的服装");
  act(() => vi.mocked(watchRunway).mock.calls.at(-1)?.[3]());
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await screen.findByRole("heading", { name: "正在准备试衣" });
  await act(async () => refresh.resolve(runwayRunFixture({ version: 3 })));
  expect(screen.getByRole("heading", { name: "正在准备试衣" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "确认搭配，开始试衣" })).toBeNull();
});

it("fetches again when an event arrives during an in-flight refresh", async () => {
  const refresh = deferred<ReturnType<typeof runwayRunFixture>>();
  let change: (() => void) | undefined;
  vi.mocked(watchRunway).mockImplementation(
    async (_projectId, _runId, _signal, onChange) => {
      change = onChange;
    },
  );
  vi.mocked(fetchRunwayRun)
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValue(runwayRunFixture({ status: "RUNNING", version: 5 }));
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="run-1"
    />,
  );
  await screen.findByLabelText("模特 1 的服装");
  await waitFor(() => expect(change).toBeTypeOf("function"));
  act(() => change?.());
  act(() => change?.());
  await act(async () => refresh.resolve(runwayRunFixture()));
  await screen.findByText("正在制作", { exact: true });
  expect(fetchRunwayRun).toHaveBeenCalledTimes(2);
});

it("reads the final movie when its event arrives before an in-flight progress request fails", async () => {
  const refresh = deferred<ReturnType<typeof runwayRunFixture>>();
  const running = runwayRunFixture({ status: "RUNNING", stage: "video", pendingInput: null, version: 4 });
  const movie = { ...runwayMediaFixture("final-movie", "final_video"), mimeType: "video/mp4" };
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [running] }));
  vi.mocked(fetchRunwayRun)
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValue({ ...running, status: "SUCCEEDED", stage: "finished", version: 5,
      media: [movie], state: { mediaByStage: { final_video: [movie.id] } } });
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);
  await screen.findByText("正在制作", { exact: true });
  const change = vi.mocked(watchRunway).mock.calls[0]?.[3];
  act(() => change?.());
  act(() => change?.());
  expect(fetchRunwayRun).toHaveBeenCalledTimes(1);
  await act(async () => refresh.reject(new Error("暂时无法读取进度")));
  expect(await screen.findByRole("button", { name: "下载成片" })).toBeTruthy();
  expect(screen.getByLabelText("服装秀成片").getAttribute("src")).toBe(movie.contentUrl);
  expect(screen.queryByRole("button", { name: "重试连接" })).toBeNull();
  expect(fetchRunwayRun).toHaveBeenCalledTimes(2);
});

it("进度连接没有消息时自动重试，并显示已准备好的素材", async () => {
  vi.useFakeTimers();
  const queued = runwayRunFixture({ status: "QUEUED", stage: "prepare", pendingInput: null, media: [] });
  const ready = runwayRunFixture({
    stage: "prepare",
    version: queued.version + 1,
    pendingInput: {
      kind: "confirm", stage: "prepare", interruptId: "prepare-review",
      message: "核对候选图片", mediaIds: ["model-a", "cloth-a"],
    },
  });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [queued] }));
  vi.mocked(fetchRunwayRun).mockRejectedValueOnce(new Error("进度暂时无法读取。")).mockResolvedValue(ready);

  const view = render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("等待执行", { exact: true })).toBeTruthy();
  expect(watchRunway).toHaveBeenCalledTimes(1);
  expect(fetchRunwayRun).not.toHaveBeenCalled();

  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(screen.getByText("进度暂时无法读取。")).toBeTruthy();

  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(screen.getByRole("heading", { name: "核对素材" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "确认素材，进入配对" })).toBeTruthy();
  expect(screen.queryByText("进度暂时无法读取。")).toBeNull();
  expect(fetchRunwayRun).toHaveBeenCalledTimes(2);

  view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(fetchRunwayRun).toHaveBeenCalledTimes(2);
});

it("素材确认提交后说明正在准备搭配，并在没有实时消息时自动进入搭配", async () => {
  vi.useFakeTimers();
  const reviewing = runwayRunFixture({
    stage: "prepare",
    pendingInput: {
      kind: "confirm", stage: "prepare", interruptId: "prepare-review",
      message: "核对候选图片", mediaIds: ["model-a", "cloth-a"],
    },
  });
  const accepted = { ...reviewing, status: "QUEUED" as const, version: reviewing.version + 1 };
  const pairing = runwayRunFixture({
    version: accepted.version + 1,
    state: { ...reviewing.state, approvedStages: ["prepare"] },
  });
  const submission = deferred<typeof accepted>();
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({ runs: [reviewing] }));
  vi.mocked(actOnRunway).mockReturnValue(submission.promise);
  vi.mocked(fetchRunwayRun).mockResolvedValue(pairing);

  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);
  await act(() => vi.advanceTimersByTimeAsync(3_001));
  expect(fetchRunwayRun).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "确认素材，进入配对" }));
  expect(screen.getByText("正在提交确认…")).toBeTruthy();
  await act(async () => submission.resolve(accepted));
  expect(screen.getByRole("heading", { name: "正在准备搭配" })).toBeTruthy();
  expect(screen.getByText("确认已提交", { exact: true })).toBeTruthy();
  expect(screen.queryByText("等待执行", { exact: true })).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(screen.getByRole("heading", { name: "确认出场搭配" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "确认搭配，开始试衣" })).toBeTruthy();
  expect(fetchRunwayRun).toHaveBeenCalledTimes(1);
  expect(actOnRunway).toHaveBeenCalledTimes(1);
});

it("试衣进度先到达时，迟到的搭配确认回执不会覆盖新阶段", async () => {
  const reviewing = runwayRunFixture();
  const accepted = { ...reviewing, status: "QUEUED" as const, version: reviewing.version + 1 };
  const tryon = runwayRunFixture({ status: "RUNNING", stage: "tryon", pendingInput: null, version: accepted.version + 1 });
  const submission = deferred<typeof accepted>();
  vi.mocked(actOnRunway).mockReturnValue(submission.promise);
  vi.mocked(fetchRunwayRun).mockResolvedValue(tryon);
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);

  fireEvent.click(await screen.findByRole("button", { name: "确认搭配，开始试衣" }));
  expect(screen.getByText("正在提交确认…")).toBeTruthy();
  act(() => vi.mocked(watchRunway).mock.calls.at(-1)?.[3]());
  await screen.findByRole("heading", { name: "试衣核对" });
  expect(screen.queryByText("正在提交确认…")).toBeNull();

  await act(async () => submission.resolve(accepted));
  expect(screen.getByRole("heading", { name: "试衣核对" })).toBeTruthy();
  expect(screen.queryByText("确认已提交", { exact: true })).toBeNull();
});

it("offers an inline reconnect only after progress fails", async () => {
  vi.mocked(fetchRunwayRun).mockRejectedValueOnce(new Error("暂时无法读取进度")).mockResolvedValue(runwayRunFixture());
  render(<RunwayWorkspace {...workspaceProps()} initialShowId="show-1" initialRunId="run-1" />);
  await screen.findByRole("heading", { name: "确认出场搭配" });
  expect(screen.queryByRole("button", { name: "重试连接" })).toBeNull();
  act(() => vi.mocked(watchRunway).mock.calls.at(-1)?.[3]());
  const retry = await screen.findByRole("button", { name: "重试连接" });
  expect(fetchRunwayRun).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole("button", { name: "重试连接" })).toBeNull());
  expect(fetchRunwayRun).toHaveBeenCalledTimes(2);
});

it("shows immutable run inputs separately from the next-run draft", async () => {
  const show = runwayShowFixture();
  show.draft = { ...show.draft, prompt: "下一次运行的新需求" };
  vi.mocked(fetchRunwayShow).mockResolvedValue(show);
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="run-1"
    />,
  );
  await screen.findByLabelText("模特 1 的服装");
  expect(screen.queryByRole("button", { name: "编辑下次需求" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "制作记录" }));
  expect(screen.getByText("清晨庭院中的亚麻服装秀", { exact: true })).toBeTruthy();
  expect(screen.queryByText("下一次运行的新需求", { exact: true })).toBeNull();
});

it("ignores an old action completion after switching shows and editing another draft", async () => {
  const pending = deferred<ReturnType<typeof runwayRunFixture>>();
  const second = runwayShowFixture({
    id: "show-2",
    title: "溪谷服装秀",
    runs: [],
  });
  vi.mocked(fetchRunwayDirectory).mockResolvedValue({ items: [runwayShowFixture(), second], nextCursor: null });
  vi.mocked(fetchRunwayShow).mockImplementation(async (_projectId, id) =>
    id === second.id ? second : runwayShowFixture(),
  );
  vi.mocked(actOnRunway).mockReturnValue(pending.promise);
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="run-1"
    />,
  );
  await screen.findByLabelText("模特 1 的服装");
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  fireEvent.click(screen.getByRole("button", { name: "服装秀菜单" }));
  fireEvent.click(screen.getByRole("button", { name: "溪谷服装秀" }));
  await screen.findByRole("heading", { name: "溪谷服装秀" });
  fireEvent.change(screen.getByLabelText("秀场需求"), {
    target: { value: "保留第二份未保存草稿" },
  });
  await act(async () =>
    pending.resolve(runwayRunFixture({ status: "QUEUED", version: 4 })),
  );
  expect(screen.getByRole("heading", { name: "溪谷服装秀" })).toBeTruthy();
  expect((screen.getByLabelText("秀场需求") as HTMLTextAreaElement).value).toBe(
    "保留第二份未保存草稿",
  );
});

it("keeps the chosen garments when the original images or history are inspected", async () => {
  const props = panelProps();
  render(<RunwayRunPanel {...props} />);
  const included = screen.getByRole("checkbox", { name: "模特 1 出场" });
  fireEvent.click(included);
  fireEvent.click(screen.getByRole("button", { name: "模特 1 的服装" }));
  fireEvent.click(screen.getByRole("button", { name: "选择图片 2" }));
  fireEvent.click(screen.getByRole("button", { name: /确认选择/ }));
  expect((included as HTMLInputElement).checked).toBe(false);
  const second = screen.getByRole("checkbox", { name: "模特 2 出场" });
  fireEvent.click(second);
  expect((screen.getByRole("button", { name: "确认搭配，开始试衣" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(second);
  fireEvent.click(screen.getByText("查看模特和服装原图"));
  expect(screen.getByRole("link", { name: "查看模特 1的原图" }).getAttribute("href")).toContain("model-a");
  expect(screen.getByRole("link", { name: "下载服装 1的原图" }).getAttribute("href")).toContain("download=1");
  fireEvent.click(screen.getByText("查看模特和服装原图"));
  fireEvent.click(screen.getByRole("button", { name: "制作记录" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect((included as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "确认搭配，开始试衣" }));
  await waitFor(() => expect(actOnRunway).toHaveBeenCalledWith("project-1", "run-1",
    expect.objectContaining({ pairings: [{ modelMediaId: "model-b", clothMediaId: "cloth-b" }] })));
});

it.each([
  { historical: "mock", current: "live" as const, badges: 1 },
  { historical: "live", current: "mock" as const, badges: 0 },
])("labels a $historical run by its original mode on a $current service", async ({ historical, current, badges }) => {
  vi.mocked(fetchRunwayCapabilities).mockResolvedValue({
    enabled: true, canEdit: true, workerOnline: true, mode: current,
    capabilities: { image: true, video: true, music: true },
  });
  vi.mocked(fetchRunwayShow).mockResolvedValue(runwayShowFixture({
    runs: [runwayRunFixture({ modelSnapshot: { mode: historical } })],
  }));
  render(
    <RunwayWorkspace
      {...workspaceProps()}
      initialShowId="show-1"
      initialRunId="run-1"
    />,
  );
  await screen.findByRole("heading", { name: "庭院亚麻秀" });
  expect(screen.queryAllByText("这是一条历史模拟记录。")).toHaveLength(badges);
  expect(screen.getByRole("button", { name: "制作记录" })).toBeTruthy();
  if (historical === "live") {
    expect((screen.getByRole("button", { name: "确认搭配，开始试衣" }) as HTMLButtonElement).disabled).toBe(true);
  } else {
    expect(screen.queryByLabelText("模特 1 的服装")).toBeNull();
  }
});
