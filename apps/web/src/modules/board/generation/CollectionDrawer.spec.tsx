// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushWorkspaceDrafts } from "../../../components/drafts/draft-repository";
import { CollectionDrawer } from "./CollectionDrawer";
import { CollectionApiError, createCollectionLook, fetchCollection, fetchCollectionConsistency, retryCollectionLookAnalysis,
  updateCollectionDna, retryCollectionDna } from "./collection-api";
import type { CollectionDetail, CollectionDna, CollectionLook } from "./collection-types";

vi.mock("./collection-api", async original => ({
  ...await original<typeof import("./collection-api")>(), createCollectionLook: vi.fn(), retryCollectionLookAnalysis: vi.fn(),
  fetchCollection: vi.fn(), fetchCollectionConsistency: vi.fn(), updateCollectionDna: vi.fn(), retryCollectionDna: vi.fn(),
}));
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: null }) }));
vi.mock("./export-api", async importOriginal => ({
  ...await importOriginal<typeof import("./export-api")>(),
  fetchExportCapabilities: async () => ({ downloadLinkHours: 24 }),
}));

const original: CollectionDna = {
  extractionStatus: "ready", fabrics: ["亚麻"], locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false },
  moodWords: [], palette: [], referenceFileIds: [], signatureDetails: [], silhouettes: [], updatedAt: "",
};
const save = vi.mocked(updateCollectionDna);
const retry = vi.mocked(retryCollectionDna);
const conflict = () => Object.assign(new Error("系列已更新"), { code: "COLLECTION_DNA_VERSION_CONFLICT", status: 409 });
const version1 = "2026-11-24T02:00:00.000Z";
const version2 = "2026-11-24T02:00:01.000Z";
function versions(peer: Partial<CollectionDna>) {
  const response = { id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "", sourceGarmentType: null,
    hero: { assetId: "hero", thumbnailUrl: null, url: "/hero.png" } };
  vi.mocked(fetchCollection).mockResolvedValueOnce({ ...response, dna: { ...original, updatedAt: version1 } })
    .mockResolvedValue({ ...response, dna: { ...original, ...peer, updatedAt: version2 } });
}

it.each(["写入", "版本核对"] as const)("导出前的%s超时保留草稿，确认保存后才创建 PDF", async phase => {
  versions({ moodWords: ["现代"] });
  const input = await openEditor();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const untilAborted = <T,>(signal?: AbortSignal) => new Promise<T>((_, reject) => {
    if (!signal) throw new Error("保存请求缺少截止时间");
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  if (phase === "写入") {
    timeout.mockReturnValueOnce(deadline.signal);
    save.mockImplementationOnce((_id, _body, signal) => untilAborted(signal));
  } else {
    timeout.mockReturnValueOnce(new AbortController().signal).mockReturnValueOnce(deadline.signal);
    save.mockRejectedValueOnce(conflict());
    vi.mocked(fetchCollection).mockImplementationOnce((_id, signal) => untilAborted(signal));
  }
  const create = vi.fn(async () => Response.json({ id: "current-file", status: "succeeded", format: "pdf",
    aspect: "original", quality: "standard", createdAt: version2, fileName: "本页系列.pdf" }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", create);
  try {
    fireEvent.change(input, { target: { value: "绉纱" } });
    fireEvent.click(screen.getByRole("button", { name: "导出 PDF" }));
    const submit = await screen.findByRole("button", { name: "开始导出" });
    await vi.waitFor(() => expect(submit).toHaveProperty("disabled", false));
    await act(async () => fireEvent.click(submit));
    expect(save).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(20_000);
    expect(screen.getByText("正在确认系列资料，保存后提交导出。")).toBeTruthy();
    expect(screen.queryByText("关闭窗口后任务会继续，可重新打开查看结果。")).toBeNull();
    await act(async () => deadline.abort(new DOMException("timed out", "TimeoutError")));
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("系列资料保存状态仍待确认");
    expect(input).toHaveProperty("value", "绉纱");
    // A conflicting write has to be read back and rebased before the PDF is submitted.
    save.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ ...original, fabrics: ["绉纱"], moodWords: ["现代"],
      updatedAt: "2026-11-24T02:00:02.000Z" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "开始导出" })));
    expect(save.mock.lastCall?.[1]).toMatchObject({ expectedUpdatedAt: version2, fabrics: ["绉纱"], moodWords: ["现代"] });
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "下载 PDF" })).toBeTruthy();
  } finally { timeout.mockRestore(); vi.unstubAllGlobals(); }
});

