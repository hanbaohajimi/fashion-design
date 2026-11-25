import { z } from "zod";

const colorHex = /^#[0-9a-f]{6}$/iu;
const colorSchema = z.strictObject({ hex: z.string().regex(colorHex), name: z.string() });

/** Older series may have unnamed swatches or entries the renderer would skip. */
export function readLookbookPalette(value: unknown): { hex: string; name: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || !("hex" in item) || typeof item.hex !== "string" || !colorHex.test(item.hex)) return [];
    return [{ hex: item.hex, name: "name" in item && typeof item.name === "string" ? item.name : "" }];
  });
}

function imageReference(value: string) {
  if (value.startsWith("s3://")) return value.slice(5).trim().length > 0;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

export const lookbookSnapshotSchema = z.strictObject({
  version: z.literal(1),
  projectId: z.string().min(1),
  projectName: z.string(),
  collectionId: z.string().min(1),
  collectionName: z.string(),
  palette: z.array(colorSchema),
  looks: z.array(z.strictObject({
    assetId: z.string().min(1),
    url: z.string().refine(imageReference),
    ordinal: z.number().int().nonnegative(),
    garmentTypeLabel: z.string().nullable(),
  })).min(1),
}).refine(({ looks }) => {
  const assets = new Set(looks.map(look => look.assetId));
  return assets.size === looks.length && looks.every((look, index) => look.ordinal > (looks[index - 1]?.ordinal ?? -1));
}, { message: "样册款式编号重复或顺序无效", path: ["looks"] });

export type LookbookSnapshotV1 = z.infer<typeof lookbookSnapshotSchema>;
