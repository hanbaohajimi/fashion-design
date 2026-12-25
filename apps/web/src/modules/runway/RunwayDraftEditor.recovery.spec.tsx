// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunwayShowView } from "@fashion/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { draftRepository, flushWorkspaceDrafts } from "../../components/drafts/draft-repository";
import { DraftScopeProvider } from "../../components/drafts/use-persistent-draft";
import { studioFixture } from "../studio/studio-test-fixtures";
import { StudioApiError } from "../studio/studio-api";
import { RunwayDraftEditor } from "./RunwayDraftEditor";
import { fetchRunwayShow, saveRunwayShow } from "./runway-api";
import { runwayShowFixture } from "./runway-test-fixtures";
import { beginCreate, clearCreate, mergeShowDraft, readCreateReceipt, type ShowDraft } from "./runway-draft-recovery";

vi.mock("./runway-api", () => ({ fetchRunwayShow: vi.fn(), saveRunwayShow: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const scope = (accountId: string) => ({ accountId, projectId: "project-1", editor: "studio:runway" });
function mount(accountId: string, existing?: RunwayShowView) {
  const saved = vi.fn();
  const view = render(<DraftScopeProvider scope={scope(accountId)}>
    <RunwayDraftEditor projectId="project-1" data={studioFixture()} existing={existing} canEdit
      onDirty={vi.fn()} onSaved={vi.fn()} beforeChange={vi.fn()} onSavedShow={saved}
      onPickReference={(_, apply) => apply(["asset-front"])} />
  </DraftScopeProvider>);
  return { ...view, saved };
}
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });

it("人数可按键增减或直接输入，需求字数随草稿更新，选图后移除焦点回到入口", async () => {
  const view = mount("runway-stepper");
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  const count = screen.getByRole("spinbutton", { name: "出场人数" }) as HTMLInputElement;
  fireEvent.click(button("增加一人"));
  expect(count.value).toBe("7");
  fireEvent.click(button("减少一人"));
  expect(count.value).toBe("6");
  change("出场人数", "1");
  expect(button("减少一人").disabled).toBe(true);
  change("秀场需求", "亚麻长裙");
  expect(screen.getByText("4 / 8000")).toBeTruthy();
  fireEvent.click(button("服装"));
  fireEvent.click(button("移除素材 1"));
  expect(document.activeElement).toBe(button("服装"));
  expect(screen.queryByText("已选 1 张")).toBeNull();
  expect(saveRunwayShow).not.toHaveBeenCalled();
  view.unmount();
});

it("空白名称、非整数人数和空白需求逐项指明，修复后按原入口保存", async () => {
  vi.mocked(saveRunwayShow).mockImplementation(async (_project, input) => runwayShowFixture({ ...input, runs: [] }));
  const view = mount("runway-input-errors");
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("服装秀名称", "  ");
  change("出场人数", "2.5");
  change("秀场需求", "   ");
  fireEvent.click(button("保存需求"));
  expect(document.activeElement).toBe(screen.getByLabelText("服装秀名称"));
  expect(screen.getByLabelText("秀场需求").getAttribute("aria-invalid")).toBe("true");
  change("服装秀名称", "春夏系列");
  fireEvent.click(button("保存需求"));
  expect(document.activeElement).toBe(screen.getByLabelText("出场人数"));
  change("出场人数", "");
  expect(screen.getByLabelText("出场人数")).toHaveProperty("value", "");
  fireEvent.click(button("增加一人"));
  expect(screen.getByLabelText("出场人数")).toHaveProperty("value", "1");
  fireEvent.click(button("保存需求"));
  expect(document.activeElement).toBe(screen.getByLabelText("秀场需求"));
  expect(saveRunwayShow).not.toHaveBeenCalled();
  change("秀场需求", "白色衬衫");
  fireEvent.click(button("保存需求"));
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  expect(vi.mocked(saveRunwayShow).mock.calls[0]?.[1].draft.modelCount).toBe(1);
});

it("恢复旧的未提交新秀草稿，首次保存时使用默认配乐", async () => {
  const owner = scope("previous-runway-draft");
  const key = JSON.stringify([owner.accountId, owner.projectId, owner.editor, "new"]);
  const baseline: ShowDraft = { title: "新服装秀", draft: { prompt: "", modelCount: 6, withMusic: false, inputs: [] } };
  const draft = { ...baseline, draft: { ...baseline.draft, prompt: "在庭院依次展示六套造型" } };
  await draftRepository.write({ key, accountId: owner.accountId, baseline: JSON.stringify(baseline), value: draft }, 0);
  vi.mocked(saveRunwayShow).mockImplementation(async (_id, value) => runwayShowFixture({ ...value, runs: [] }));
  const view = mount(owner.accountId);

  await waitFor(() => expect((screen.getByLabelText("秀场需求") as HTMLTextAreaElement).value).toBe(draft.draft.prompt));
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(button("保存需求"));
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  expect(vi.mocked(saveRunwayShow).mock.calls[0]?.[1]).toEqual({ ...draft, draft: { ...draft.draft, withMusic: true } });
});

it("确认旧创建回执时，沿用原请求中的无配乐参数", async () => {
  const owner = scope("previous-runway-receipt");
  const draft = { ...runwayShowFixture().draft, withMusic: false };
  await beginCreate(owner, { title: "旧的创建请求", draft, requestKey: "previous-create" });
  vi.mocked(saveRunwayShow).mockImplementation(async (_id, value) => runwayShowFixture({ ...value, runs: [] }));
  const view = mount(owner.accountId);

  const confirm = await screen.findByRole("button", { name: "确认原创建请求" });
  change("服装秀名称", "旧的创建请求");
  change("秀场需求", draft.prompt);
  change("出场人数", String(draft.modelCount));
  fireEvent.click(confirm);
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  expect(saveRunwayShow).toHaveBeenCalledWith(owner.projectId, { title: "旧的创建请求", draft }, "previous-create", undefined);
});

it("同类素材冲突区分来源类型和顺序，保留另一方未冲突的素材修改", () => {
  const base = runwayShowFixture({ runs: [] });
  const common = { kind: "model" as const, sourceId: "same-id" };
  const localRefs = [{ ...common, sourceType: "asset" as const }, { ...common, sourceId: "other", sourceType: "asset" as const }];
  const serverModel = { ...common, sourceType: "file" as const };
  const serverCloth = { kind: "cloth" as const, sourceType: "file" as const, sourceId: "linen" };
  const ours = { ...base, draft: { ...base.draft, inputs: localRefs } };
  const theirs = { ...base, draft: { ...base.draft, inputs: [serverCloth, serverModel] } };
  const local = mergeShowDraft(base, ours, theirs, { model: "local" });
  expect(local.conflicts).toEqual(["model"]);
  expect(local.value.draft.inputs).toEqual([serverCloth, ...localRefs]);
  expect(mergeShowDraft(base, ours, theirs, { model: "server" }).value.draft.inputs).toEqual(theirs.draft.inputs);
});

it("冲突后重新读取正确作品，双改字段需选择，合并保留各来源并用最新版本保存", async () => {
  const base = runwayShowFixture({ runs: [] });
  const remote = { ...base, version: 2, title: "另一标签页的名称", draft: { ...base.draft, modelCount: 4,
    inputs: [{ kind: "background" as const, sourceType: "file" as const, sourceId: "bg-file" }] } };
  vi.mocked(saveRunwayShow).mockRejectedValueOnce(new StudioApiError("冲突", 409))
    .mockImplementation(async (_id, value) => ({ ...remote, ...value, version: 3 }));
  vi.mocked(fetchRunwayShow).mockResolvedValueOnce({ ...remote, projectId: "another-project" }).mockResolvedValue(remote);
  const view = mount("merge-owner", base);
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("服装秀名称", "本页服装秀"); change("秀场需求", "本页编辑袖口与风衣轮廓");
  fireEvent.click(button("服装"));
  fireEvent.click(button("保存需求"));
  fireEvent.click(await screen.findByRole("button", { name: "核对最新版本" }));
  await screen.findByText("未取得当前作品的最新版本，请重新核对。");
  fireEvent.click(button("核对最新版本"));
  await screen.findByRole("button", { name: "合并到草稿" });
  expect(button("保存需求").disabled).toBe(true);
  expect(button("合并到草稿").disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /保留本页.*本页服装秀/u }));
  fireEvent.click(button("合并到草稿"));
  await waitFor(() => expect(screen.getByLabelText("出场人数")).toHaveProperty("value", "4"));
  expect(saveRunwayShow).toHaveBeenCalledTimes(1);
  fireEvent.click(button("保存需求"));
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  const second = vi.mocked(saveRunwayShow).mock.calls[1];
  expect(second?.[3]?.version).toBe(2);
  expect(second?.[1]).toMatchObject({ title: "本页服装秀", draft: { modelCount: 4, withMusic: true,
    prompt: "本页编辑袖口与风衣轮廓", inputs: [
      { kind: "background", sourceType: "file", sourceId: "bg-file" },
      { kind: "cloth", sourceType: "asset", sourceId: "asset-front" },
    ] } });
});

