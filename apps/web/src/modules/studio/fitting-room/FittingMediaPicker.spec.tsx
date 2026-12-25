// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FittingImageView } from "@fashion/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FittingMediaPicker } from "./FittingMediaPicker";
import { fittingRoomApi, uploadFittingReference } from "./fitting-room-api";

vi.mock("./fitting-room-api", () => ({
  fittingRoomApi: { images: vi.fn(), image: vi.fn() },
  uploadFittingReference: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function openPicker() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } } });
  const onGarment = vi.fn().mockResolvedValue(undefined);
  render(
    <QueryClientProvider client={client}>
      <FittingMediaPicker accountId="account" projectId="project" usage="garment" busy={false}
        onClose={vi.fn()} onGarment={onGarment} onModel={vi.fn()} />
    </QueryClientProvider>,
  );
  return onGarment;
}

function image(id: string, name: string): FittingImageView {
  return { id, kind: "asset", name, url: "/" + id, thumbnailUrl: "/preview/" + id };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

it("按已加载的名称筛选图片，重新选图时定位到原卡片并保留筛选", async () => {
  vi.mocked(fittingRoomApi.images).mockResolvedValue({
    items: [image("coat", "外套 A"), image("dress", "连衣裙")], nextCursor: null,
  });
  const add = openPicker();
  const input = await screen.findByRole("searchbox");
  fireEvent.change(input, { target: { value: " 外套 a " } });
  expect(screen.queryByText("连衣裙")).toBeNull();
  expect(screen.getByText("匹配 1 张")).toBeTruthy();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const card = button("外套 A");
  expect(document.activeElement).toBe(card);
  const preview = card.querySelector("img");
  if (!preview) throw new Error("缺少单品预览");
  fireEvent.error(preview);
  expect(card.querySelector("button")).toBeNull();
  fireEvent.click(card);
  expect(screen.getByLabelText("单品名称")).toHaveProperty("value", "外套 A");
  fireEvent.click(button("重新选图"));
  expect(document.activeElement).toBe(button("外套 A"));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", " 外套 a ");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "大衣" } });
  expect(screen.getByText("已加载的图片中没有匹配项")).toBeTruthy();
  fireEvent.click(button("查看全部已加载图片"));
  expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  expect(button("连衣裙")).toBeTruthy();
  expect(fittingRoomApi.images).toHaveBeenCalledTimes(1);
  expect(add).not.toHaveBeenCalled();
});

it("下一页失败时保留现有图片，重试只请求原游标并跳过重复的图片和游标", async () => {
  const first = image("one", "上衣");
  vi.mocked(fittingRoomApi.images)
    .mockResolvedValueOnce({ items: [first], nextCursor: "next" })
    .mockRejectedValueOnce(new Error("暂时无法读取"))
    .mockResolvedValueOnce({ items: [first, image("two", "背心")], nextCursor: "next" });
  openPicker();
  const more = await screen.findByRole("button", { name: "加载更多图片" });
  more.focus();
  fireEvent.click(more, { detail: 0 });
  const retry = await screen.findByRole("button", { name: "重试加载更多" });
  expect(button("上衣")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "加载更多图片" })).toBeNull();
  retry.focus();
  fireEvent.click(retry, { detail: 0 });
  const next = await screen.findByRole("button", { name: "背心" });
  expect(document.activeElement).toBe(next);
  expect(screen.getAllByText("上衣")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "加载更多图片" })).toBeNull();
  expect(vi.mocked(fittingRoomApi.images).mock.calls.map(args => args[4])).toEqual([undefined, "next", "next"]);
});

it("项目列表失败仍可上传，空框选不能提交，改正后再确认加入", async () => {
  vi.mocked(fittingRoomApi.images).mockRejectedValue(new Error("项目图片读取失败"));
  const uploaded = { ...image("new", "灰色背心"), kind: "file" as const };
  vi.mocked(uploadFittingReference).mockResolvedValue({ kind: "file", id: uploaded.id });
  vi.mocked(fittingRoomApi.image).mockResolvedValue(uploaded);
  const add = openPicker();
  await screen.findByRole("alert");
  expect(button("上传图片").disabled).toBe(false);
  const file = new File(["photo"], "vest.webp", { type: "image/webp" });
  fireEvent.change(screen.getByLabelText("上传项目参考图文件"), { target: { files: [file] } });
  await screen.findByLabelText("单品名称");
  fireEvent.click(button("框选图中单品"));
  const width = screen.getByLabelText("宽度 %");
  fireEvent.change(width, { target: { value: "0" } });
  expect(width.getAttribute("aria-invalid")).toBe("true");
  expect(button("加入试衣间").disabled).toBe(true);
  expect(add).not.toHaveBeenCalled();
  fireEvent.change(width, { target: { value: "80" } });
  fireEvent.click(button("加入试衣间"));
  await waitFor(() => expect(add).toHaveBeenCalledWith(
    { kind: "file", id: "new" }, "灰色背心", "top", { x: 0, y: 0, width: .8, height: 1 },
  ));
});