beforeEach(() => {
  vi.mocked(fetchCollection).mockResolvedValue({
    id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "", sourceGarmentType: null,
    dna: original, hero: { assetId: "hero", thumbnailUrl: null, url: "" },
  });
  vi.mocked(fetchCollectionConsistency).mockResolvedValue({ looks: [], referenceLabel: "参考相似度" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

async function openEditor() {
  render(<CollectionDrawer collectionId="series" embedded onClose={() => undefined} />);
  return screen.findByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
}

it.each([
  [Array.from({ length: 13 }, (_, index) => `面料${index + 1}`).join("，"), "最多 12 项"],
  ["绒".repeat(65), "最多 64 个字符"],
])("保留超限面料并在修正后才保存 (%#)", async (invalid, message) => {
  const input = await openEditor();
  fireEvent.change(input, { target: { value: invalid } });
  await act(async () => { await expect(flushWorkspaceDrafts()).rejects.toThrow(message); });
  expect(input).toHaveProperty("value", invalid);
  expect(save).not.toHaveBeenCalled();
  save.mockResolvedValue({ ...original, fabrics: ["真丝"] });
  fireEvent.change(input, { target: { value: "真丝" } });
  await act(() => flushWorkspaceDrafts());
  expect(save.mock.calls.map(([, patch]) => patch.fabrics)).toEqual([["真丝"]]);
  expect(screen.getByText("已保存")).toBeTruthy();
});

it("失败提取的手工修改不被显式重试返回的 running 状态覆盖", async () => {
  const response = {
    id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "",
    sourceGarmentType: null, hero: { assetId: "hero", thumbnailUrl: null, url: "" },
    dna: { ...original, extractionStatus: "failed" as const, extractionRetryable: true, updatedAt: version1 },
  };
  vi.mocked(fetchCollection).mockResolvedValue(response);
  retry.mockResolvedValue({ ...response.dna, extractionStatus: "running", extractionRetryable: false, updatedAt: version2 });
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "手工确认的面料" } });
  fireEvent.click(screen.getByRole("button", { name: "重试提取" }));
  await act(async () => undefined);
  expect(retry).toHaveBeenCalledWith("series", version1);
  expect(input).toHaveProperty("value", "手工确认的面料");
  expect(screen.getByText("正在整理核心款的设计方向。当前已保存资料可以继续编辑。")).toBeTruthy();
});

it("提取失败但不可重试时仍显示安全出口，不出现重试按钮", async () => {
  const response = {
    id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "",
    sourceGarmentType: null, hero: { assetId: "hero", thumbnailUrl: null, url: "" },
    dna: { ...original, extractionStatus: "failed" as const, extractionRetryable: false, updatedAt: version1 },
  };
  vi.mocked(fetchCollection).mockResolvedValue(response);
  await openEditor();
  expect(screen.queryByRole("button", { name: "重试提取" })).toBeNull();
  expect(screen.getByText("自动提取未完成，请填写系列要点。", { exact: false })).toBeTruthy();
});

function detailWith(dna: Partial<CollectionDna>): CollectionDetail {
  return { id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "",
    sourceGarmentType: null, hero: { assetId: "hero", thumbnailUrl: null, url: "" },
    dna: { ...original, updatedAt: version1, ...dna } };
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const failedLook: CollectionLook = {
  assetId: "look", analysisStatus: "failed", analysisUpdatedAt: version1, similarityScore: 0,
  isHero: false, ordinal: 2, garmentType: { code: "coat", label: "大衣" },
  slotKey: "original-slot", thumbnailUrl: null, url: "/original-look.png", variationAxis: "garmentType", warningIgnored: true,
};
const lookSummary = (...looks: CollectionLook[]) => ({ looks, referenceLabel: "参考相似度" as const });
const lookProps = { collectionId: "series", embedded: true, initialTab: "looks" as const, onClose: vi.fn() };
const retryAnalysis = vi.mocked(retryCollectionLookAnalysis);

it("设计方向与系列扩展共用一份核心款和当前色板，切换不重复请求或提交资料", async () => {
  const initialDetail = {
    ...detailWith({ palette: [{ hex: "#31536c", name: "雾蓝" }, { hex: "#ece0d0", name: "米色" }] }),
    hero: { assetId: "hero", url: "/coat.png", thumbnailUrl: "/coat-thumb.png" },
  };
  render(<CollectionDrawer collectionId="series" embedded initialDetail={initialDetail} onClose={vi.fn()} />);
  const reference = await screen.findByRole("region", { name: "系列参考" });
  const hero = within(reference).getByRole("img", { name: "系列核心款" });
  expect(hero.getAttribute("src")).toBe("/coat-thumb.png");
  const colors = within(reference).getByRole("list", { name: "系列用色" });
  expect(within(colors).getAllByRole("listitem").map(item => item.getAttribute("aria-label"))).toEqual([
    "雾蓝 #31536C", "米色 #ECE0D0",
  ]);
  fireEvent.click(screen.getByRole("tab", { name: "系列扩展" }));
  await screen.findByRole("heading", { name: "还没有扩展款" });
  expect(within(reference).getByRole("img", { name: "系列核心款" })).toBe(hero);
  expect(within(reference).queryByRole("heading", { name: "核心款类型" })).toBeNull();
  expect(screen.getByRole("list", { name: "系列用色" })).toBe(colors);
  fireEvent.click(screen.getByRole("tab", { name: "设计方向" }));
  expect(within(reference).getByRole("heading", { name: "核心款类型" })).toBeTruthy();
  expect(fetchCollection).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("核心款加载失败可就地重试，只读系列的空态不引导用户发起生成", async () => {
  const initialDetail = {
    ...detailWith({}),
    hero: { assetId: "hero", url: "/coat.png", thumbnailUrl: null },
  };
  render(<CollectionDrawer {...lookProps} canEdit={false} initialDetail={initialDetail} />);
  const hero = await screen.findByRole("img", { name: "系列核心款" });
  fireEvent.error(hero);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重试预览" })));
  expect(screen.getByRole("img", { name: "系列核心款" }).getAttribute("src")).toBe("/coat.png");
  expect(await screen.findByText(/当前系列为只读/)).toBeTruthy();
  expect(screen.queryByText(/选择服装类型后点击/)).toBeNull();
  expect(createCollectionLook).not.toHaveBeenCalled();
});

it("原款重新分析只提交一次，旧摘要不能撤销已受理的状态，最终更新分数", async () => {
  vi.useFakeTimers();
  const pending = { ...failedLook, analysisStatus: "pending" as const, analysisUpdatedAt: version2 };
  const ready = { ...pending, analysisStatus: "ready" as const, similarityScore: 0.61, analysisUpdatedAt: "2026-11-24T02:00:02.000Z" };
  const other = { ...failedLook, assetId: "jacket", garmentType: { code: "jacket" as const, label: "夹克" } };
  const read = vi.mocked(fetchCollectionConsistency);
  read.mockResolvedValueOnce(lookSummary(failedLook, other)).mockResolvedValueOnce(lookSummary(failedLook, other))
    .mockResolvedValue(lookSummary(ready, other));
  let finish!: (value: CollectionLook) => void;
  retryAnalysis.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<CollectionDrawer {...lookProps} />);
  await advance(20);
  await advance(1);
  const [coat, jacket] = screen.getAllByRole("article");
  if (!coat || !jacket) throw new Error("缺少测试款图");
  const button = within(coat).getByRole("button", { name: "重新分析" });
  act(() => { button.click(); button.click(); });
  expect(retryAnalysis).toHaveBeenCalledTimes(1);
  expect(retryAnalysis).toHaveBeenCalledWith("series", "look", version1, expect.any(AbortSignal));
  expect(within(jacket).getByRole("button", { name: "重新分析" })).toHaveProperty("disabled", false);
  expect(screen.getByRole("button", { name: "生成" })).toHaveProperty("disabled", false);
  await act(async () => finish({ ...pending, url: "/unrelated-receipt-image.png" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(within(coat).getByText("参考相似度待分析")).toBeTruthy();
  expect(within(coat).getByText("上次最低参考相似度 0.00")).toBeTruthy();
  expect(within(coat).getByRole("img").getAttribute("src")).toBe("/original-look.png");
  await advance(3000);
  expect(within(coat).getByText("最低参考相似度 0.61")).toBeTruthy();
  await advance(9000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(createCollectionLook).not.toHaveBeenCalled();
});

it("回执与核对读取均中断时只能重新读取，确认款式仍失败后才能按当前版本再次提交", async () => {
  vi.useFakeTimers();
  const updated = { ...failedLook, analysisUpdatedAt: version2 };
  const read = vi.mocked(fetchCollectionConsistency);
  read.mockResolvedValueOnce(lookSummary(failedLook)).mockRejectedValueOnce(new Error("离线"))
    .mockResolvedValueOnce(lookSummary({ ...failedLook, analysisUpdatedAt: "2026-11-24T01:59:59.999Z" }))
    .mockResolvedValue(lookSummary(updated));
  retryAnalysis.mockRejectedValueOnce(new TypeError("回执中断"))
    .mockResolvedValueOnce({ ...updated, analysisStatus: "ready", similarityScore: 0.73 });
  render(<CollectionDrawer {...lookProps} />);
  await advance(20);
  await advance(1);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重新分析" })));
  expect(screen.queryByRole("button", { name: "重新分析" })).toBeNull();
  expect(screen.getByText("暂时无法确认分析状态，请恢复连接后重新读取。")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  await advance(30_000);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重新读取状态" })));
  expect(read).toHaveBeenCalledTimes(3);
  expect(retryAnalysis).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "重新分析" })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重新读取状态" })));
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.getByText("已核对最新状态，这款仍需重新分析。")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重新分析" })));
  expect(retryAnalysis.mock.calls.map(call => call[2])).toEqual([version1, version2]);
  expect(screen.getByText("最低参考相似度 0.73")).toBeTruthy();
  expect(createCollectionLook).not.toHaveBeenCalled();
});

it("另一窗口重试后仍失败时，只在原款提示新状态，下一次点击才用新版本提交", async () => {
  vi.useFakeTimers();
  const newer = { ...failedLook, analysisUpdatedAt: version2 };
  const other = { ...failedLook, assetId: "other", garmentType: { code: "shirt" as const, label: "衬衫" } };
  vi.mocked(fetchCollectionConsistency).mockResolvedValue(lookSummary(failedLook, other));
  retryAnalysis.mockResolvedValueOnce(newer).mockResolvedValueOnce({
    ...newer, analysisStatus: "ready", analysisUpdatedAt: "2026-11-24T02:00:02.000Z", similarityScore: 0.66,
  });
  render(<CollectionDrawer {...lookProps} />);
  await advance(20);
  await advance(1);
  const [coat, shirt] = screen.getAllByRole("article");
  if (!coat || !shirt) throw new Error("缺少测试款图");
  await act(async () => fireEvent.click(within(coat).getByRole("button", { name: "重新分析" })));
  expect(within(coat).getByText("已核对最新状态，这款仍需重新分析。")).toBeTruthy();
  expect(within(shirt).queryByText("已核对最新状态，这款仍需重新分析。")).toBeNull();
  await advance(30_000);
  expect(retryAnalysis.mock.calls.map(call => [call[1], call[2]])).toEqual([["look", version1]]);
  await act(async () => fireEvent.click(within(coat).getByRole("button", { name: "重新分析" })));
  expect(retryAnalysis.mock.calls.map(call => [call[1], call[2]])).toEqual([["look", version1], ["look", version2]]);
  expect(within(coat).getByText("最低参考相似度 0.66")).toBeTruthy();
  expect(within(shirt).getByRole("button", { name: "重新分析" })).toBeTruthy();
});

it("归档、核心款与缺少版本的旧款均无重试操作，提交时遇到归档明确提示", async () => {
  vi.useFakeTimers();
  const legacy = { ...failedLook };
  delete legacy.analysisUpdatedAt;
  const read = vi.mocked(fetchCollectionConsistency);
  read.mockResolvedValue(lookSummary({ ...failedLook, isHero: true, assetId: "hero" }, { ...legacy, assetId: "legacy" }, failedLook));
  const view = render(<CollectionDrawer {...lookProps} canEdit={false} />);
  await advance(20);
  await advance(1);
  expect(screen.queryByRole("button", { name: "重新分析" })).toBeNull();
  view.rerender(<CollectionDrawer {...lookProps} canEdit />);
  const button = screen.getByRole("button", { name: "重新分析" });
  retryAnalysis.mockRejectedValueOnce(new CollectionApiError("项目已归档", "PROJECT_ARCHIVED", 403));
  await act(async () => fireEvent.click(button));
  expect(screen.getByText("项目已归档")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新分析" })).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it("请求和随后的核对均超时后可恢复读取，服务端已完成时不再提交", async () => {
  vi.useFakeTimers();
  const submitDeadline = new AbortController(), readDeadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(submitDeadline.signal).mockReturnValueOnce(readDeadline.signal);
  function untilAborted(signal?: AbortSignal): Promise<never> {
    if (!signal) throw new Error("缺少终止信号");
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }
  try {
    retryAnalysis.mockImplementationOnce((_id, _asset, _version, signal) => untilAborted(signal));
    const read = vi.mocked(fetchCollectionConsistency);
    read.mockResolvedValueOnce(lookSummary(failedLook)).mockImplementationOnce((_id, signal) => untilAborted(signal))
      .mockResolvedValue(lookSummary({ ...failedLook, analysisStatus: "ready", analysisUpdatedAt: version2, similarityScore: 0.72 }));
    render(<CollectionDrawer {...lookProps} />);
    await advance(20);
    await advance(1);
    fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
    await act(async () => submitDeadline.abort());
    expect(screen.getByRole("button", { name: "核对中" })).toHaveProperty("disabled", true);
    await act(async () => readDeadline.abort());
    expect(timeout.mock.calls).toEqual([[20_000], [20_000]]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "重新读取状态" })));
    expect(screen.getByText("最低参考相似度 0.72")).toBeTruthy();
    expect(retryAnalysis).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    timeout.mockRestore();
  }
});

it("离开系列后中止在途重试，迟到回执不会更新新系列的同编号款式", async () => {
  vi.useFakeTimers();
  const read = vi.mocked(fetchCollectionConsistency);
  read.mockResolvedValue(lookSummary(failedLook));
  let finish!: (look: CollectionLook) => void;
  retryAnalysis.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(<CollectionDrawer {...lookProps} />);
  await advance(20);
  await advance(1);
  fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
  const signal = retryAnalysis.mock.calls[0]?.[3];
  view.rerender(<CollectionDrawer {...lookProps} collectionId="new-series" initialDetail={{ ...detailWith({}), id: "new-series" }} />);
  await advance(20);
  await advance(1);
  expect(signal?.aborted).toBe(true);
  await act(async () => finish({ ...failedLook, analysisStatus: "ready", similarityScore: 0.91, analysisUpdatedAt: version2 }));
  expect(screen.queryByText("最低参考相似度 0.91")).toBeNull();
  expect(screen.getByRole("button", { name: "重新分析" })).toBeTruthy();
  expect(read.mock.calls.map(call => call[0])).toEqual(["series", "new-series"]);
});

it("提交后离开页签再返回，在取得新摘要前不能按缓存的失败状态再次提交", async () => {
  vi.useFakeTimers();
  const read = vi.mocked(fetchCollectionConsistency);
  const ready = lookSummary({ ...failedLook, analysisStatus: "ready", analysisUpdatedAt: version2, similarityScore: 0.53 });
  let finishRead!: (value: typeof ready) => void;
  read.mockResolvedValueOnce(lookSummary(failedLook)).mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  let finishPost!: (value: CollectionLook) => void;
  retryAnalysis.mockImplementationOnce(() => new Promise(resolve => { finishPost = resolve; }));
  render(<CollectionDrawer {...lookProps} />);
  await advance(20);
  await advance(1);
  fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
  fireEvent.click(screen.getByRole("tab", { name: "设计方向" }));
  expect(retryAnalysis.mock.calls[0]?.[3].aborted).toBe(true);
  fireEvent.click(screen.getByRole("tab", { name: "系列扩展" }));
  await advance(1);
  expect(screen.queryByRole("button", { name: "重新分析" })).toBeNull();
  expect(screen.getByRole("img", { name: "大衣" })).toBeTruthy();
  await act(async () => { finishPost(failedLook); finishRead(ready); });
  expect(screen.getByText("最低参考相似度 0.53")).toBeTruthy();
  expect(retryAnalysis).toHaveBeenCalledTimes(1);
});

it("进入系列扩展后才读取，等待中的款式自动更新，切换时忽略迟到结果，完成后停止轮询", async () => {
  vi.useFakeTimers();
  const read = vi.mocked(fetchCollectionConsistency);
  const look: CollectionLook = {
    analysisStatus: "pending", assetId: "look", garmentType: null, isHero: false, ordinal: 2,
    similarityScore: null, slotKey: null, thumbnailUrl: null, url: "/look", variationAxis: null, warningIgnored: false,
  };
  const pending = { looks: [look], referenceLabel: "参考相似度" as const };
  const ready = { ...pending, looks: [{ ...look, analysisStatus: "ready" as const, similarityScore: 0.5 }] };
  let finish!: (value: typeof ready) => void;
  read.mockResolvedValueOnce(pending).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("款式列表暂时无法读取")).mockResolvedValue(ready);
  render(<CollectionDrawer collectionId="series" embedded canEdit={false} onClose={vi.fn()} />);
  await advance(20);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "系列扩展" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByText("参考相似度待分析")).toBeTruthy();
  await advance(3000);
  const inFlight = read.mock.calls[1]?.[1];
  expect(inFlight?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "设计方向" }));
  expect(inFlight?.aborted).toBe(true);
  await act(async () => finish(ready));
  await advance(12000);
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("tab", { name: "系列扩展" }));
  await advance(1);
  expect(screen.getByRole("alert").textContent).toContain("款式列表暂时无法读取");
  expect(screen.getByText("参考相似度待分析")).toBeTruthy();
  expect(screen.queryByText("最低参考相似度 0.50")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取系列状态" }));
  await advance(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("最低参考相似度 0.50")).toBeTruthy();
  await advance(30000);
  expect(read).toHaveBeenCalledTimes(4);
});

