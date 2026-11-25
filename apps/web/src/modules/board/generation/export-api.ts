import { privateFetch as fetch } from "../../auth/private-fetch";
export type ExportFormat = "jpg" | "pdf" | "png" | "webp";
export type ExportQuality = "high" | "standard";
export type ExportAspect = "landscape" | "original" | "portrait" | "square";
export type ExportStatus =
  "expired" | "failed" | "queued" | "running" | "succeeded";

export interface ExportCapabilities {
  readonly downloadLinkHours: number;
}

export interface ExportJob {
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly downloadUrl?: string | null;
  readonly error: {
    readonly code: string | null;
    readonly message: string;
  } | null;
  readonly expiresAt: string | null;
  readonly fileName: string | null;
  readonly format: ExportFormat;
  readonly aspect: ExportAspect;
  readonly id: string;
  readonly lookbookVersion?: { readonly collectionName: string; readonly lookCount: number } | null;
  readonly maxEdge: number | null;
  readonly mimeType: string;
  readonly quality: ExportQuality;
  readonly retryAllowed?: boolean;
  readonly sizeBytes: number | null;
  readonly status: ExportStatus;
}

export function invalidateExport(job: ExportJob, error: ExportJob["error"] = null): ExportJob {
  return { ...job, status: "expired", downloadUrl: null, retryAllowed: true, error };
}

export type ExportSource =
  | {
      readonly assetId: string;
      readonly name?: string;
      readonly previewUrl: string;
      readonly type: "asset";
    }
  | {
      readonly collectionId: string;
      readonly name: string;
      readonly previewUrl: string;
      readonly type: "collection";
    };

export class ExportApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ExportApiError";
  }
}

// Queue receipts and signed URLs are small JSON responses. Rendering and the
// subsequent file transfer run independently of this request timeout.
function exportRequestSignal(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function fetchExportCapabilities(): Promise<ExportCapabilities> {
  const response = await fetch("/api/exports/capabilities", {
    cache: "no-store",
    credentials: "include",
    signal: exportRequestSignal(),
  });
  if (!response.ok) {
    throw await apiError(response, "导出权限读取失败");
  }
  return (await response.json()) as ExportCapabilities;
}

export async function createExport(
  source: ExportSource,
  format: ExportFormat,
  quality: ExportQuality,
  aspect: ExportAspect = "original",
  requestKey?: string,
  signal?: AbortSignal,
): Promise<ExportJob> {
  const body =
    source.type === "asset"
      ? {
          assetId: source.assetId,
          format,
          quality,
          aspect,
          sourceType: "asset",
        }
      : {
          collectionId: source.collectionId,
          format: "pdf",
          quality: "standard",
          sourceType: "collection",
        };
  const response = await fetch("/api/exports", {
    signal: exportRequestSignal(signal),
    method: "POST",
    body: JSON.stringify(body),
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(requestKey ? { "Idempotency-Key": requestKey } : {}) },
  });
  if (!response.ok) {
    throw await apiError(response, "导出任务创建失败");
  }
  return (await response.json()) as ExportJob;
}

export async function listExportJobs(projectId: string, sourceType: "asset" | "collection", sourceId: string, signal?: AbortSignal): Promise<{ items: ExportJob[] }> {
  const query = new URLSearchParams({ projectId, sourceType, sourceId, page: "1", limit: "20" });
  const response = await fetch(`/api/exports?${query}`, { credentials: "include", cache: "no-store", signal: exportRequestSignal(signal) });
  if (!response.ok) throw await apiError(response, "最近导出任务读取失败");
  return response.json() as Promise<{ items: ExportJob[] }>;
}

export async function fetchExportJob(exportId: string, signal?: AbortSignal): Promise<ExportJob> {
  const response = await fetch(`/api/exports/${encodeURIComponent(exportId)}`, {
    cache: "no-store",
    credentials: "include",
    signal: exportRequestSignal(signal),
  });
  if (!response.ok) {
    throw await apiError(response, "导出状态读取失败");
  }
  const job = (await response.json()) as ExportJob | null;
  if (job?.id !== exportId) throw new ExportApiError("未能确认所选的导出记录，请重新读取。", "EXPORT_RECEIPT_MISMATCH");
  return job;
}

export async function downloadExport(job: ExportJob, signal: AbortSignal) {
  const response = await fetch(`/api/exports/${encodeURIComponent(job.id)}/download`, {
    credentials: "include", cache: "no-store", signal: exportRequestSignal(signal),
  });
  if (!response.ok) throw await apiError(response, "下载暂未开始，请重试");
  const ticket = await response.json() as { url?: string };
  signal.throwIfAborted();
  if (!ticket.url) throw new Error("未取得下载地址");
  const url = new URL(ticket.url, window.location.origin);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("下载地址无效");
  const link = document.createElement("a");
  link.href = url.href;
  link.download = job.fileName ?? "";
  link.rel = "noreferrer";
  link.click();
}

async function apiError(
  response: Response,
  fallback: string,
): Promise<ExportApiError> {
  try {
    const body = (await response.json()) as {
      readonly code?: string;
      readonly message?: string;
    };
    return new ExportApiError(
      body.message ?? fallback,
      body.code ?? "EXPORT_REQUEST_FAILED",
      response.status,
    );
  } catch {
    return new ExportApiError(fallback, "EXPORT_REQUEST_FAILED", response.status);
  }
}
