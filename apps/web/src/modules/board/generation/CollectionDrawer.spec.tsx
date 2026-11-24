// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushWorkspaceDrafts } from "../../../components/drafts/draft-repository";
import { CollectionDrawer } from "./CollectionDrawer";
import { fetchCollection, fetchCollectionConsistency, updateCollectionDna } from "./collection-api";
import type { CollectionDna } from "./collection-types";

vi.mock("./collection-api", () => ({
  fetchCollection: vi.fn(), fetchCollectionConsistency: vi.fn(), updateCollectionDna: vi.fn(),
}));
vi.mock("./LookGrid", () => ({ LookGrid: () => null }));

const original: CollectionDna = {
  extractionStatus: "ready", fabrics: ["亚麻"], locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false },
  moodWords: [], palette: [], referenceFileIds: [], signatureDetails: [], silhouettes: [], updatedAt: "",
};
const save = vi.mocked(updateCollectionDna);

beforeEach(() => {
  vi.mocked(fetchCollection).mockResolvedValue({
    id: "series", projectId: "project", name: "春夏系列", createdAt: "", updatedAt: "", sourceGarmentType: null,
    dna: original, hero: { assetId: "hero", thumbnailUrl: null, url: "" },
  });
  vi.mocked(fetchCollectionConsistency).mockResolvedValue({ looks: [], similarities: [], referenceLabel: "参考相似度" });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function openEditor() {
  render(<CollectionDrawer collectionId="series" embedded onClose={() => undefined} />);
  return screen.findByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
}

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
