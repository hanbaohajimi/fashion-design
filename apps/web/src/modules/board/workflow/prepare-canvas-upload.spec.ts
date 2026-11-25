// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { completeUpload, fetchUploadedFile, putOriginal, signImageUpload, waitForThumbnail, type UploadedFile } from "../file-upload-api";
import { prepareCanvasUpload } from "./prepare-canvas-upload";
import type { CanvasUploadAttempt, CanvasUploadRow } from "./use-canvas-upload-batch";

vi.mock("../file-upload-api", async load => ({
  ...await load<typeof import("../file-upload-api")>(), signImageUpload: vi.fn(), putOriginal: vi.fn(),
  completeUpload: vi.fn(), fetchUploadedFile: vi.fn(), waitForThumbnail: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());

const file: UploadedFile = {
  id: "file-a", name: "面料.png", mimeType: "image/png", size: 1, status: "READY",
  width: 1, height: 1, thumbnail256Url: null, thumbnail1024Url: null, error: null,
};
const put = { method: "PUT" as const, headers: {}, url: "/signed" };
function attempt(patch: Partial<CanvasUploadRow> = {}): CanvasUploadAttempt {
  const row: CanvasUploadRow = { id: crypto.randomUUID(), name: file.name, size: 1, modified: 1, mime: file.mimeType,
    file: new File(["x"], file.name, { type: file.mimeType }), ...patch };
  return { row, signal: new AbortController().signal, progress: vi.fn(), save: values => Object.assign(row, values) };
}

it("旧 READY 的修复 PUT 丢回执，刷新后只确认原文件", async () => {
  const entry = attempt();
  vi.mocked(signImageUpload).mockResolvedValue({ file, deduplicated: true, upload: put });
  vi.mocked(putOriginal).mockRejectedValue(new Error("上传回执中断"));
  await expect(prepareCanvasUpload("project", entry, "all")).rejects.toThrow("上传回执中断");
  expect(entry.row).toMatchObject({ fileId: file.id, putPending: true });
  const reopened = attempt({ ...entry.row, file: undefined });
  vi.mocked(completeUpload).mockResolvedValue(file);
  await expect(prepareCanvasUpload("project", reopened, "all")).resolves.toBe(file);
  expect(completeUpload).toHaveBeenCalledExactlyOnceWith(file.id, reopened.signal);
  expect(putOriginal).toHaveBeenCalledOnce();
  expect(signImageUpload).toHaveBeenCalledOnce();
  expect(fetchUploadedFile).not.toHaveBeenCalled();
});

it("已知 fileId 的同名同长重选必须仍对应原摘要，拒绝替换内容", async () => {
  const entry = attempt({ fileId: file.id, putPending: true });
  vi.mocked(signImageUpload).mockResolvedValue({ file: { ...file, id: "different-hash-file" }, deduplicated: false, upload: put });
  await expect(prepareCanvasUpload("project", entry, "image")).rejects.toThrow("文件内容与原文件不一致");
  expect(entry.row).toMatchObject({ fileId: file.id, putPending: true, file: undefined });
  expect(putOriginal).not.toHaveBeenCalled();
  expect(completeUpload).not.toHaveBeenCalled();
});

it("直接恢复正在处理的原文件，缩略图就绪后再将素材交给画布", async () => {
  const entry = attempt({ fileId: file.id, file: undefined });
  const processing = { ...file, status: "PROCESSING" as const };
  vi.mocked(fetchUploadedFile).mockResolvedValue(processing);
  vi.mocked(waitForThumbnail).mockResolvedValue(file);
  await expect(prepareCanvasUpload("project", entry, "image")).resolves.toBe(file);
  expect(waitForThumbnail).toHaveBeenCalledExactlyOnceWith(file.id, processing, undefined, entry.signal);
  expect(signImageUpload).not.toHaveBeenCalled();
});
