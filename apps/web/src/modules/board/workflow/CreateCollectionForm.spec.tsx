// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { setPrivateRequestUser } from "../../auth/private-fetch";
import { clearSeriesIntent, pendingSeriesIntent, submittedSeriesName, submitSeriesIntent } from "../../studio/collection-view-preference";
import { collectionForHero, createCollection } from "../generation/collection-api";
import { CreateCollectionForm } from "./CreateCollectionForm";

vi.mock("../../studio/studio-ui", () => ({ AssetPicker: () => null }));
vi.mock("../generation/collection-api", async original => ({
  ...await original<typeof import("../generation/collection-api")>(), collectionForHero: vi.fn(), createCollection: vi.fn(),
}));
const assets = [{ id: "hero", url: "/hero.png", thumbnailUrl: null }];
const byHero = vi.mocked(collectionForHero), create = vi.mocked(createCollection);
const title = () => screen.getByRole("textbox", { name: "系列名称（选填）" }) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
function form(accountId: string, onOpen = vi.fn()) {
  return render(<CreateCollectionForm active accountId={accountId} projectId="project" assets={assets} onBack={() => undefined} onOpen={onOpen} />);
}
function newDocument(account: string) { setPrivateRequestUser(null); setPrivateRequestUser(account); }
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); sessionStorage.clear(); setPrivateRequestUser(null); });

it("未受理的命名请求在刷新后先核对核心款，恢复提交原名并等待显式重试", async () => {
  const account = crypto.randomUUID(), name = "春夏苎麻";
  newDocument(account);
  byHero.mockResolvedValue(null); create.mockRejectedValue(new TypeError("连接中断"));
  const first = form(account);
  await waitFor(() => expect(button("建立系列").disabled).toBe(false));
  fireEvent.change(title(), { target: { value: name } });
  expect(pendingSeriesIntent(account, "project")).toBeNull();
  fireEvent.click(button("建立系列"));
  await waitFor(() => expect(button("确认原建立请求").disabled).toBe(false));
  expect(create).toHaveBeenCalledTimes(1);
  expect(Object.values(sessionStorage).join("")).not.toContain(name);
  first.unmount(); newDocument(account);
  form(account);
  await waitFor(() => expect(title().value).toBe(name));
  expect(create).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button("确认原建立请求").disabled).toBe(false));
  fireEvent.click(button("确认原建立请求"));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.lastCall?.[2]).toMatchObject({ projectId: "project", name });
});

it("已受理的核心款以服务端原名打开，刷新不会再次提交", async () => {
  const account = crypto.randomUUID(), open = vi.fn();
  await submitSeriesIntent(account, "project", "hero", "原拟名称");
  newDocument(account);
  byHero.mockResolvedValue({ id: "series", name: "服务端现名", projectId: "project", heroAssetId: "hero" });
  form(account, open);
  await screen.findByText(/服务端现名/u);
  fireEvent.click(button("打开已有系列"));
  expect(open).toHaveBeenCalledWith("series");
  expect(create).not.toHaveBeenCalled();
  expect(pendingSeriesIntent(account, "project")).toBeNull();
});

it("本机草稿写入失败仍发送显式提交，同页重新打开保留所填名称", async () => {
  const account = crypto.randomUUID(), name = "墨绿羊毛";
  newDocument(account);
  vi.spyOn(draftRepository, "write").mockRejectedValue(new Error("本机存储不可用"));
  byHero.mockResolvedValue(null); create.mockRejectedValue(new Error("断开"));
  const first = form(account);
  await waitFor(() => expect(button("建立系列").disabled).toBe(false));
  fireEvent.change(title(), { target: { value: name } }); fireEvent.click(button("建立系列"));
  await waitFor(() => expect(create.mock.lastCall?.[2]).toMatchObject({ name }));
  first.unmount(); form(account);
  await waitFor(() => expect(title().value).toBe(name));
});

it("前次同一核心款的迟到清理不会擦掉新意图，项目和账号间不能读回名称", async () => {
  const account = crypto.randomUUID();
  const first = await submitSeriesIntent(account, "project", "hero", "第一次");
  const second = await submitSeriesIntent(account, "project", "hero", "第二次");
  clearSeriesIntent(account, "project", first.hero, first.receipt);
  newDocument(account);
  expect(pendingSeriesIntent(account, "project")).toEqual(second);
  expect(await submittedSeriesName(account, "project", second)).toBe("第二次");
  expect(await submittedSeriesName(account, "elsewhere", second)).toBeNull();
  expect(await submittedSeriesName("other", "project", second)).toBeNull();
  await act(() => draftRepository.clearAccount(account));
  expect(await submittedSeriesName(account, "project", second)).toBeNull();
});
