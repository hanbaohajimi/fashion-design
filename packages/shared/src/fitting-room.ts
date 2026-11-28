import { z } from "zod";
import {
  outfitSaveSchema,
  outfitSelectionSchema,
  wardrobeCategorySchema,
  wardrobeRegionSchema,
  type OutfitView,
  type WardrobeItemView,
  type WardrobeTryOnView,
} from "./wardrobe";

export const FITTING_ROOM_ORIGIN = "fitting_room";
export const FITTING_ROOM_FRONT_VERSION = "studio-front-v1";
export const FITTING_ROOM_ORBIT_VERSION = "wan3-orbit-v1";
export const FITTING_ROOM_FIGURE_VERSION = "modnet-v1";
export const FITTING_ROOM_ATLAS_VERSION = 4;
export const FITTING_ROOM_ORBIT_QUEUE = "fitting-room-orbit";
export const FITTING_ROOM_ORBIT_ACTIVE = ["queued", "submitting", "polling", "processing"] as const;
export const FITTING_ROOM_PROVIDER_LINK_SECONDS = 3_600;
export const FITTING_ROOM_SUBMIT_TIMEOUT_MS = 40_000;

const id = z.string().min(1).max(128);
const requestKey = z.string().min(8).max(200);
const name = z.string().trim().min(1).max(120);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
export const fittingProjectImageSchema = z.object({
  kind: z.enum(["asset", "file", "runway"]),
  id,
}).strict();
export type FittingProjectImage = z.infer<typeof fittingProjectImageSchema>;

export const fittingImageQuerySchema = z.object({
  kind: fittingProjectImageSchema.shape.kind.default("asset"),
  usage: z.enum(["garment", "model"]).default("garment"),
  cursor: id.optional(),
}).strict();
export const fittingModelQuerySchema = z.object({
  cursor: z.string().max(260).optional(),
}).strict();
export const fittingModelSaveSchema = z.object({
  requestKey,
  projectId: id,
  source: fittingProjectImageSchema,
  name: name.optional(),
}).strict();
export const fittingModelBindSchema = z.object({
  requestKey,
  model: z.union([
    z.object({ kind: z.literal("default") }).strict(),
    z.object({ kind: z.literal("preset"), id }).strict(),
    z.object({ kind: z.literal("account"), id }).strict(),
    fittingProjectImageSchema,
  ]),
}).strict();
export const fittingItemAddSchema = z.object({
  requestKey,
  source: fittingProjectImageSchema,
  name,
  category: wardrobeCategorySchema,
  region: wardrobeRegionSchema.optional(),
}).strict();
export const fittingSetSaveSchema = outfitSaveSchema;
export const fittingFrontCreateSchema = z.object({
  requestKey, name, layeringConfirmed: z.boolean().default(false),
  items: z.array(outfitSelectionSchema).min(1).max(12),
  modelAssetId: id,
  retryOf: id.optional(),
}).strict().refine(input => new Set(input.items.map(item => item.revisionId)).size === input.items.length,
  "同一单品修订不能重复加入搭配");
export const fittingFrontLookupSchema = z.object({
  modelAssetId: id,
  selectionHash: hash,
  tryOnId: id.optional(),
}).strict();
export const fittingOrbitCreateSchema = z.object({
  requestKey,
  tryOnId: id,
  frontAssetId: id,
  retryOf: id.optional(),
}).strict();

export type FittingModelBind = z.infer<typeof fittingModelBindSchema>;
export type FittingModelSave = z.infer<typeof fittingModelSaveSchema>;
export type FittingItemAdd = z.infer<typeof fittingItemAddSchema>;
export type FittingFrontCreate = z.infer<typeof fittingFrontCreateSchema>;
export type FittingFrontLookup = z.infer<typeof fittingFrontLookupSchema>;
export type FittingOrbitCreate = z.infer<typeof fittingOrbitCreateSchema>;

export const fittingDraftSchema = z.object({
  items: z.array(outfitSelectionSchema).max(12),
  modelId: z.string().max(128),
  tryOnId: id.optional(),
  name: z.string().trim().min(1).max(120),
  layeringConfirmed: z.boolean(),
  outfit: z.object({ id, version: z.number().int().positive() }).strict().nullable(),
  grade: z.enum(["daylight", "film", "cool", "blue", "mono", "golden"]).default("daylight"),
  framing: z.enum(["full", "mid", "portrait"]).default("full"),
}).strict();
export type FittingDraft = z.infer<typeof fittingDraftSchema>;

