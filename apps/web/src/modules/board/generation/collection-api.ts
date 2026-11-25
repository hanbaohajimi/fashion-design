import { privateFetch as fetch } from "../../auth/private-fetch";
import type { CollectionDirectoryPage } from "@fashion/shared";
import { markMotion } from "../../../components/motion/events";
import type {
  CollectionLookSummary,
  CollectionDetail,
  CollectionDna,
  GarmentType,
  CollectionLook,
  CollectionVariationAxis,
  UpdateDnaInput,
} from "./collection-types";

interface ErrorBody {
  readonly code?: string;
  readonly message?: string;
  readonly currentName?: string;
}

export const collectionKeys = {
  all: ["collections"] as const,
  list: (projectId: string) => ["collections", { projectId }] as const,
};

export class CollectionApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
    readonly currentName?: string,
  ) {
    super(message);
    this.name = "CollectionApiError";
  }
}

async function apiError(
  response: Response,
  fallback: string,
): Promise<CollectionApiError> {
  try {
    const body = (await response.json()) as ErrorBody;
    return new CollectionApiError(
      body.message ?? fallback,
      body.code ?? "COLLECTION_REQUEST_FAILED",
      response.status,
      typeof body.currentName === "string" ? body.currentName : undefined,
    );
  } catch {
    return new CollectionApiError(fallback, "COLLECTION_REQUEST_FAILED", response.status);
  }
}

export async function createCollection(
  heroAssetId: string,
  sourceGarmentType?: GarmentType,
  options: { name?: string; projectId?: string; signal?: AbortSignal; deferExtraction?: boolean } = {},
): Promise<CollectionDetail> {
  const response = await fetch("/api/collections", {
    method: "POST",
    body: JSON.stringify({
      heroAssetId,
      ...(sourceGarmentType ? { sourceGarmentType } : {}),
      ...(options.name?.trim() ? { name: options.name.trim() } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
    }),
    ...(options.signal ? { signal: options.signal } : {}),
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(options.deferExtraction ? { Prefer: "respond-async" } : {}) },
  });
  if (!response.ok) {
    throw await apiError(response, "系列创建失败，请稍后重试");
  }
  const collection = (await response.json()) as CollectionDetail;
  markMotion(`collection:${collection.id}`, "seal");
  return collection;
}

export async function updateCollection(
  collectionId: string,
  sourceGarmentType: GarmentType | null,
): Promise<CollectionDetail> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ sourceGarmentType }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    },
  );
  if (!response.ok) {
    throw await apiError(response, "核心款类型保存失败");
  }
  return (await response.json()) as CollectionDetail;
}

/** Rename only the title, comparing the exact previously read name independently of DNA and garment type. */
export async function renameCollection(collectionId: string, name: string, expectedName: string, signal?: AbortSignal): Promise<CollectionDetail> {
  const target = name.trim();
  const response = await fetch(`/api/collections/${encodeURIComponent(collectionId)}`, {
    method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: target, expectedName }), ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await apiError(response, "系列名称保存失败，请重试。");
  const result = await response.json() as CollectionDetail;
  if (result?.id !== collectionId || result.name !== target)
    throw new CollectionApiError("尚未取得本次改名的有效回执，请重试。", "COLLECTION_NAME_RECEIPT_INVALID");
  return result;
}

export async function importDesignAsset(
  projectId: string,
  fileId: string,
  signal?: AbortSignal,
): Promise<{ readonly id: string }> {
  const response = await fetch("/api/design-assets/import", {
    method: "POST",
    ...(signal ? { signal } : {}),
    body: JSON.stringify({ fileId, projectId }),
    credentials: "include",
    headers: { "Content-Type": "application/json" },
  });
  if (!response.ok) {
    throw await apiError(response, "上传图片导入设计资产失败");
  }
  return (await response.json()) as { readonly id: string };
}

