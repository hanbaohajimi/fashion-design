import { z } from "zod";

const id = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(120);
const requestKey = z.string().min(8).max(200);
export const WARDROBE_CATEGORIES = [
  "top",
  "outerwear",
  "bottom",
  "onepiece",
  "shoes",
  "bag",
  "hat",
  "scarf",
  "belt",
  "accessory",
] as const;
export const wardrobeCategorySchema = z.enum(WARDROBE_CATEGORIES);
export type WardrobeCategory = z.infer<typeof wardrobeCategorySchema>;
export const wardrobeDisplaySchema = z.enum([
  "hanger",
  "clips",
  "hook",
  "shelf",
]);
export type WardrobeDisplay = z.infer<typeof wardrobeDisplaySchema>;
export const wardrobeAnchorSchema = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
  .strict();
export const wardrobeSourceKindSchema = z.enum([
  "isolated",
  "worn",
  "sketch",
  "outfit",
]);
export type WardrobeSourceKind = z.infer<typeof wardrobeSourceKindSchema>;
export const wardrobeRegionSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .strict()
  .refine(
    (region) =>
      region.x + region.width <= 1.000001 &&
      region.y + region.height <= 1.000001,
    "框选范围必须位于图片内",
  );
export const outfitSelectionSchema = z
  .object({
    revisionId: id,
    layer: z.number().int().min(0).max(20),
    wearNote: z.string().trim().max(300).default(""),
  })
  .strict();
export const outfitSaveSchema = z
  .object({
    requestKey,
    outfitId: id.optional(),
    expectedVersion: z.number().int().positive().optional(),
    name,
    layeringConfirmed: z.boolean().default(false),
    items: z.array(outfitSelectionSchema).min(1).max(12),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.items.map((item) => item.revisionId)).size !==
      value.items.length
    )
      context.addIssue({
        code: "custom",
        message: "同一单品修订不能重复加入搭配",
      });
    if (value.outfitId && !value.expectedVersion)
      context.addIssue({ code: "custom", message: "更新搭配需要版本号" });
  });
export type OutfitSaveInput = z.input<typeof outfitSaveSchema>;
export interface WardrobeRevisionView {
  id: string;
  itemId: string;
  version: number;
  sourceAssetId: string;
  assetId: string;
  name: string;
  category: WardrobeCategory;
  display: WardrobeDisplay;
  anchor: { x: number; y: number };
  reviewed: boolean;
  sourceKind: WardrobeSourceKind;
  generatedCompletion: boolean;
  url: string;
  createdAt: string;
}
export interface WardrobeItemView {
  id: string;
  projectId: string;
  name: string;
  archived: boolean;
  version: number;
  currentRevision: WardrobeRevisionView;
  revisions: WardrobeRevisionView[];
}
export interface OutfitSnapshotItem extends WardrobeRevisionView {
  layer: number;
  wearNote: string;
}
export interface OutfitSnapshotView {
  layeringConfirmed: boolean;
  id: string;
  outfitId: string;
  projectId: string;
  version: number;
  name: string;
  items: OutfitSnapshotItem[];
  referenceAssetId?: string;
  referenceUrl?: string;
  prompt: string;
  createdAt: string;
}
export interface OutfitView {
  id: string;
  projectId: string;
  name: string;
  version: number;
  currentSnapshot: OutfitSnapshotView;
  snapshots: OutfitSnapshotView[];
}
export interface WardrobeTryOnView {
  id: string;
  snapshotId: string;
  modelAssetId: string;
  taskId: string | null;
  status: "queued" | "running" | "ready" | "failed" | "canceled";
  error: string | null;
  results: { assetId: string; url: string }[];
  createdAt: string;
}