it("跨挂载显式确认原创建请求，隔离账号并把后续编辑保留在已确认的作品", async () => {
  const account = "create-owner";
  vi.mocked(saveRunwayShow).mockRejectedValueOnce(new TypeError("回执丢失"))
    .mockImplementation(async (_id, value) => runwayShowFixture({ ...value, id: "confirmed", runs: [] }));
  const first = mount(account);
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("服装秀名称", "原服装秀"); change("秀场需求", "展示提花外衣");
  fireEvent.click(button("保存需求"));
  await screen.findByRole("button", { name: "确认原创建请求" });
  change("秀场需求", "在原请求后补充模特与服装搭配");
  fireEvent.click(button("模特"));
  await act(async () => { await flushWorkspaceDrafts(); });
  first.unmount();
  const other = mount("other-owner");
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "确认原创建请求" })).toBeNull();
  expect(screen.getByLabelText("秀场需求")).toHaveProperty("value", "");
  other.unmount();
  const reopened = mount(account);
  await waitFor(() => expect(button("确认原创建请求").disabled).toBe(false));
  expect(screen.getByLabelText("秀场需求")).toHaveProperty("value", "在原请求后补充模特与服装搭配");
  expect(saveRunwayShow).toHaveBeenCalledTimes(1);
  fireEvent.click(button("确认原创建请求"));
  await waitFor(() => expect(reopened.saved).toHaveBeenCalledOnce());
  const calls = vi.mocked(saveRunwayShow).mock.calls;
  expect(calls[0]).toEqual(calls[1]);
  const stored = await draftRepository.read<ShowDraft>(JSON.stringify([account, "project-1", "studio:runway", "confirmed"]));
  expect(stored?.value.draft).toMatchObject({ prompt: "在原请求后补充模特与服装搭配",
    inputs: [{ kind: "model", sourceType: "asset", sourceId: "asset-front" }] });
  expect(await readCreateReceipt(scope(account))).toBeNull();
});