export async function fetchCollection(
  collectionId: string,
  signal?: AbortSignal,
): Promise<CollectionDetail> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}`,
    { cache: "no-store", credentials: "include", ...(signal ? { signal } : {}) },
  );
  if (!response.ok) {
    throw await apiError(response, "系列 DNA 读取失败");
  }
  return (await response.json()) as CollectionDetail;
}

export async function fetchCollectionDirectory(projectId: string, options: { q: string; cursor: string | null }, signal: AbortSignal): Promise<CollectionDirectoryPage> {
  const query = new URLSearchParams({ projectId, view: "directory", limit: "30" });
  if (options.q) query.set("q", options.q);
  if (options.cursor) query.set("cursor", options.cursor);
  const response = await fetch(`/api/collections?${query.toString()}`, {
    cache: "no-store",
    credentials: "include",
    signal,
  });
  if (!response.ok) {
    throw await apiError(response, "系列列表读取失败");
  }
  const data = await response.json() as CollectionDirectoryPage | CollectionDetail[];
  if (!Array.isArray(data)) return data;
  // Older API deployments return a complete array and ignore directory filters.
  const term = options.q.toLocaleLowerCase();
  return { items: data.filter(item => item.projectId === projectId && (
    item.name.toLocaleLowerCase().includes(term) || item.sourceGarmentType?.label.toLocaleLowerCase().includes(term)
  )).map(item => ({ id: item.id, name: item.name, heroAssetId: item.hero.assetId,
    previewUrl: item.hero.thumbnailUrl ?? item.hero.url, garmentTypeLabel: item.sourceGarmentType?.label ?? null,
    lookCount: null, updatedAt: item.updatedAt })), nextCursor: null };
}

export type HeroSeries = Pick<CollectionDetail, "id" | "name" | "projectId"> & { heroAssetId: string };

export async function collectionForHero(projectId: string, heroAssetId: string, signal: AbortSignal): Promise<HeroSeries | null> {
  const query = new URLSearchParams({ projectId, view: "identity" });
  const response = await fetch(`/api/collections/by-hero/${encodeURIComponent(heroAssetId)}?${query}`, {
    cache: "no-store", credentials: "include", signal,
  });
  if (!response.ok) throw await apiError(response, "暂时无法核对这张核心款的系列");
  const body = await response.text();
  const record = body ? JSON.parse(body) as HeroSeries | CollectionDetail | null : null;
  if (!record) return null;
  if (!record.id || record.projectId !== projectId || ("heroAssetId" in record ? record.heroAssetId : record.hero?.assetId) !== heroAssetId)
    throw new Error("未取得当前项目这张核心款的系列记录。");
  return { id: record.id, name: record.name, projectId, heroAssetId };
}

export async function updateCollectionDna(
  collectionId: string,
  input: UpdateDnaInput,
  signal?: AbortSignal,
): Promise<CollectionDna> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}/dna`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    },
  );
  if (!response.ok) {
    throw await apiError(response, "DNA 自动保存失败");
  }
  return (await response.json()) as CollectionDna;
}

export async function retryCollectionDna(collectionId: string, expectedUpdatedAt: string, signal?: AbortSignal): Promise<CollectionDna> {
  const response = await fetch(`/api/collections/${encodeURIComponent(collectionId)}/dna/extraction`, {
    method: "POST", credentials: "include", ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedUpdatedAt }),
  });
  if (!response.ok) throw await apiError(response, "系列提取暂时无法重试");
  return await response.json() as CollectionDna;
}

export async function createCollectionLook(
  collectionId: string,
  variationAxis: CollectionVariationAxis,
  prompt?: string,
  garmentType?: GarmentType,
  slotKey?: string,
  idempotencyKey: string = crypto.randomUUID(),
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}/looks`,
    {
      method: "POST",
      body: JSON.stringify({
        variationAxis,
        ...(garmentType ? { garmentType } : {}),
        ...(slotKey ? { slotKey } : {}),
        ...(prompt?.trim() ? { prompt: prompt.trim() } : {}),
      }),
      credentials: "include",
      ...(signal ? { signal } : {}),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
    },
  );
  if (!response.ok) {
    throw await apiError(response, "系列 Look 生成任务创建失败");
  }
  const body = (await response.json()) as { readonly task_id?: unknown } | null;
  if (typeof body?.task_id !== "string" || !body.task_id.trim()) {
    throw new CollectionApiError("扩展款提交结果待确认，请重试原请求", "MISSING_TASK_RECEIPT");
  }
  return body.task_id;
}

export async function fetchCollectionConsistency(
  collectionId: string,
  signal?: AbortSignal,
): Promise<CollectionLookSummary> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}/consistency?view=looks`,
    { cache: "no-store", credentials: "include", ...(signal ? { signal } : {}) },
  );
  if (!response.ok) {
    throw await apiError(response, "系列参考相似度读取失败");
  }
  const { looks, referenceLabel } = await response.json() as CollectionLookSummary;
  return { looks, referenceLabel };
}

export async function retryCollectionLookAnalysis(
  collectionId: string,
  assetId: string,
  expectedUpdatedAt: string,
  signal: AbortSignal,
): Promise<CollectionLook> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}/looks/${encodeURIComponent(assetId)}/similarity/retry`,
    {
      method: "POST", credentials: "include", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedUpdatedAt }),
    },
  );
  if (!response.ok) throw await apiError(response, "相似度分析暂时无法重试");
  const look = await response.json() as CollectionLook | null;
  if (look?.assetId !== assetId || look.isHero !== false || !look.analysisUpdatedAt ||
    !(Date.parse(look.analysisUpdatedAt) >= Date.parse(expectedUpdatedAt)) ||
    !["pending", "running", "ready", "failed"].includes(look.analysisStatus) ||
    !(look.similarityScore === null || Number.isFinite(look.similarityScore))) {
    throw new CollectionApiError("尚未取得这款服装的分析回执", "INVALID_LOOK_ANALYSIS_RECEIPT");
  }
  return look;
}

export async function forceKeepCollectionLook(
  collectionId: string,
  assetId: string,
): Promise<CollectionLook> {
  const response = await fetch(
    `/api/collections/${encodeURIComponent(collectionId)}/looks/${encodeURIComponent(assetId)}/keep`,
    {
      method: "PATCH",
      body: JSON.stringify({ force: true }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    },
  );
  if (!response.ok) {
    throw await apiError(response, "强制保留 Look 失败");
  }
  return (await response.json()) as CollectionLook;
}
