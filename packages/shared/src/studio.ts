import { z } from "zod";

const text = z.string().trim().max(2000);
const name = z.string().trim().min(1).max(120);
const id = z.string().min(1).max(128);
export const studioRequestKeySchema = z.string().min(8).max(200);
export const studioSlotSchema = z
  .object({
    name,
    collectionId: id,
    category: name,
    role: z.enum(["HERO", "CORE", "EXPERIMENTAL"]).default("CORE"),
    status: z
      .enum(["PLANNED", "DESIGNING", "REVIEW", "DONE"])
      .default("PLANNED"),
    assetId: id.optional(),
    notes: text.default(""),
  })
  .strict();
export const studioSampleIssueSchema = z
  .object({
    id,
    assetId: id,
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    category: z.enum([
      "FIT",
      "COLOR",
      "FABRIC",
      "CONSTRUCTION",
      "MEASUREMENT",
      "TRIM",
      "PRINT",
    ]),
    text: name,
    status: z.enum(["OPEN", "FIXED", "VERIFIED"]).default("OPEN"),
    resolution: text.default(""),
    assigneeId: id.optional(),
  })
  .strict();
export const studioSampleSchema = z
  .object({
    name,
    techPackRevisionId: id,
    round: z.number().int().positive().max(1000),
    photoAssetIds: z.array(id).min(1).max(30),
    issues: z.array(studioSampleIssueSchema).max(100).default([]),
    notes: text.default(""),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.issues.map((issue) => issue.id)).size !==
      value.issues.length
    )
      context.addIssue({ code: "custom", message: "问题编号重复" });
    if (
      value.issues.some((issue) => !value.photoAssetIds.includes(issue.assetId))
    )
      context.addIssue({ code: "custom", message: "问题必须锚定本轮样衣图片" });
    if (
      value.issues.some((issue) => issue.status !== "OPEN" && !issue.resolution)
    )
      context.addIssue({
        code: "custom",
        message: "解决或复核问题需要处理依据",
      });
  });
export const studioCommentSchema = z
  .object({
    name,
    targetType: z.enum(["STYLE", "TECH_PACK"]),
    targetRevisionId: id,
    assetId: id.optional(),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.x !== undefined || value.y !== undefined) &&
      (!value.assetId || value.x === undefined || value.y === undefined)
    )
      context.addIssue({
        code: "custom",
        message: "定位批注必须指定图片和完整坐标",
      });
  });
export const studioPrintPatternSchema = z
  .object({
    name,
    sourceAssetId: id,
    scale: z.number().min(0.1).max(5).default(1),
    rotation: z.number().min(0).max(360).default(0),
    brightness: z.number().min(0.2).max(2).default(1),
    offsetX: z.number().min(-1).max(1).default(0),
    offsetY: z.number().min(-1).max(1).default(0),
    tileWidthCm: z.number().finite().positive().optional(),
    tileHeightCm: z.number().finite().positive().optional(),
    reviewed: z.boolean().default(false),
    notes: text.default(""),
  })
  .strict();
const mutation = {
  requestKey: studioRequestKeySchema,
  documentId: id.optional(),
  expectedVersion: z.number().int().positive().optional(),
};
export const studioDocumentInputSchema = z
  .discriminatedUnion("type", [
    z
      .object({
        ...mutation,
        type: z.literal("COLLECTION_SLOT"),
        payload: studioSlotSchema,
      })
      .strict(),
    z
      .object({
        ...mutation,
        type: z.literal("SAMPLE_ROUND"),
        payload: studioSampleSchema,
      })
      .strict(),
    z
      .object({
        ...mutation,
        type: z.literal("COMMENT"),
        payload: studioCommentSchema,
      })
      .strict(),
    z
      .object({
        ...mutation,
        type: z.literal("PRINT_PATTERN"),
        payload: studioPrintPatternSchema,
      })
      .strict(),
  ])
  .superRefine((value, context) => {
    if (Boolean(value.documentId) !== Boolean(value.expectedVersion))
      context.addIssue({
        code: "custom",
        message: "更新文档必须携带 documentId 和 expectedVersion",
      });
  });
export type StudioDocumentInput = z.infer<typeof studioDocumentInputSchema>;
export type StudioDocumentPayload = StudioDocumentInput["payload"];
export interface StudioAssetView {
  id: string;
  name?: string;
  url: string;
  thumbnailUrl: string | null;
}
export interface StudioDocumentRevisionView {
  createdById?: string | null;
  id: string;
  revision: number;
  payload: StudioDocumentPayload;
  createdAt: string;
}
export interface StudioDocumentView {
  id: string;
  type: StudioDocumentInput["type"];
  version: number;
  currentRevision: StudioDocumentRevisionView;
  revisions: StudioDocumentRevisionView[];
}
export interface StudioSummary {
  capabilities: { edit: boolean };
  slots: StudioDocumentView[];
  samples: StudioDocumentView[];
  comments: StudioDocumentView[];
  patterns: StudioDocumentView[];
  collections: { id: string; name: string }[];
  assets: StudioAssetView[];
}