it("系列只有核心款时读取一次，即使核心款仍在等待分析也不持续轮询", async () => {
  vi.useFakeTimers();
  const read = vi.mocked(fetchCollectionConsistency);
  read.mockResolvedValue({ referenceLabel: "参考相似度", looks: [{ assetId: "hero", analysisStatus: "pending",
    garmentType: null, isHero: true, ordinal: 1, similarityScore: null, slotKey: null, thumbnailUrl: null,
    url: "/hero", variationAxis: null, warningIgnored: false }] });
  render(<CollectionDrawer collectionId="series" embedded initialTab="looks" onClose={vi.fn()} />);
  await advance(20);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(30000);
  expect(read).toHaveBeenCalledTimes(1);
});

it("进入导出时取消在途读取，返回可见设计方向时恢复，切换页签或工作区后停止", async () => {
  vi.useFakeTimers();
  const running = detailWith({ extractionStatus: "running" });
  const ready = detailWith({ extractionStatus: "ready", fabrics: ["过期结果"], updatedAt: version2 });
  const read = vi.mocked(fetchCollection);
  let finish!: (value: CollectionDetail) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(running);
  const props = { collectionId: "series", embedded: true, onClose: vi.fn(), initialDetail: running };
  const view = render(<CollectionDrawer {...props} />);
  await advance(20);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(1);
  const inFlight = read.mock.calls[0]?.[1];
  expect(inFlight?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "导出 PDF" }));
  expect(inFlight?.aborted).toBe(true);
  await act(async () => finish(ready));
  await advance(12000);
  expect(read).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "返回工作区" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" })).toHaveProperty("value", "亚麻");
  fireEvent.click(screen.getByRole("tab", { name: "系列扩展" }));
  await advance(12000);
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("tab", { name: "设计方向" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(3);
  view.rerender(<CollectionDrawer {...props} active={false} />);
  await advance(12000);
  expect(read).toHaveBeenCalledTimes(3);
  view.rerender(<CollectionDrawer {...props} />);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(4);
});

