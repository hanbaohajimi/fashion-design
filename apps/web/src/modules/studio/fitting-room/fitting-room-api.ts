import type {
  FittingAccountModel, FittingBoundModel, FittingFrontCreate, FittingFrontLookup, FittingFrontView, FittingImageView,
  FittingItemAdd, FittingModelBind, FittingModelSave, FittingOrbitCreate, FittingOrbitPlayerData,
  FittingOrbitView, FittingPage, FittingProjectImage, FittingRoomSummary, OutfitSaveInput, OutfitView,
  WardrobeItemView,
} from "@fashion/shared";
import { readErrorMessage } from "../../auth/auth-api";
import { privateFetch } from "../../auth/private-fetch";
import { signImageUpload, putOriginal, completeUpload, waitForThumbnail } from "../../board/file-upload-api";
import { importDesignAsset } from "../../board/generation/collection-api";

const base = (project: string) => `/api/projects/${encodeURIComponent(project)}/fitting-room`;
async function read<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await privateFetch(url, { ...(signal ? { signal } : {}), cache: "no-store" });
  if (!response.ok) throw new Error(await readErrorMessage(response, "试衣间资料读取失败，请重试。"));
  return response.json() as Promise<T>;
}
async function send<T>(url: string, body: object, method = "POST"): Promise<T> {
  const response = await privateFetch(url, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, "操作未完成，请重试。"));
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
const imageQuery = (kind: FittingProjectImage["kind"], usage: "garment" | "model", cursor?: string) =>
  new URLSearchParams({ kind, usage, ...(cursor ? { cursor } : {}) });

export const fittingRoomApi = {
  summary: (project: string, signal?: AbortSignal) => read<FittingRoomSummary>(base(project), signal),
  images: (project: string, kind: FittingProjectImage["kind"], usage: "garment" | "model", signal: AbortSignal, cursor?: string) =>
    read<FittingPage<FittingImageView>>(`${base(project)}/images?${imageQuery(kind, usage, cursor)}`, signal),
  image: (project: string, image: FittingProjectImage, signal: AbortSignal) =>
    read<FittingImageView>(`${base(project)}/images/${image.kind}/${encodeURIComponent(image.id)}`, signal),
  add: (project: string, body: FittingItemAdd) => send<WardrobeItemView>(`${base(project)}/items`, body),
  saveOutfit: (project: string, body: OutfitSaveInput) => send<OutfitView>(`${base(project)}/outfits`, body),
  models: (signal: AbortSignal, cursor?: string) => read<FittingPage<FittingAccountModel>>(
    "/api/fitting-room/models" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""), signal),
  saveModel: (body: FittingModelSave) => send<FittingAccountModel>("/api/fitting-room/models", body),
  archiveModel: (id: string, requestKey: string) =>
    send<undefined>(`/api/fitting-room/models/${encodeURIComponent(id)}/archive`, { requestKey }, "PATCH"),
  bindModel: (project: string, body: FittingModelBind) => send<FittingBoundModel>(`${base(project)}/models/bind`, body),
  boundModel: (project: string, id: string, signal: AbortSignal) =>
    read<FittingBoundModel>(`${base(project)}/models/${encodeURIComponent(id)}`, signal),
  async front(project: string, { modelAssetId, selectionHash, tryOnId }: FittingFrontLookup, signal: AbortSignal): Promise<FittingFrontView | null> {
    const query = new URLSearchParams({ modelAssetId, selectionHash, ...(tryOnId ? { tryOnId } : {}) });
    const response = await privateFetch(`${base(project)}/front?${query}`, { cache: "no-store", signal });
    if (!response.ok) throw new Error(await readErrorMessage(response, "试穿记录读取失败，请重试。"));
    const text = await response.text();
    return text ? JSON.parse(text) as FittingFrontView | null : null;
  },
  tryOn: (project: string, body: FittingFrontCreate) => send<FittingFrontView>(`${base(project)}/front`, body),
  orbit: (project: string, body: FittingOrbitCreate) => send<FittingOrbitView>(`${base(project)}/orbits`, body),
  player: (project: string, id: string, signal: AbortSignal) =>
    read<FittingOrbitPlayerData>(`${base(project)}/orbits/${encodeURIComponent(id)}/manifest`, signal),
};

export async function uploadFittingReference(project: string, file: File, kind: "asset" | "file", signal: AbortSignal): Promise<FittingProjectImage> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
    throw new Error("请选择 10 MB 以内的 JPEG、PNG 或 WebP 图片。");
  }
  const signed = await signImageUpload(project, file, signal);
  const processed = signed.upload
    ? await putOriginal(signed.upload, file, { signal }).then(() => completeUpload(signed.file.id, signal))
    : signed.file;
  const ready = await waitForThumbnail(signed.file.id, processed, 60_000, signal);
  signal.throwIfAborted();
  // A signed upload belongs to an account. Import it to record its membership in this project.
  const asset = await importDesignAsset(project, ready.id, signal);
  signal.throwIfAborted();
  return { kind, id: kind === "file" ? ready.id : asset.id };
}
