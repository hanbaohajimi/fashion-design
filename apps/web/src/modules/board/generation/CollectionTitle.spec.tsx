// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setPrivateRequestUser } from "../../auth/private-fetch";
import { BoardProjectContext } from "../board-context";
import { chooseValue } from "../../../test/choose-value";
import { CollectionApiError, fetchCollection, fetchCollectionConsistency, renameCollection, updateCollection } from "./collection-api";
import { CollectionDrawer } from "./CollectionDrawer";
import type { CollectionDetail } from "./collection-types";

vi.mock("./collection-api", async original => ({
  ...await original<typeof import("./collection-api")>(), fetchCollection: vi.fn(), fetchCollectionConsistency: vi.fn(),
  updateCollection: vi.fn(), renameCollection: vi.fn(),
}));
vi.mock("./LookGrid", () => ({ LookGrid: () => null }));
const first: CollectionDetail = {
  id: "a", projectId: "project", name: " 春夏原名 ", createdAt: "", updatedAt: "", sourceGarmentType: null,
  hero: { assetId: "hero", url: "", thumbnailUrl: null }, dna: { extractionStatus: "ready", palette: [], fabrics: [],
    moodWords: [], silhouettes: [], signatureDetails: [], referenceFileIds: [], updatedAt: "2026-11-01",
    locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false } },
};
const second = { ...first, id: "b", name: "另一系列" };
const open = async () => fireEvent.click(await screen.findByRole("button", { name: "重命名系列" }));
const input = () => screen.getByRole("textbox", { name: "系列名称" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "保存名称" }));
const renamed = vi.mocked(renameCollection);
beforeEach(() => {
  vi.mocked(fetchCollection).mockImplementation(async id => id === "a" ? first : second);
  vi.mocked(fetchCollectionConsistency).mockResolvedValue({ looks: [], referenceLabel: "参考相似度" });
});
afterEach(() => { cleanup(); setPrivateRequestUser(null); vi.resetAllMocks(); });

it("取消和未改动的旧名不发请求；IME 回车不误提交，超长内容留在输入框", async () => {
  const onClose = vi.fn();
  render(<CollectionDrawer embedded collectionId="a" onClose={onClose} />);
  await open();
  expect(input()).toHaveProperty("value", first.name);
  save();
  expect(renamed).not.toHaveBeenCalled();
  await open();
  fireEvent.change(input(), { target: { value: "春".repeat(81) } });
  expect(input()).toHaveProperty("value", "春".repeat(81));
  expect(input().getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("80");
  fireEvent.compositionStart(input());
  fireEvent.change(input(), { target: { value: "春日新名" } });
  fireEvent.keyDown(input(), { key: "Enter" });
  fireEvent.compositionEnd(input());
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(renamed).not.toHaveBeenCalled();
  fireEvent.keyDown(input(), { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "重命名系列" }));
  expect(onClose).not.toHaveBeenCalled();
});

it("回执丢失后重试相同名称和原始基线，同项目同名错误可修正", async () => {
  const notify = vi.fn();
  renamed.mockRejectedValueOnce(new CollectionApiError("已占用", "COLLECTION_NAME_TAKEN", 409))
    .mockRejectedValueOnce(new Error("保存回执中断")).mockResolvedValue({ ...first, name: "夏季系列" });
  render(<CollectionDrawer embedded collectionId="a" onClose={vi.fn()} onCollectionRenamed={notify} />);
  await open();
  fireEvent.change(input(), { target: { value: "重复" } }); save();
  expect((await screen.findByRole("alert")).textContent).toContain("同名系列");
  fireEvent.change(input(), { target: { value: "  夏季系列  " } }); save();
  await screen.findByText("保存回执中断");
  expect(input()).toHaveProperty("value", "  夏季系列  ");
  save();
  await screen.findByRole("heading", { name: "夏季系列" });
  expect(renamed.mock.calls.map(args => args.slice(0, 3))).toEqual([
    ["a", "重复", first.name], ["a", "夏季系列", first.name], ["a", "夏季系列", first.name],
  ]);
  expect(notify).toHaveBeenCalledExactlyOnceWith("a", "夏季系列");
});

it("名称冲突保留输入，回车不会覆盖服务器，明确选择后使用新基线", async () => {
  const notify = vi.fn();
  renamed.mockRejectedValueOnce(new CollectionApiError("已更新", "COLLECTION_NAME_CONFLICT", 409, "另一窗口的名称"))
    .mockResolvedValueOnce({ ...first, name: "本页名称" });
  render(<CollectionDrawer embedded collectionId="a" onClose={vi.fn()} onCollectionRenamed={notify} />);
  await open();
  fireEvent.change(input(), { target: { value: "本页名称" } }); save();
  await screen.findByText(/其他窗口已将系列名称改为「另一窗口的名称」/);
  expect(input()).toHaveProperty("value", "本页名称");
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(renamed).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "用本页名称更新" }));
  await screen.findByRole("heading", { name: "本页名称" });
  expect(renamed.mock.calls[1]?.slice(0, 3)).toEqual(["a", "本页名称", "另一窗口的名称"]);
  expect(notify.mock.calls).toEqual([["a", "另一窗口的名称"], ["a", "本页名称"]]);
});