it("提取重试回执丢失后可单次重新读取，读取失败时保留入口，下一次提交使用新版本", async () => {
  vi.useFakeTimers();
  const failed = detailWith({ extractionStatus: "failed", extractionRetryable: true });
  const read = vi.mocked(fetchCollection);
  read.mockRejectedValueOnce(new Error("读取状态失败")).mockResolvedValueOnce({ ...failed, dna: { ...failed.dna, updatedAt: version2 } });
  retry.mockRejectedValueOnce(new Error("提取回执丢失")).mockResolvedValueOnce({ ...failed.dna, updatedAt: version2 });
  render(<CollectionDrawer collectionId="series" embedded onClose={vi.fn()} initialDetail={failed} />);
  await advance(20);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重试提取" })));
  expect(retry).toHaveBeenCalledWith("series", version1);
  expect(screen.getByRole("alert").textContent).toContain("提取回执丢失");
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("读取状态失败");
  await advance(30000);
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  await advance(30000);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "重试提取" })));
  expect(retry.mock.calls).toEqual([["series", version1], ["series", version2]]);
});

it("尚未确认且不可重试时隐藏提取按钮，同步失败只提示一次，只读用户可重新读取", async () => {
  vi.useFakeTimers();
  const pending = detailWith({ extractionStatus: "unconfirmed", extractionRetryable: false });
  const read = vi.mocked(fetchCollection);
  read.mockRejectedValueOnce(new Error("状态读取中断")).mockResolvedValueOnce(detailWith({ extractionStatus: "ready", updatedAt: version2 }));
  const props = { collectionId: "series", embedded: true, onClose: vi.fn(), initialDetail: pending };
  const view = render(<CollectionDrawer {...props} />);
  await advance(20);
  await advance(1);
  expect(screen.queryByRole("button", { name: "核对后重试提取" })).toBeNull();
  expect(screen.getAllByText("状态读取中断")).toHaveLength(1);
  view.rerender(<CollectionDrawer {...props} canEdit={false} />);
  const readAgain = screen.getByRole("button", { name: "重试读取" }) as HTMLButtonElement;
  expect(readAgain.matches(":disabled")).toBe(false);
  fireEvent.click(readAgain);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("状态读取中断")).toBeNull();
  expect(screen.queryByText("上次提取结果尚未确认。当前手工修改已保留。")).toBeNull();
  await advance(30000);
  expect(read).toHaveBeenCalledTimes(2);
});

