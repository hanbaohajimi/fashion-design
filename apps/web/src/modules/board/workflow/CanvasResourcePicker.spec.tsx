// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProjectGeneratedFile } from "@fashion/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanvasResourcePicker } from "./CanvasResourcePicker";
import { fetchGeneratedFiles } from "./generated-files-api";

vi.mock("./generated-files-api", () => ({ fetchGeneratedFiles: vi.fn() }));
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "designer" } } }) }));

const file = (name: string): ProjectGeneratedFile => ({
  id: `asset:${name}`, resourceId: name, title: name, kind: "image", domain: "asset", operation: "生成设计", status: "ready",
  archived: false, createdAt: "", expiresAt: null, width: null, height: null, sizeBytes: null,
  durationMs: null, mimeType: null, contentUrl: null, previewUrl: null, sourceHref: null, nodeId: null,
});
function openPicker() {
  render(<QueryClientProvider client={new QueryClient()}>
    <CanvasResourcePicker projectId="project" graph={{ projectId: "project", revision: 1, layoutRevision: 1, nodes: [], edges: [] }}
      kind="all" initialTab="existing" creations={[]} pending={false} onChoose={vi.fn()} onUpload={vi.fn()} onClose={vi.fn()} onRetry={vi.fn()} />
  </QueryClientProvider>);
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("更换搜索词时立即隔离旧结果和游标，每次加载更多只使用当前搜索的游标", async () => {
  const read = vi.mocked(fetchGeneratedFiles);
  read.mockResolvedValueOnce({ items: [file("棉布")], nextCursor: "cotton-page-2" })
    .mockResolvedValueOnce({ items: [file("羊毛")], nextCursor: "wool-page-2" })
    .mockResolvedValueOnce({ items: [file("羊毛细节")], nextCursor: null });
  openPicker();
  await screen.findByRole("button", { name: "棉布" });
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索已有资源" }), { target: { value: "羊毛" } });
  expect(screen.queryByRole("button", { name: "棉布" })).toBeNull();
  expect(screen.queryByRole("button", { name: "读取更多" })).toBeNull();
  await screen.findByRole("button", { name: "羊毛" });
  fireEvent.click(screen.getByRole("button", { name: "读取更多" }));
  await screen.findByRole("button", { name: "羊毛细节" });
  expect(read.mock.calls.map(([, , q, cursor]) => [q, cursor])).toEqual([["", undefined], ["羊毛", undefined], ["羊毛", "wool-page-2"]]);
});

it("切换到仅存于画布的文本后停止文件分页，并忽略迟到的结果", async () => {
  const read = vi.mocked(fetchGeneratedFiles);
  let finish!: (value: { items: ProjectGeneratedFile[]; nextCursor: null }) => void;
  read.mockResolvedValueOnce({ items: [file("图片")], nextCursor: "more" })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ items: [], nextCursor: null });
  openPicker();
  await screen.findByRole("button", { name: "读取更多" });
  fireEvent.click(screen.getByRole("button", { name: "读取更多" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "文本" }));
  expect(read.mock.calls[1]?.[4].aborted).toBe(true);
  finish({ items: [file("迟到图片")], nextCursor: null });
  await screen.findByText("没有匹配的资源");
  expect(screen.queryByRole("button", { name: "读取更多" })).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it("加载更多失败后沿用该页游标重试，并合并跨页重复的文件", async () => {
  const read = vi.mocked(fetchGeneratedFiles);
  read.mockResolvedValueOnce({ items: [file("外套")], nextCursor: "same-cursor" })
    .mockRejectedValueOnce(new Error("读取下一页失败"))
    .mockResolvedValueOnce({ items: [file("外套"), file("风衣")], nextCursor: null });
  openPicker();
  fireEvent.click(await screen.findByRole("button", { name: "读取更多" }));
  expect(await screen.findByText("读取下一页失败")).toBeTruthy();
  expect(screen.getByRole("button", { name: "外套" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByRole("button", { name: "风衣" });
  expect(screen.getAllByRole("button", { name: "外套" })).toHaveLength(1);
  expect(read.mock.calls.map(([, , , cursor]) => cursor)).toEqual([undefined, "same-cursor", "same-cursor"]);
});
