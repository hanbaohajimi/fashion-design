import { readErrorMessage } from "./auth/auth-api";
import { privateFetch, privateRequestSignal } from "./auth/private-fetch";

export class FileDownloadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "FileDownloadError";
  }
}

export function fileExpiryLabel(file: { id: string; status: string; expiresAt: string | null }, now: number, gone: ReadonlySet<string>) {
  if (file.expiresAt && Date.parse(file.expiresAt) <= now) return "已过期";
  return file.status === "expired" || gone.has(file.id) ? "已失效" : null;
}

export function isFileUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.trim() !== value || value.includes("\\")) return false;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

/** Only signing has a deadline. The browser streams the attachment independently. */
export async function downloadFile(path: string, requestSignal: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(20_000);
  const signal = privateRequestSignal(AbortSignal.any([requestSignal, timeout]));
  try {
    const response = await privateFetch(path, { credentials: "include", cache: "no-store", signal });
    if (!response.ok) throw new FileDownloadError(await readErrorMessage(response, "下载暂未开始，请重试。"), response.status);
    const ticket: unknown = await response.json();
    signal.throwIfAborted();
    if (!ticket || typeof ticket !== "object" || !("url" in ticket) || !isFileUrl(ticket.url)
      || !("fileName" in ticket) || typeof ticket.fileName !== "string" || !ticket.fileName.trim()) {
      throw new Error("下载地址无效，请重试。");
    }
    const link = document.createElement("a");
    link.href = ticket.url;
    link.download = ticket.fileName;
    link.rel = "noreferrer";
    document.body.append(link);
    try { link.click(); } finally { link.remove(); }
  } catch (error) {
    if (timeout.aborted && signal.reason === timeout.reason) throw new Error("获取下载地址超时，请重试。");
    signal.throwIfAborted();
    throw error;
  }
}