it("面料自动保存与另一窗口的取色同时发生时合并两者，并改用已读取的新版本", async () => {
  const palette = [{ hex: "#7B554C", name: "绒面棕" }];
  versions({ palette });
  save.mockRejectedValueOnce(conflict()).mockResolvedValue({ ...original, palette, fabrics: ["丝绒"], updatedAt: version2 });
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "丝绒" } });
  await act(() => flushWorkspaceDrafts());
  expect(save.mock.calls.map(([, body]) => [body.expectedUpdatedAt, body.palette, body.fabrics])).toEqual([
    [version1, [], ["丝绒"]], [version2, palette, ["丝绒"]],
  ]);
  expect(screen.getByRole("textbox", { name: "颜色 1 名称" })).toHaveProperty("value", "绒面棕");
});

it("另一窗口持续更新时自动合并最多重试一次，保留输入供显式重试", async () => {
  versions({});
  const input = await openEditor();
  const first = await vi.mocked(fetchCollection).mock.results[0]?.value;
  if (!first) throw new Error("缺少初始系列");
  let revision = Date.parse(version1);
  vi.mocked(fetchCollection).mockImplementation(async () => ({
    ...first, dna: { ...original, moodWords: ["轻盈"], updatedAt: new Date(++revision).toISOString() },
  }));
  save.mockRejectedValue(conflict());
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value: "绵绸" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(save).toHaveBeenCalledTimes(2);
    expect(input).toHaveProperty("value", "绵绸");
    save.mockResolvedValueOnce({ ...original, fabrics: ["绵绸"], moodWords: ["轻盈"], updatedAt: new Date(++revision).toISOString() });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重试保存" })); });
    expect(save).toHaveBeenCalledTimes(3);
    expect(screen.getByText("已保存")).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("丢回执后撤回的面料输入，在核实原提交已落地后仍以本页最新值保存", async () => {
  versions({ fabrics: ["雪纺"] });
  save.mockRejectedValueOnce(new TypeError("响应中断")).mockRejectedValueOnce(conflict())
    .mockResolvedValueOnce({ ...original, updatedAt: "2026-11-24T02:00:02.000Z" });
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "雪纺" } });
  await act(async () => { await expect(flushWorkspaceDrafts()).rejects.toThrow("响应中断"); });
  fireEvent.change(input, { target: { value: "亚麻" } });
  await act(() => flushWorkspaceDrafts());
  expect(save.mock.calls.map(([, body]) => [body.expectedUpdatedAt, body.fabrics])).toEqual([
    [version1, ["雪纺"]], [version1, ["亚麻"]], [version2, ["亚麻"]],
  ]);
});