/** Use the same ordered, normalized payload for lookup and execution. */
export function fittingSelectionContent(items: ReadonlyArray<{ revisionId: string; layer: number; wearNote: string }>): string {
  return JSON.stringify([
    FITTING_ROOM_FRONT_VERSION,
    [...items].sort((a, b) => a.layer - b.layer || a.revisionId.localeCompare(b.revisionId, "en")).map(item => [
      item.revisionId, item.layer, item.wearNote.trim(),
    ]),
  ]);
}

export interface FittingImageView extends FittingProjectImage {
  name: string;
  url: string;
  thumbnailUrl: string;
}

export interface FittingModelPreview {
  id: string;
  name: string;
  thumbnailUrl: string;
}

export interface FittingAccountModel extends FittingModelPreview {
  url: string;
}

export interface FittingBoundModel extends FittingAccountModel {
  accountModelId?: string;
  presetModelId?: string;
  source?: FittingProjectImage;
}

export interface FittingPage<T> {
  items: T[];
  nextCursor: string | null;
}

export const fittingHotspotsSchema = z.array(z.object({
  revisionId: id,
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
}).strict()).max(12);
export type FittingHotspot = z.infer<typeof fittingHotspotsSchema>[number];

const fittingOrbitAtlasSchema = z.object({
  foreground: z.literal(FITTING_ROOM_FIGURE_VERSION).optional(),
  atlasVersion: z.union([z.literal(2), z.literal(3), z.literal(FITTING_ROOM_ATLAS_VERSION)]).optional(),
  atlasId: z.uuid().optional(),
  previousAtlas: z.enum(["cutout", "white"]).optional(),
  frameWidth: z.number().int().positive(),
  frameHeight: z.number().int().positive(),
  columns: z.number().int().min(1).max(8),
  rows: z.number().int().min(1).max(8),
  frameCount: z.number().int().min(4).max(360).refine(n => n % 4 === 0),
  sheetCount: z.number().int().min(1).max(100),
}).strict().refine(m => Math.ceil(m.frameCount / (m.columns * m.rows)) === m.sheetCount &&
  Boolean(m.atlasId) === Boolean(m.atlasVersion) && (!m.previousAtlas || Boolean(m.atlasId)));
export type FittingOrbitManifest = z.infer<typeof fittingOrbitAtlasSchema> & {
  previousManifest?: FittingOrbitManifest | undefined;
};
export const fittingOrbitManifestSchema: z.ZodType<FittingOrbitManifest> = fittingOrbitAtlasSchema.safeExtend({
  previousManifest: z.lazy(() => fittingOrbitManifestSchema).optional(),
}).refine(m => !m.previousManifest || (
  (m.atlasVersion ?? 0) > (m.previousManifest.atlasVersion ?? 0)
));
export function fittingOrbitFrameKey(id: string, frame: string | number, atlasId?: string, atlasVersion = FITTING_ROOM_ATLAS_VERSION) {
  return `fitting-room/orbits/${id}/${atlasId ? `v${atlasVersion}/${atlasId}/` : ""}${frame}.webp`;
}
export interface FittingOrbitView {
  id: string;
  frontAssetId: string;
  status: (typeof FITTING_ROOM_ORBIT_ACTIVE)[number] | "ready" | "failed" | "needs_attention";
  error: string | null;
  canRefresh?: boolean;
}
export interface FittingOrbitPlayerData extends FittingOrbitManifest {
  upgrading?: boolean;
  poster: string;
  back: string;
  sheets: string[];
}
export interface FittingFrontView extends WardrobeTryOnView {
  selectionHash: string;
  hotspots: FittingHotspot[] | null;
  orbit: FittingOrbitView | null;
  previousResult?: { assetId: string; url: string };
  completedTryOn?: FittingCompletedTryOn;
}
export type FittingTryOnSelection = Pick<FittingDraft, "modelId" | "items" | "layeringConfirmed">;
export interface FittingCompletedTryOn {
  tryOnId: string;
  orbitId: string;
  selection: FittingTryOnSelection;
}
export interface FittingRoomSummary {
  projectId: string;
  canEdit: boolean;
  capabilities: { front: boolean; orbit: boolean };
  defaultModel: FittingBoundModel;
  presetModels: FittingModelPreview[];
  items: WardrobeItemView[];
  outfits: OutfitView[];
  lastTryOn?: FittingTryOnSelection;
  lastCompletedTryOn?: FittingCompletedTryOn;
}

export type FittingOrbitJob = { orbitId: string } | { upgradeOrbitId: string } | { frontId: string } | { recover: true };
