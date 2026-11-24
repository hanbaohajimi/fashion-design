import { z } from "zod";

export const designStepSnapshotSchema = z.object({
  version: z.literal(1),
  sources: z.array(
    z.object({
      elementId: z.string(),
      shapeId: z.string().optional(),
      role: z.string(),
      title: z.string(),
      assetId: z.string().optional(),
      fileAssetId: z.string().optional(),
      fabricId: z.string().optional(),
      text: z.string().optional(),
      colors: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
    }),
  ),
  constraints: z.object({
    palette: z.array(z.string()),
    notes: z.array(z.string()),
    avoidLabels: z.array(z.string()),
    fabricTerms: z.array(z.string()),
  }),
  parameters: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean()]),
  ),
});
