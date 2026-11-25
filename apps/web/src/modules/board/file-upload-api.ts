import { privateFetch as fetch, privateRequestSignal } from "../auth/private-fetch";
import { readErrorMessage } from "../auth/auth-api";
import { abortableDelay } from "../abortable-delay";
import { isTransientGatewayResponse } from "../transient-response";
import { userFacingError } from "../../components/user-facing-error";
import { isFileUrl } from "../file-download";

export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

export type FileProcessingStatus =
  "PENDING" | "PROCESSING" | "READY" | "FAILED";

export interface UploadedFile {
  readonly error: string | null;
  readonly height: number | null;
  readonly id: string;
  readonly mimeType: string;
  readonly name: string;
  readonly size: number;
  readonly status: FileProcessingStatus;
  readonly thumbnail1024Url: string | null;
  readonly thumbnail256Url: string | null;
  readonly width: number | null;
}

interface SignUploadResponse {
  readonly deduplicated: boolean;
  readonly file: UploadedFile;
  readonly upload: {
    readonly headers: Readonly<Record<string, string>>;
    readonly method: "PUT";
    readonly url: string;
  } | null;
}

const UPLOAD_SIGN_RETRY_DELAYS_MS = [750, 1_500, 3_000];
const UPLOAD_SERVICE_UNAVAILABLE = "上传服务暂时不可用，请稍后重新上传";
const CONTROL_TIMEOUT_MS = 30_000;
const UPLOAD_IDLE_MS = 90_000;

async function uploadControl<T>(caller: AbortSignal | undefined, timeoutMessage: string, read: (signal: AbortSignal) => Promise<T>) {
  const deadline = new AbortController();
  const signal = AbortSignal.any([privateRequestSignal(caller), deadline.signal]);
  signal.throwIfAborted();
  const timer = setTimeout(() => deadline.abort(new Error(timeoutMessage)), CONTROL_TIMEOUT_MS);
  try {
    const result = await read(signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function checkedFile(file: UploadedFile | null | undefined, expectedId?: string): UploadedFile {
  if (!file || typeof file.id !== "string" || !file.id.trim() || (expectedId !== undefined && file.id !== expectedId) ||
    !["PENDING", "PROCESSING", "READY", "FAILED"].includes(file.status)) {
    throw new Error("文件状态回执无效，请重新确认上传。");
  }
  return file;
}


export function imageMimeType(file: File): string {
  const declared = file.type.toLowerCase();
  if (declared && declared !== "application/octet-stream") {
    return declared;
  }
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  return (
    {
      heic: "image/heic",
      heif: "image/heif",
      jpeg: "image/jpeg",
      jpg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      mp4: "video/mp4",
      webm: "video/webm",
    }[extension ?? ""] ?? ""
  );
}

export function validateImage(file: File): string | null {
  if (!ACCEPTED_IMAGE_TYPES.has(imageMimeType(file))) {
    return "仅支持 JPG、PNG、WebP 或 HEIC 图片";
  }
  if (file.size === 0) return "图片是空文件，请重新选择。";
  if (file.size > MAX_IMAGE_BYTES) {
    return "图片不能超过 50MB";
  }
  return null;
}

export async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

export async function signImageUpload(
  projectId: string,
  file: File,
  signal?: AbortSignal,
): Promise<SignUploadResponse> {
  const requestSignal = privateRequestSignal(signal);
  requestSignal.throwIfAborted();
  const body = JSON.stringify({
    mimeType: imageMimeType(file),
    name: file.name,
    projectId,
    sha256: await sha256Hex(file),
    size: file.size,
  });
  return uploadControl(requestSignal, "获取上传地址超时，请重试。", signal => requestSignature(body, signal));
}

async function requestSignature(body: string, requestSignal: AbortSignal): Promise<SignUploadResponse> {
  // Signing is deduplicated by account and SHA256; transient proxy failures can
  // safely retry the same request without uploading the original file again.
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetch("/api/files/sign-upload", {
        signal: requestSignal,
        method: "POST",
        body,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      });
    } catch (error) {
      requestSignal.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
      const delayMs = UPLOAD_SIGN_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined) {
        throw new Error(UPLOAD_SERVICE_UNAVAILABLE, { cause: error });
      }
      await abortableDelay(delayMs, requestSignal);
      continue;
    }
    if (response.ok) {
      const result = await response.json() as SignUploadResponse;
      checkedFile(result?.file);
      if (result.upload && (result.upload.method !== "PUT" || !isFileUrl(result.upload.url) || !result.upload.headers)) {
        throw new Error("上传地址回执无效，请重试。");
      }
      return result;
    }

    const retryable = isTransientGatewayResponse(response);
    const delayMs = UPLOAD_SIGN_RETRY_DELAYS_MS[attempt];
    if (!retryable || delayMs === undefined) {
      throw new Error(await readErrorMessage(
        response,
        retryable ? UPLOAD_SERVICE_UNAVAILABLE : "获取上传签名失败",
      ));
    }
    await response.body?.cancel();
    await abortableDelay(delayMs, requestSignal);
  }
}

