import { z } from "zod";
import { isWorkflowInputPort } from "./workflow-connections";
import { workflowToolKeySchema } from "./workflow-tools";

const id = z.string().trim().min(1).max(200);
const payload = z.record(z.string(), z.unknown());
export const artworkNameSchema = z.string().trim().min(1, "请输入作品名。").max(200, "作品名最多 200 个字符。");

export type ArtworkImageIdentity = { assetId: string } | { fileId: string };

export function artworkImageIdentity(node: {
  readonly kind: string;
  readonly type: string;
  readonly status: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): ArtworkImageIdentity | null {
  if (node.kind !== "asset" || node.status === "proposed" || !isWorkflowInputPort(node.type, "edit_design", "source")) {
    return null;
  }
  const { assetId, fileAssetId } = node.payload;
  if (typeof assetId === "string" && assetId) return { assetId };
  if (node.type === "reference_image" && typeof fileAssetId === "string" && fileAssetId) {
    return { fileId: fileAssetId };
  }
  return null;
}

/** An explicitly cleared body takes precedence over older brief fields. */
export function canvasTextBody(payload: Readonly<Record<string, unknown>>): string {
  if (typeof payload.text === "string") return payload.text;
  if (typeof payload.summary === "string" && payload.summary.trim()) return payload.summary;
  const brief = payload.brief;
  if (brief && typeof brief === "object") {
    if ("summary" in brief && typeof brief.summary === "string" && brief.summary.trim()) return brief.summary;
    if ("intent" in brief && typeof brief.intent === "string") return brief.intent;
  }
  return "";
}

export const canvasMaterialTypeSchema = z.enum([
  "reference_text",
  "reference_image",
  "swatch",
  "sketch",
  "fabric",
  "legacy",
  "candidate",
]);
const common = {
  mutationId: z.uuid(),
  baseGraphRevision: z.number().int().nonnegative().optional(),
};
export const canvasInputBindingSchema = z
  .object({
    nodeId: id,
    port: z.enum(["reference", "source"]),
  })
  .strict();
const materialInput = {
  clientMaterialId: id.optional(),
  materialType: canvasMaterialTypeSchema,
  title: z.string().trim().min(1).max(200),
  payload,
  shapeId: id.optional(),
  position: z
    .object({ x: z.number().finite(), y: z.number().finite() })
    .optional(),
};
export const canvasCommandSchema = z.discriminatedUnion("type", [
  z.object({ ...common, type: z.literal("import_reference_video"), fileId: id, placement: z.enum(["canvas", "reference"]).default("canvas"), position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional() }).strict(),
  z.object({ ...common, type: z.literal("place_canvas_material"), nodeId: id, expectedUpdatedAt: z.string().optional(), placement: z.enum(["canvas", "reference"]).default("canvas"), position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional() }).strict(),
  z.object({
    ...common,
    type: z.literal("place_generated_media"),
    placement: z.enum(["canvas", "reference"]).optional(),
    mediaId: id,
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  }).strict(),
  z.object({
    ...common,
    type: z.literal("import_reference_image"),
    fileId: id,
    placement: z.enum(["canvas", "reference"]).optional(),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  }).strict(),
  z.object({
    ...common,
    type: z.literal("place_reference_image"),
    nodeId: id,
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  }).strict(),
  z.object({
    ...common,
    type: z.literal("place_generated_asset"),
    assetId: id,
    archived: z.boolean(),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  }).strict(),
  z
    .object({ ...common, type: z.literal("create_material"), ...materialInput })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("import_materials"),
      materials: z.array(z.object(materialInput).strict()).min(1).max(100),
    })
    .strict()
    .refine((value) => {
      const ids = value.materials.flatMap((item) =>
        item.clientMaterialId ? [item.clientMaterialId] : [],
      );
      const shapes = value.materials.flatMap((item) =>
        item.shapeId ? [item.shapeId] : [],
      );
      return (
        new Set(ids).size === ids.length &&
        new Set(shapes).size === shapes.length
      );
    }, "同一批素材不能重复绑定对象或编号"),
  z
    .object({
      ...common,
      type: z.literal("update_material"),
      nodeId: id,
      title: z.string().trim().min(1).max(200).optional(),
      payload,
      shapeId: id.optional(),
    })
    .strict(),
  z.object({
    ...common,
    type: z.literal("rename_image"),
    nodeId: id,
    assetId: id.optional(),
    fileId: id.optional(),
    expectedTitle: z.string().max(200),
    title: artworkNameSchema,
  }).strict().refine(({ assetId, fileId }) => Boolean(assetId) !== Boolean(fileId), "请选择一张图片。"),
  z
    .object({
      ...common,
      type: z.literal("run_tool"),
      creationRunId: z.uuid().optional(),
      toolKey: workflowToolKeySchema,
      title: z.string().trim().min(1).max(120),
      parameters: payload,
      inputs: z.array(canvasInputBindingSchema).max(20),
      newObjective: z.null().optional(),
      conversationId: id.optional(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("configure_tool"),
      nodeId: id,
      parameters: payload,
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("execute_tool"),
      nodeId: id,
      conversationId: id.optional(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("restore"),
      sourceNodeId: id,
      assetId: id,
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("link_collection"),
      nodeId: id,
      collectionId: id,
    })
    .strict(),
]);
export type CanvasCommand = z.infer<typeof canvasCommandSchema>;
export const canvasSaveSchema = z
  .object({
    mutationId: z.uuid(),
    baseRevision: z.number().int().nonnegative(),
    snapshot: payload,
    bindings: z
      .array(z.object({ shapeId: id, nodeId: id }).strict())
      .max(2_000),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 4_000_000)
      ctx.addIssue({
        code: "custom",
        message: "白板内容超过单次保存的 4MB 限制，请保留草稿并减少内容",
      });
    if (
      new Set(value.bindings.map((binding) => binding.shapeId)).size !==
      value.bindings.length
    )
      ctx.addIssue({
        code: "custom",
        message: "同一个白板对象不能绑定多个素材",
      });
  });
export type CanvasSave = z.infer<typeof canvasSaveSchema>;
export interface CanvasBinding {
  readonly shapeId: string;
  readonly nodeId: string;
  readonly removed: boolean;
}
export interface CanvasDocumentView {
  readonly projectId: string;
  readonly revision: number;
  readonly formatVersion: number;
  readonly snapshot: Record<string, unknown>;
  readonly bindings: readonly CanvasBinding[];
  readonly initializedFrom: string;
  readonly canEdit: boolean;
}
export interface CanvasReferenceSnapshot {
  readonly nodeId: string;
  readonly nodeVersionId: string;
  readonly assetId: string | null;
}
