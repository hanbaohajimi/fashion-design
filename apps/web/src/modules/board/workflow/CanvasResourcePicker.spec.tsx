// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import type { ProjectGeneratedFile } from "@fashion/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanvasResourcePicker } from "./CanvasResourcePicker";
import type { CanvasUploadAttempt, CanvasUploadCache } from "./use-canvas-upload-batch";
import { fetchGeneratedFiles } from "./generated-files-api";

vi.mock("./generated-files-api", () => ({ fetchGeneratedFiles: vi.fn() }));
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "designer" } } }) }));

const file = (name: string): ProjectGeneratedFile => ({
  id: `asset:${name}`, resourceId: name, title: name, kind: "image", domain: "asset", operation: "生成设计", status: "ready",
  archived: false, createdAt: "", expiresAt: null, width: null, height: null, sizeBytes: null,
  durationMs: null, mimeType: null, contentUrl: null, previewUrl: null, sourceHref: null, nodeId: null,
});
function openPicker(props: Partial<ComponentProps<typeof CanvasResourcePicker>> = {}) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <CanvasResourcePicker projectId="project" graph={{ projectId: "project", revision: 1, layoutRevision: 1, nodes: [], edges: [] }}
      kind="all" initialTab="existing" creations={[]} pending={false} onChoose={vi.fn()} onUpload={vi.fn()} onClose={vi.fn()} onRetry={vi.fn()} {...props} />
  </QueryClientProvider>);
}
beforeEach(() => {
  sessionStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

it("关闭再回到原资源批次只重放未确认命令，保留后续原文件", async () => {
  const cache: CanvasUploadCache = new Map();
  const close = vi.fn();
  const calls: { name: string; id: string; file?: File | undefined }[] = [];
  const onUpload = async ({ row, save }: CanvasUploadAttempt) => {
    calls.push({ name: row.name, id: row.id, file: row.file });
    if (calls.length === 2) {
      save({ command: { type: "import_reference_image", mutationId: row.id, fileId: "signed", placement: "canvas", position: { x: 25, y: 50 } } });
      throw new Error("回执未收到");
    }
    if (calls.length === 3) expect(row.command).toMatchObject({ mutationId: calls[1]?.id, position: { x: 25, y: 50 } });
  };
  const props = { initialTab: "upload" as const, uploadCache: cache, onUpload, onClose: close };
  const files = ["领型.png", "腰线.png", "裙摆.png"].map(name => new File(["garment"], name, { type: "image/png" }));
  const first = openPicker(props);
  fireEvent.change(screen.getByLabelText("选择上传资源"), { target: { files } });
  await screen.findByText("回执未收到");
  expect(screen.getByText("已导入 1 / 3 个文件")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "确认上次导入" })).toBeNull();
  first.unmount();
  const other = openPicker({ ...props, uploadTarget: "other" });
  expect(screen.queryByRole("region", { name: "本次文件导入" })).toBeNull();
  other.unmount();
  openPicker(props);
  expect(calls).toHaveLength(2);
  const resume = screen.getByRole("button", { name: "继续导入剩余文件" });
  fireEvent.click(resume); fireEvent.click(resume);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(calls.map(call => call.name)).toEqual(["领型.png", "腰线.png", "腰线.png", "裙摆.png"]);
  expect(calls[2]?.id).toBe(calls[1]?.id);
  expect(calls[3]?.file).toBe(files[2]);
  expect(cache.size).toBe(0);
});

it("刷新保留可确认的命令与待选文件名，跳过未提交文件不会跳过回执", async () => {
  const close = vi.fn();
  const calls: string[] = [];
  const onUpload = async ({ row, save }: CanvasUploadAttempt) => {
    calls.push(row.name);
    if (calls.length === 1) {
      save({ command: { type: "import_reference_image", mutationId: row.id, fileId: "bound", placement: "canvas" } });
      throw new Error("连接中断");
    }
    if (row.command) return;
    if (!row.file) throw new Error("请重新选择本机文件");
  };
  const props = { initialTab: "upload" as const, onUpload, onClose: close };
  const first = openPicker(props);
  const files = ["正面.png", "背面.png", "细节.png"].map(name => new File(["cloth"], name, { type: "image/png", lastModified: 1 }));
  fireEvent.change(screen.getByLabelText("选择上传资源"), { target: { files } });
  await screen.findByText("连接中断");
  first.unmount();
  openPicker(props);
  expect(screen.queryByRole("button", { name: "跳过 正面.png" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "跳过 背面.png" }));
  fireEvent.change(screen.getByLabelText("选择上传资源"), { target: { files: [files[2]] } });
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(calls).toEqual(["正面.png", "正面.png", "细节.png"]);
});

it("单个已签名文件可以从修改时间或名称不同的备份重选，并保留原 fileId 供后续核验", async () => {
  const close = vi.fn();
  const original = new File(["pattern"], "衬衫.png", { lastModified: 10, type: "image/png" });
  const copy = new File(["pattern"], "衬衫-备份.png", { lastModified: 20, type: "image/png" });
  const onUpload = vi.fn(async ({ row, save }: CanvasUploadAttempt) => {
    if (!row.fileId) {
      save({ fileId: "original-hash-bound-file", putPending: true });
      throw new Error("直传回执丢失");
    }
    expect(row.fileId).toBe("original-hash-bound-file");
    expect(row.file).toBe(copy);
  });
  const props = { initialTab: "upload" as const, onUpload, onClose: close };
  const first = openPicker(props);
  fireEvent.change(screen.getByLabelText("选择上传资源"), { target: { files: [original] } });
  await screen.findByText("直传回执丢失");
  first.unmount(); openPicker(props);
  fireEvent.change(screen.getByLabelText("选择上传资源"), { target: { files: [copy] } });
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(onUpload).toHaveBeenCalledTimes(2);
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
