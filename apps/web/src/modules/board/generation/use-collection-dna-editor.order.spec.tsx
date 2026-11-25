// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fetchCollection, updateCollectionDna } from "./collection-api";
import type { CollectionDetail, CollectionDna } from "./collection-types";
import { useCollectionDnaEditor } from "./use-collection-dna-editor";

vi.mock("./collection-api", () => ({ fetchCollection: vi.fn(), updateCollectionDna: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const initial: CollectionDna = {
  updatedAt: "2026-11-25T08:15:00.001Z", extractionStatus: "running", extractionRetryable: false,
  fabrics: [], moodWords: [], palette: [], silhouettes: [], signatureDetails: [], referenceFileIds: [],
  locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false },
};
const named = { ...initial, palette: [{ name: "墨蓝", hex: "#293f52" }], locks: { ...initial.locks, palette: true } };
const saved: CollectionDna = { ...named, updatedAt: "2026-11-25T08:15:00.002Z", extractionStatus: "manual" };
const newest: CollectionDna = { ...saved, updatedAt: "2026-11-25T08:15:00.003Z", moodWords: ["秋冬"] };
function openEditor() {
  const { result } = renderHook(() => useCollectionDnaEditor("series", true));
  act(() => result.current.loadDna(initial));
  return result;
}

it("保存锁色后迟到的旧查询不改变色板、提取状态或下次保存的版本", async () => {
  const editor = openEditor();
  vi.mocked(updateCollectionDna).mockResolvedValueOnce(saved).mockResolvedValueOnce(newest);
  act(() => { editor.current.changeDna(named); });
  await act(() => editor.current.flushDna());
  act(() => { editor.current.receiveServerDna(initial); });
  expect(editor.current.draft).toEqual(saved);
  act(() => { editor.current.changeDna(current => ({ ...current, moodWords: ["秋冬"] })); });
  await act(() => editor.current.flushDna());
  expect(vi.mocked(updateCollectionDna).mock.lastCall?.[1]).toMatchObject({
    expectedUpdatedAt: saved.updatedAt, palette: saved.palette, locks: saved.locks,
  });
});

it("同版本只允许提取从运行中进入待核实，显式重试的新版本仍可进入运行中", () => {
  const editor = openEditor();
  const expired: CollectionDna = { ...initial, extractionStatus: "unconfirmed", extractionRetryable: true };
  act(() => {
    editor.current.receiveServerDna(expired);
    editor.current.receiveServerDna(initial);
  });
  expect(editor.current.draft).toEqual(expired);
  const retried = { ...initial, updatedAt: saved.updatedAt };
  act(() => { editor.current.receiveServerDna(retried); });
  expect(editor.current.draft).toEqual(retried);
});

it("旧查询不能把尚在核对的新版冲突换成较旧的版本", () => {
  const editor = openEditor();
  act(() => { editor.current.changeDna({ ...initial, fabrics: ["羊毛"] }); });
  const peer: CollectionDna = { ...newest, fabrics: ["亚麻"] };
  act(() => {
    editor.current.receiveServerDna(peer);
    editor.current.receiveServerDna({ ...peer, updatedAt: saved.updatedAt, fabrics: ["棉"] });
  });
  expect(editor.current.review?.server).toEqual(peer);
  expect(editor.current.serverDna).toEqual(peer);
  expect(editor.current.draft?.fabrics).toEqual(["羊毛"]);
  expect(updateCollectionDna).not.toHaveBeenCalled();
});

it("相同基线收到更早的保存回执时保留输入，等待主动重试", async () => {
  const editor = openEditor();
  act(() => { editor.current.receiveServerDna(saved); editor.current.changeDna({ ...saved, fabrics: ["羊绒"] }); });
  vi.mocked(updateCollectionDna).mockResolvedValueOnce(initial);
  await act(async () => { await expect(editor.current.flushDna()).rejects.toThrow("保存回执早于当前版本"); });
  expect(updateCollectionDna).toHaveBeenCalledOnce();
  expect(editor.current.serverDna).toEqual(saved);
  expect(editor.current.draft?.fabrics).toEqual(["羊绒"]);
});

it("轮询读到了正在保存的内容时，仍保留设计师在请求期间撤回的修改", async () => {
  const editor = openEditor();
  let release!: (value: CollectionDna) => void;
  vi.mocked(updateCollectionDna).mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ ...initial, updatedAt: newest.updatedAt, extractionStatus: "manual" });
  act(() => { editor.current.changeDna(named); });
  let saving!: Promise<void>;
  act(() => { saving = editor.current.flushDna(); });
  act(() => { editor.current.changeDna(initial); editor.current.receiveServerDna(saved); });
  await act(async () => { release(saved); await saving; });
  expect(updateCollectionDna).toHaveBeenCalledTimes(2);
  expect(vi.mocked(updateCollectionDna).mock.lastCall?.[1]).toMatchObject({
    expectedUpdatedAt: saved.updatedAt, palette: [], locks: { palette: false },
  });
});

it("保存回执慢于已读的新版本时保留其他窗口已确认的修改", async () => {
  const editor = openEditor();
  let release!: (value: CollectionDna) => void;
  vi.mocked(updateCollectionDna).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  act(() => { editor.current.changeDna(named); });
  let saving!: Promise<void>;
  act(() => { saving = editor.current.flushDna(); });
  act(() => { editor.current.receiveServerDna(newest); });
  await act(async () => { release(saved); await saving; });
  expect(editor.current.draft).toEqual(newest);
  expect(updateCollectionDna).toHaveBeenCalledOnce();
});

it("冲突重读慢于另一条查询时继续使用已读到的最新基线", async () => {
  const editor = openEditor();
  vi.mocked(updateCollectionDna).mockRejectedValueOnce(Object.assign(new Error("版本变化"), { code: "COLLECTION_DNA_VERSION_CONFLICT" }))
    .mockResolvedValueOnce({ ...newest, fabrics: ["羊毛"] });
  let release!: (detail: CollectionDetail) => void;
  vi.mocked(fetchCollection).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  act(() => { editor.current.changeDna({ ...initial, fabrics: ["羊毛"] }); });
  let saving!: Promise<void>;
  act(() => { saving = editor.current.flushDna(); });
  await vi.waitFor(() => expect(fetchCollection).toHaveBeenCalledOnce());
  act(() => { editor.current.receiveServerDna(newest); });
  await act(async () => { release({ id: "series", dna: saved } as CollectionDetail); await saving; });
  expect(vi.mocked(updateCollectionDna).mock.lastCall?.[1]).toMatchObject({ expectedUpdatedAt: newest.updatedAt, moodWords: newest.moodWords });
});