it("两次回执不明仍保留先前已经受理的改动及设计师后来的撤回", async () => {
  versions({ fabrics: ["羊毛"] });
  save.mockRejectedValueOnce(new TypeError("回执丢失")).mockRejectedValueOnce(new TypeError("网络未恢复"))
    .mockRejectedValueOnce(conflict()).mockResolvedValue({ ...original, updatedAt: "2026-11-24T02:00:02.000Z" });
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "羊毛" } });
  await act(async () => { await expect(flushWorkspaceDrafts()).rejects.toThrow("回执丢失"); });
  fireEvent.change(input, { target: { value: "亚麻" } });
  await act(async () => { await expect(flushWorkspaceDrafts()).rejects.toThrow("网络未恢复"); });
  await act(() => flushWorkspaceDrafts());
  expect(save.mock.lastCall?.[1]).toMatchObject({ expectedUpdatedAt: version2, fabrics: ["亚麻"] });
  expect(input).toHaveProperty("value", "亚麻");
});

it("待保存的系列转为只读后仍保留输入，主动放弃前离开检查不能通过", async () => {
  const onClose = vi.fn();
  const view = render(<CollectionDrawer collectionId="series" embedded onClose={onClose} />);
  const input = await screen.findByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
  fireEvent.change(input, { target: { value: "未提交的绒面" } });
  view.rerender(<CollectionDrawer collectionId="series" embedded canEdit={false} onClose={onClose} />);
  await act(async () => { await expect(flushWorkspaceDrafts()).rejects.toThrow("只读"); });
  expect(input).toHaveProperty("value", "未提交的绒面");
  expect(screen.getByRole("button", { name: "下载本页副本" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "放弃本页修改" })).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});