it("IndexedDB 从初次读取起不可用时仍可同键创建，后续修改可复制或 PATCH 原作品", async () => {
  vi.spyOn(draftRepository, "read").mockRejectedValue(new Error("storage unavailable"));
  vi.spyOn(draftRepository, "write").mockRejectedValue(new Error("quota"));
  vi.mocked(saveRunwayShow).mockRejectedValueOnce(new TypeError("回执丢失"))
    .mockImplementation(async (_project, value, _key, existing) =>
      runwayShowFixture({ ...value, id: "bound-show", version: existing ? 2 : 1, runs: [] }));
  const view = mount("offline-db-owner");
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("服装秀名称", "秀场草案"); change("秀场需求", "亚麻廓形");
  fireEvent.click(button("保存需求"));
  await screen.findByText(/原请求仅保留在本页/u);
  change("秀场需求", "保留新的亚麻褶裥"); fireEvent.click(button("服装"));
  fireEvent.click(button("确认原创建请求"));
  await screen.findByRole("button", { name: "保存到已创建作品" });
  expect(view.saved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("查看可复制草稿"));
  const copy = screen.getByLabelText("可复制的服装秀草稿") as HTMLTextAreaElement;
  expect(JSON.parse(copy.value)).toMatchObject({ projectId: "project-1", showId: "bound-show", title: "秀场草案",
    draft: { prompt: "保留新的亚麻褶裥", inputs: [{ kind: "cloth", sourceType: "asset", sourceId: "asset-front" }] } });
  change("出场人数", "3");
  view.unmount();
  const resumed = mount("offline-db-owner");
  await waitFor(() => expect(button("保存到已创建作品").disabled).toBe(false));
  expect(screen.getByLabelText("出场人数")).toHaveProperty("value", "3");
  expect(saveRunwayShow).toHaveBeenCalledTimes(2);
  fireEvent.click(button("保存到已创建作品"));
  await waitFor(() => expect(resumed.saved).toHaveBeenCalledOnce());
  const calls = vi.mocked(saveRunwayShow).mock.calls;
  expect(calls[0]).toEqual(calls[1]);
  expect(calls).toHaveLength(3);
  expect(calls[2]?.[3]).toMatchObject({ id: "bound-show", version: 1 });
  expect(calls[2]?.[1].draft.prompt).toBe("保留新的亚麻褶裥");
});

