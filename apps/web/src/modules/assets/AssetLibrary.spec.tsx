// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryAsset, LibraryAssetPage } from "@fashion/shared";
import { fetchLibraryAssets } from "./asset-library-api";
import { AssetLibrary } from "./AssetLibrary";
import { AssetThumbnail, formatAssetSize } from "./AssetThumbnails";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({}),
}));
vi.mock("../../components/AppHeader", () => ({ AppHeader: () => null }));
vi.mock("../../components/WorkspaceDirectory", () => ({ WorkspaceDirectoryToggle: () => null }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "owner" } } }) }));
vi.mock("./asset-library-api", async (original) => ({
  ...await original<typeof import("./asset-library-api")>(),
  fetchLibraryAssets: vi.fn(),
}));

const assets: LibraryAsset[] = Array.from({ length: 8 }, (_, index) => ({
  id: `asset:${index}`,
  domain: "asset",
  resourceId: `${index}`,
  title: `样衣 ${index + 1}`,
  kind: "image",
  source: "generated",
  projects: [{ id: "summer", name: "夏季系列", archived: false }],
  rating: null, archived: false, status: "ready", createdAt: "2026-12-20T00:00:00Z",
  mimeType: "image/webp", width: 600, height: 800, durationMs: null, sizeBytes: 8192, expiresAt: null,
  contentUrl: `/original/${index}.webp?version=12`, previewUrl: `/small/${index}.webp`, sourceHref: null,
}));
function page(items: LibraryAsset[], nextCursor: string | null = null): LibraryAssetPage {
  return { items, counts: { all: 8, image: 8, video: 0, audio: 0, document: 0 }, nextCursor };
}
function renderLibrary() {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}><AssetLibrary /></QueryClientProvider>);
}
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  vi.stubGlobal("CSS", { ...CSS, escape: (value: string) => value });
  window.history.replaceState(null, "", "/assets");
  vi.mocked(fetchLibraryAssets).mockReset().mockResolvedValue(page(assets));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("资产库", () => {
  it("快速浏览只载入邻近缩略图，点击和方向键切换后保留单一键盘焦点", async () => {
    renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "预览 样衣 3" }));
    const dialog = within(screen.getByRole("dialog", { name: /资产预览/ }));
    const strip = within(dialog.getByRole("group", { name: "快速切换资产" }));
    expect(strip.getAllByRole("button")).toHaveLength(5);
    expect(strip.getAllByRole("button").filter(item => item.tabIndex === 0)).toHaveLength(1);
    expect(dialog.getByRole("img", { name: "样衣 3" }).getAttribute("src")).toBe("/original/2.webp?version=12");
    const fifth = strip.getByRole("button", { name: "第 5 件，样衣 5" });
    fifth.focus();
    fireEvent.click(fifth);
    expect(dialog.getByRole("heading", { name: "样衣 5" })).toBeTruthy();
    expect(strip.getByRole("button", { current: true })).toBe(fifth);
    fireEvent.keyDown(fifth, { key: "ArrowRight" });
    const sixth = strip.getByRole("button", { name: "第 6 件，样衣 6" });
    expect(document.activeElement).toBe(sixth);
    expect(dialog.getByRole("heading", { name: "样衣 6" })).toBeTruthy();
    const inspect = dialog.getByRole("button", { name: "放大查看 样衣 6" });
    inspect.focus();
    fireEvent.keyDown(inspect, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(dialog.getByRole("button", { name: "放大查看 样衣 5" }));
    expect(fetchLibraryAssets).toHaveBeenCalledOnce();
  });

  it("仅一条结果时隐藏浏览条，重试原图保留地址中的已有参数", async () => {
    vi.mocked(fetchLibraryAssets).mockResolvedValue(page(assets.slice(0, 1)));
    renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "预览 样衣 1" }));
    expect(screen.queryByRole("group", { name: "快速切换资产" })).toBeNull();
    screen.getByRole("button", { name: "放大查看 样衣 1" }).focus();
    fireEvent.error(screen.getByRole("img", { name: "样衣 1" }));
    const retry = screen.getByRole("button", { name: "重试预览" });
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "放大查看 样衣 1" }));
    expect(screen.getByRole("img", { name: "样衣 1" }).getAttribute("src")).toBe("/original/0.webp?version=12");
  });

  it("键盘分页失败时聚焦页尾重试按钮，恢复后聚焦第一条新增资产", async () => {
    vi.mocked(fetchLibraryAssets)
      .mockResolvedValueOnce(page(assets.slice(0, 2), "p2"))
      .mockRejectedValueOnce(new Error("网络断开"))
      .mockResolvedValueOnce(page(assets.slice(2)));
    renderLibrary();
    const more = await screen.findByRole("button", { name: "加载更多资产" });
    more.focus();
    fireEvent.click(more, { detail: 0 });
    const retry = await screen.findByRole("button", { name: "重试加载更多" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    fireEvent.click(retry, { detail: 0 });
    const third = await screen.findByRole("button", { name: "预览 样衣 3" });
    await waitFor(() => expect(document.activeElement).toBe(third));
    expect(screen.getAllByRole("article")).toHaveLength(8);
  });

  it("清空筛选保留排序，焦点回到搜索框", async () => {
    window.history.replaceState(null, "", "/assets?kind=image&q=样衣&sort=oldest");
    renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "清除筛选" }));
    expect(window.location.search).toBe("?sort=oldest");
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "搜索资产" }));
  });

  it("图片加载失败保留文件大小，预览地址更换后重新加载缩略图", () => {
    const first = assets[0];
    if (!first) throw new Error("缺少首个样衣预览");
    const { container, rerender } = render(<AssetThumbnail asset={first} />);
    fireEvent.error(screen.getByAltText(""));
    expect(screen.getByText("预览暂不可用")).toBeTruthy();
    expect(screen.getByText("8 KB")).toBeTruthy();
    rerender(<AssetThumbnail asset={{ ...first, previewUrl: "/updated.webp" }} />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/updated.webp");
    expect(formatAssetSize(0)).toBe("0 B");
    expect(formatAssetSize(1.5 * 1024 ** 2)).toBe("1.5 MB");
    expect(formatAssetSize(1024 ** 3)).toBe("1 GB");
  });
});
