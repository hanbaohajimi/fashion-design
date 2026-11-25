import { completeUpload, fetchUploadedFile, imageMimeType, putOriginal, signImageUpload, validateImage, waitForThumbnail } from "../file-upload-api";
import type { CanvasUploadAttempt } from "./use-canvas-upload-batch";

export async function prepareCanvasUpload(projectId: string, { row, signal, progress, save }: CanvasUploadAttempt, kind: "all" | "image" | "video") {
  // If the PUT response was lost, a new signature checks the same checksum-bound
  // object. After a reload we can still confirm a completed PUT without local bytes.
  let file = row.fileId && !row.putPending ? await fetchUploadedFile(row.fileId, signal) : null;
  if (!row.file && row.fileId && row.putPending) file = await completeUpload(row.fileId, signal);
  if (!file || file.status === "FAILED") {
    if (!row.file) {
      save({ putPending: true });
      throw new Error(`请重新选择 ${row.name}`);
    }
    const video = ["video/mp4", "video/webm"].includes(imageMimeType(row.file));
    if (kind === "video" && !video) throw new Error("请选择MP4或WebM视频");
    if (video && kind !== "image") {
      if (row.file.size > 100 * 1024 * 1024) throw new Error("视频不能超过100MB");
    } else {
      const error = validateImage(row.file);
      if (error) throw new Error(error);
    }
    if (!row.file.size) throw new Error("文件为空");
    const signed = await signImageUpload(projectId, row.file, signal);
    if (row.fileId && signed.file.id !== row.fileId) {
      // The API binds file IDs to the owner's SHA-256. A matching filename and
      // length alone cannot replace the original file of an interrupted PUT.
      save({ file: undefined, putPending: true });
      throw new Error("所选文件内容与原文件不一致，请重新选择原文件。");
    }
    file = signed.file;
    save({ fileId: file.id, putPending: Boolean(signed.upload) });
    if (signed.upload) {
      await putOriginal(signed.upload, row.file, { signal, onProgress: event => {
        if (event.total > 0) progress(Math.round(event.loaded / event.total * 100));
      } });
      // A repair can sign a PUT for an already READY row. The server must verify
      // this specific upload even when that older status says the image is ready.
      file = await completeUpload(file.id, signal);
    } else if (file.status === "PENDING") {
      file = await completeUpload(file.id, signal);
    }
  } else if (file.status === "PENDING") {
    file = await completeUpload(file.id, signal);
  }
  save({ fileId: file.id, putPending: false });
  return file.status === "READY" ? file : waitForThumbnail(file.id, file, undefined, signal);
}