it("合法提示中的临时链接原文发给服务端，本机不落盘，重开编辑器仍用本页原请求", async () => {
  const accountId = "ephemeral-text-owner";
  const prompt = "参考 https://assets.example/ref?X-Amz-Signature=private-sample 的轮廓";
  vi.mocked(saveRunwayShow).mockRejectedValueOnce(new Error("连接中断"))
    .mockImplementation(async (_project, value) => runwayShowFixture({ ...value, runs: [] }));
  const first = mount(accountId);
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("秀场需求", prompt);
  fireEvent.click(button("保存需求"));
  await screen.findByText(/原请求仅保留在本页/u);
  expect(vi.mocked(saveRunwayShow).mock.calls[0]?.[1].draft.prompt).toBe(prompt);
  await act(async () => { await flushWorkspaceDrafts(); });
  expect(JSON.stringify(await draftRepository.list(JSON.stringify([accountId]).slice(0, -1)))).not.toContain("private-sample");
  first.unmount();
  const reopened = mount(accountId);
  await waitFor(() => expect(button("确认原创建请求").disabled).toBe(false));
  expect(screen.getByLabelText("秀场需求")).toHaveProperty("value", prompt);
  fireEvent.click(button("确认原创建请求"));
  await waitFor(() => expect(reopened.saved).toHaveBeenCalledOnce());
  const calls = vi.mocked(saveRunwayShow).mock.calls;
  expect(calls[0]).toEqual(calls[1]);
});

it("内存降级不能覆盖已知的其他创建；清理故障不能把已确认请求再次当成新操作", async () => {
  const owner = scope("protected-receipt");
  const original = { ...runwayShowFixture().draft };
  const first = await beginCreate(owner, { title: "已有请求", draft: original, requestKey: "known-request" });
  const temporary = { title: "新请求", draft: { ...original, prompt: "https://example.test/ref?token=sample" }, requestKey: "new-request" };
  expect((await beginCreate(owner, temporary)).input.requestKey).toBe("known-request");
  // A different tab can reserve the slot between our read and conditional write.
  vi.spyOn(draftRepository, "read").mockResolvedValueOnce(undefined);
  expect((await beginCreate(owner, { ...temporary, draft: original })).input.requestKey).toBe("known-request");
  vi.spyOn(draftRepository, "remove").mockRejectedValue(new Error("read-only storage"));
  await clearCreate(first);
  const next = await beginCreate(owner, temporary);
  expect(next.input).toEqual(temporary);
  expect(next.record).toBeUndefined();
  expect((await readCreateReceipt(owner))?.input.requestKey).toBe("new-request");
});

it("本页回执收到迟到响应时只更新仍打开的编辑器", async () => {
  const account = "late-memory-response";
  vi.spyOn(draftRepository, "write").mockRejectedValue(new Error("quota"));
  let finish!: (value: RunwayShowView) => void;
  vi.mocked(saveRunwayShow).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockImplementation(async (_project, value) => runwayShowFixture({ ...value, id: "once", runs: [] }));
  const first = mount(account);
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("秀场需求", "原始制作要求");
  fireEvent.click(button("保存需求"));
  await waitFor(() => expect(saveRunwayShow).toHaveBeenCalledOnce());
  first.unmount();
  const second = mount(account);
  await waitFor(() => expect(button("确认原创建请求").disabled).toBe(false));
  expect(saveRunwayShow).toHaveBeenCalledOnce();
  fireEvent.click(button("确认原创建请求"));
  await waitFor(() => expect(second.saved).toHaveBeenCalledOnce());
  await act(async () => finish(second.saved.mock.calls[0]?.[0]));
  expect(first.saved).not.toHaveBeenCalled();
  const calls = vi.mocked(saveRunwayShow).mock.calls;
  expect(calls[0]).toEqual(calls[1]);
});

it("已创建作品另有本机草稿时保留原记录，当前输入仍可复制并保存到同一作品", async () => {
  const account = "different-target-draft";
  const target = JSON.stringify([account, "project-1", "studio:runway", "known-show"]);
  const other = { title: "另一个标签页的草稿", draft: runwayShowFixture().draft };
  await draftRepository.write({ key: target, accountId: account, baseline: "null", value: other }, 0);
  vi.mocked(saveRunwayShow).mockRejectedValueOnce(new TypeError("连接中断"))
    .mockImplementation(async (_project, value) => runwayShowFixture({ ...value, id: "known-show", runs: [] }));
  const view = mount(account);
  await waitFor(() => expect(button("保存需求").disabled).toBe(false));
  change("秀场需求", "第一版");
  fireEvent.click(button("保存需求"));
  await screen.findByRole("button", { name: "确认原创建请求" });
  change("秀场需求", "需要保留的第二版");
  fireEvent.click(button("确认原创建请求"));
  await screen.findByText(/另有一份本机草稿/u);
  expect((await draftRepository.read(target))?.value).toEqual(other);
  expect(screen.getByLabelText("秀场需求")).toHaveProperty("value", "需要保留的第二版");
  fireEvent.click(button("保存到已创建作品"));
  await waitFor(() => expect(view.saved).toHaveBeenCalledOnce());
  expect(vi.mocked(saveRunwayShow).mock.lastCall?.[3]?.id).toBe("known-show");
  expect((await draftRepository.read(target))?.value).toEqual(other);
});