it.each(["账号", "系列", "只读"])("%s 切换丢弃原窗口的迟到回执", async mode => {
  setPrivateRequestUser("first-account");
  let done!: (detail: CollectionDetail) => void;
  renamed.mockImplementation(() => new Promise(resolve => { done = resolve; }));
  const props = { embedded: true, onClose: vi.fn(), onCollectionRenamed: vi.fn() };
  const view = render(<CollectionDrawer {...props} collectionId="a" />);
  await open();
  fireEvent.change(input(), { target: { value: "迟到标题" } }); save();
  if (mode === "账号") act(() => setPrivateRequestUser("second-account"));
  if (mode === "系列") view.rerender(<CollectionDrawer {...props} collectionId="b" />);
  if (mode === "只读") view.rerender(<CollectionDrawer {...props} collectionId="a" canEdit={false} />);
  await act(async () => done({ ...first, name: "迟到标题" }));
  expect(props.onCollectionRenamed).not.toHaveBeenCalled();
  expect(screen.queryByRole("heading", { name: "迟到标题" })).toBeNull();
  if (mode === "系列") await screen.findByRole("heading", { name: second.name });
  if (mode === "只读") expect(screen.queryByRole("button", { name: "重命名系列" })).toBeNull();
});

it("核心款类型的整份旧回执不会撤销已经确认的名称", async () => {
  let finish!: (detail: CollectionDetail) => void;
  vi.mocked(updateCollection).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  renamed.mockResolvedValueOnce({ ...first, name: "新系列名称" });
  const notify = vi.fn();
  render(<CollectionDrawer embedded collectionId="a" onClose={vi.fn()} onCollectionRenamed={notify} />);
  await screen.findByRole("heading", { name: "春夏原名" });
  chooseValue("服装类型", "coat");
  await waitFor(() => expect(updateCollection).toHaveBeenCalledOnce());
  await open();
  fireEvent.change(input(), { target: { value: "新系列名称" } }); save();
  await screen.findByRole("heading", { name: "新系列名称" });
  await act(async () => finish({ ...first, sourceGarmentType: { code: "coat", label: "大衣" } }));
  expect(screen.getByRole("heading", { name: "新系列名称" })).toBeTruthy();
  expect(notify).toHaveBeenCalledExactlyOnceWith("a", "新系列名称");
});

it.each([
  { code: "coat", label: "大衣" },
  { code: "custom", label: "宽肩斗篷" },
] as const)("核心款 $code 保存失败保留选择，重试同一类型成功后更新状态", async type => {
  const update = vi.mocked(updateCollection)
    .mockRejectedValueOnce(new Error("类型保存中断"))
    .mockResolvedValueOnce({ ...first, sourceGarmentType: type });
  render(<CollectionDrawer embedded collectionId="a" onClose={vi.fn()} />);
  await screen.findByRole("heading", { name: "春夏原名" });
  chooseValue("服装类型", type.code);
  if (type.code === "custom") {
    expect(update).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "自定义类型" });
    fireEvent.change(input, { target: { value: type.label } });
    fireEvent.blur(input);
  }
  const retry = await screen.findByRole("button", { name: "重试保存类型" });
  expect(screen.getByText("保存失败")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("类型保存中断");
  expect(update).toHaveBeenCalledExactlyOnceWith("a", type);
  if (type.code === "custom") {
    const input = screen.getByRole("textbox", { name: "自定义类型" });
    expect(input).toHaveProperty("value", type.label);
    fireEvent.blur(input, { relatedTarget: retry });
    expect(update).toHaveBeenCalledOnce();
  }
  fireEvent.click(retry);
  await screen.findByText("已保存");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith("a", type);
  if (type.code === "custom") {
    fireEvent.blur(screen.getByRole("textbox", { name: "自定义类型" }));
    expect(update).toHaveBeenCalledTimes(2);
  }
});

it.each(["foreign", "missing"])("只读嵌入入口的首个系列 %s 时，可直接切回目录且不会泄露另一项目的详情", async failure => {
  const close = vi.fn();
  if (failure === "missing") vi.mocked(fetchCollection).mockRejectedValue(new CollectionApiError("系列不存在", "NOT_FOUND", 404));
  render(<BoardProjectContext.Provider value="different-project">
    <CollectionDrawer embedded collectionId="a" canEdit={false} onClose={close} />
  </BoardProjectContext.Provider>);
  expect((await screen.findByRole("alert")).textContent).toContain(failure === "foreign" ? "不属于当前项目" : "系列不存在");
  expect(screen.queryByRole("heading", { name: "春夏原名" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "款式规划" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重命名系列" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "切换系列" }));
  expect(close).toHaveBeenCalledOnce();
  expect(renamed).not.toHaveBeenCalled();
});