it("较慢的保存完成后将撤回的面料写回，再放行需要最新 DNA 的操作", async () => {
  let complete!: (value: CollectionDna) => void;
  save.mockReturnValueOnce(new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce(original);
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "羊毛" } });
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  fireEvent.change(input, { target: { value: "亚麻" } });
  await act(async () => {
    const flushed = flushWorkspaceDrafts();
    complete({ ...original, fabrics: ["羊毛"] });
    await flushed;
  });
  expect(save.mock.calls.map(([, body]) => body.fabrics)).toEqual([["羊毛"], ["亚麻"]]);
  expect(screen.getByText("已保存")).toBeTruthy();
});

it("多个调用等待同一次写入，失败后可重试当前草稿", async () => {
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "丝绸" } });
  const failure = new Error("连接中断");
  save.mockRejectedValue(failure);
  await act(async () => {
    const results = await Promise.allSettled([flushWorkspaceDrafts(), flushWorkspaceDrafts()]);
    expect(results).toEqual([{ status: "rejected", reason: failure }, { status: "rejected", reason: failure }]);
  });
  expect(save).toHaveBeenCalledOnce();
  expect(screen.getByText("保存失败")).toBeTruthy();
  save.mockResolvedValue({ ...original, fabrics: ["丝绸"] });
  await act(() => flushWorkspaceDrafts());
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.getByText("已保存")).toBeTruthy();
});

it("写入回执丢失时，重试仍会提交已撤回到初始值的草稿", async () => {
  let reject!: (reason: Error) => void;
  save.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; })).mockResolvedValueOnce(original);
  const input = await openEditor();
  fireEvent.change(input, { target: { value: "雪纺" } });
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  fireEvent.change(input, { target: { value: "亚麻" } });
  await act(async () => {
    const check = expect(flushWorkspaceDrafts()).rejects.toThrow("回执丢失");
    reject(new Error("回执丢失"));
    await check;
  });
  await act(() => flushWorkspaceDrafts());
  expect(save.mock.calls.map(([, body]) => body.fabrics)).toEqual([["雪纺"], ["亚麻"]]);
});
