import { fittingSelectionContent, fittingDraftSchema, type FittingDraft, type FittingProjectImage, type WardrobeCategory } from "@fashion/shared";

export type { FittingDraft };
export type FittingRoomSource = FittingProjectImage;
export const emptyFittingDraft: FittingDraft = {
  items: [], modelId: "", name: "我的搭配", layeringConfirmed: false, outfit: null, grade: "daylight", framing: "full",
};
export const fittingCategories: Record<WardrobeCategory, string> = {
  top: "上装", outerwear: "外套", bottom: "下装", onepiece: "连体", shoes: "鞋履",
  bag: "包袋", hat: "帽饰", scarf: "围巾", belt: "腰带", accessory: "配饰",
};

/** Omitting default view settings preserves the baseline of existing IndexedDB drafts. */
export function storedFittingDraft({ grade, framing, ...selection }: FittingDraft, retainEmpty = false) {
  return {
    ...selection,
    ...(grade === "daylight" ? {} : { grade }),
    ...(framing === "full" ? {} : { framing }),
    // Keep an intentional empty selection distinct from a missing draft.
    ...(retainEmpty && !selection.items.length ? { keepEmpty: true } : {}),
  };
}

export function fittingDraftFrom(value: unknown): FittingDraft | undefined {
  const draft = fittingDraftSchema.strip().safeParse(value);
  return draft.success ? draft.data : undefined;
}

export function categoriesConflict(first: WardrobeCategory, second: WardrobeCategory) {
  return first === second || (first === "onepiece" && (second === "top" || second === "bottom")) ||
    (second === "onepiece" && (first === "top" || first === "bottom"));
}

export const orderFittingItems = (items: FittingDraft["items"]) => items.map((entry, layer) => ({ ...entry, layer }));

export function fittingSelection(items: FittingDraft["items"]) {
  return fittingSelectionContent(items);
}

export async function fittingSelectionHash(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function fittingRoomHref(projectId?: string | null, { source, usage, fromProjectId }: {
  source?: FittingRoomSource | undefined;
  usage?: "garment" | "model";
  fromProjectId?: string | null | undefined;
} = {}) {
  const params = new URLSearchParams();
  if (projectId) params.set("projectId", projectId);
  if (source) {
    const key = { asset: "assetId", file: "fileId", runway: "runwayId" }[source.kind];
    params.set(key, source.id);
  }
  if (usage === "model") params.set("use", "model");
  if (fromProjectId) params.set("fromProjectId", fromProjectId);
  return params.size ? `/fitting-room?${params}` : "/fitting-room";
}

export function fittingRoomSource(params: Pick<URLSearchParams, "get">): FittingRoomSource | undefined {
  const sources = [
    ["asset", "assetId"], ["file", "fileId"], ["runway", "runwayId"],
  ] as const;
  for (const [kind, name] of sources) {
    const id = params.get(name);
    if (id && /^[a-zA-Z0-9_-]{1,128}$/u.test(id)) return { kind, id };
  }
  return undefined;
}

export type FittingRoomSearchParams = Readonly<Record<string, string | string[] | undefined>>;

export function fittingRoomHrefFromQuery(projectId: string, query: FittingRoomSearchParams, fromProjectId?: string) {
  const source = fittingRoomSource({ get(name) {
    const value = query[name];
    return typeof value === "string" ? value : null;
  } });
  return fittingRoomHref(projectId, { source, usage: query.use === "model" ? "model" : "garment", fromProjectId });
}