export async function putOriginal(
  upload: NonNullable<SignUploadResponse["upload"]>,
  file: File,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: { loaded: number; total: number; lengthComputable: boolean }) => void;
  },
): Promise<void> {
  const signal = privateRequestSignal(options?.signal);
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let lastBytes = 0;
    let idle: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(idle);
      signal.removeEventListener("abort", abort);
      xhr.upload.onprogress = null;
      xhr.onload = xhr.onerror = xhr.onabort = null;
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const stop = (reason: unknown) => { fail(reason); xhr.abort(); };
    const abort = () => stop(signal.reason);
    const watchProgress = () => {
      clearTimeout(idle);
      idle = setTimeout(() => stop(new Error("原图上传长时间没有进度，请检查网络后重试。")), UPLOAD_IDLE_MS);
    };
    xhr.open(upload.method, upload.url);
    // 只发送签名返回的头；浏览器自行设置 Content-Length，不附加账号凭据。
    for (const [name, value] of Object.entries(upload.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.loaded > lastBytes) {
        lastBytes = event.loaded;
        watchProgress();
      }
      options?.onProgress?.({ loaded: event.loaded, total: event.total, lengthComputable: event.lengthComputable });
    };
    xhr.onload = () => {
      if (signal.aborted) { fail(signal.reason); return; }
      if (xhr.status >= 200 && xhr.status < 300) { cleanup(); resolve(); }
      else fail(new Error("原图直传失败，请检查网络后重试"));
    };
    xhr.onerror = () => fail(new Error("原图直传失败，请检查网络后重试"));
    xhr.onabort = () => fail(signal.reason ?? new DOMException("已取消上传", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    watchProgress();
    try { xhr.send(file); } catch (error) { fail(error); }
  });
}

export async function completeUpload(fileId: string, signal?: AbortSignal): Promise<UploadedFile> {
  return uploadControl(signal, "确认上传超时，重新选择同一文件可继续。", async requestSignal => {
    const response = await fetch(`/api/files/${encodeURIComponent(fileId)}/complete`, {
      method: "POST", signal: requestSignal, credentials: "include",
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, "确认上传失败"));
    return checkedFile(await response.json(), fileId);
  });
}

export async function fetchUploadedFile(fileId: string, signal?: AbortSignal): Promise<UploadedFile> {
  return uploadControl(signal, "读取文件状态超时，请重试。", async requestSignal => {
    const response = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
      cache: "no-store", signal: requestSignal, credentials: "include",
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, "读取图片状态失败"));
    return checkedFile(await response.json(), fileId);
  });
}

export async function waitForThumbnail(
  fileId: string,
  initial?: UploadedFile,
  timeoutMs = 60_000,
  signal?: AbortSignal,
): Promise<UploadedFile> {
  const deadline = new AbortController();
  const requestSignal = AbortSignal.any([privateRequestSignal(signal), deadline.signal]);
  requestSignal.throwIfAborted();
  const timeoutError = new Error("等待缩略图超时，请稍后继续确认文件状态。");
  if (!(timeoutMs > 0)) throw timeoutError;
  const timer = Number.isFinite(timeoutMs)
    ? setTimeout(() => deadline.abort(timeoutError), timeoutMs)
    : undefined;
  try {
    let current = initial ? checkedFile(initial, fileId) : await fetchUploadedFile(fileId, requestSignal);
    while (current.status !== "READY") {
      if (current.status === "FAILED") {
        throw new Error(userFacingError(current.error, "缩略图处理失败，请重新上传图片。"));
      }
      await abortableDelay(350, requestSignal);
      current = await fetchUploadedFile(fileId, requestSignal);
    }
    requestSignal.throwIfAborted();
    return current;
  } catch (error) {
    requestSignal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
