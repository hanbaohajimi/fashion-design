import { z } from "zod";
import { imageAdjustmentsSchema } from "./image-adjustments";

/** Admission-verified private identities, kept internally with the task snapshot. */
export const imageInpaintSourceSchema = z.object({
  version: z.literal(1),
  sourceObjectKey: z.string().min(1).optional(),
  maskObjectKey: z.string().min(1).optional(),
}).strict();

const point = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
  .strict();
export const MAX_ANNOTATION_ERASURES = 128;
export const MAX_ERASURE_POINTS = 1024;
const erasurePoint = z.object({ x: z.number(), y: z.number() }).strict();
const imageAnnotationErasureSchema = z.object({
  width: z.number().positive().max(8192),
  points: z.array(erasurePoint).min(1).max(MAX_ERASURE_POINTS),
  lineDirection: erasurePoint.optional(),
}).strict();
export type ImageAnnotationErasure = z.infer<typeof imageAnnotationErasureSchema>;
export const imageAnnotationSchema = z
  .object({
    id: z.string().min(1).max(128),
    kind: z.enum(["pen", "line", "arrow", "rectangle", "ellipse", "triangle", "diamond", "star", "heart", "text"]),
    points: z.array(point).min(1).max(4000),
    color: z.string().regex(/^#[\da-f]{6}$/iu),
    width: z.number().min(1).max(80),
    text: z.string().max(500).default(""),
    erasures: z.array(imageAnnotationErasureSchema).max(MAX_ANNOTATION_ERASURES).optional(),
  })
  .strict();
export const imageCommentSchema = z
  .object({
    id: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(2000),
    point: point.nullable(),
    annotationIds: z.array(z.string().max(128)).max(100).default([]),
  })
  .strict();
export const imagePointCommentSchema = imageCommentSchema.pick({ id: true, text: true }).extend({ point });
export const imagePointCommentsSchema = z.array(imagePointCommentSchema).min(1).max(100).refine(
  items => new Set(items.map(item => item.id)).size === items.length, "图片评论编号重复",
);
export type ImagePointComment = z.infer<typeof imagePointCommentSchema>;
export const imageFeedbackSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    annotations: z.array(imageAnnotationSchema).max(100),
    comments: z.array(imageCommentSchema).max(100),
  })
  .strict();
export type ImageAnnotation = z.infer<typeof imageAnnotationSchema>;
export type ImageComment = z.infer<typeof imageCommentSchema>;
export type ImageFeedback = z.infer<typeof imageFeedbackSchema>;
/** Numbering follows the saved comment list, including whole-image comments. */
export const imageCommentMarkerSchema = z.object({
  number: z.number().int().min(1).max(100),
  point,
}).strict();
export type ImageCommentMarker = z.infer<typeof imageCommentMarkerSchema>;
export const imageOrientationSchema = z.object({
  rotate: z.number().min(-180).max(180),
  flipHorizontal: z.boolean(),
  flipVertical: z.boolean(),
});
export type ImageOrientation = z.infer<typeof imageOrientationSchema>;
export const imageTransformSchema = z
  .object({
    prompt: z.string().max(4000).default("调整图片尺寸"),
    width: z.number().int().min(16).max(8192),
    height: z.number().int().min(16).max(8192),
    // Crop uses the upright source coordinates. Mirror axes refer to the rotated result.
    ...imageOrientationSchema.partial().shape,
    adjustments: imageAdjustmentsSchema.optional(),
    crop: z
      .object({
        left: z.number().int().nonnegative(),
        top: z.number().int().nonnegative(),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (v) => v.width * v.height <= 32_000_000,
    "输出图片不能超过 3200 万像素",
  );
export const imageOutpaintSchema = z
  .object({
    width: z.number().int().min(256).max(2048).multipleOf(16),
    height: z.number().int().min(256).max(2048).multipleOf(16),
    left: z.number().int().nonnegative(),
    top: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (v) =>
      v.width * v.height >= 655360 &&
      Math.max(v.width, v.height) / Math.min(v.width, v.height) <= 3,
    "扩图尺寸需至少 655360 像素，长宽比不超过 3:1",
  );
export type ImageTransform = z.infer<typeof imageTransformSchema>;

/** Full rotated bounds, matching Sharp/libvips' nearest-pixel rounding. */
export function rotatedImageSize(width: number, height: number, degrees: number) {
  const radians = degrees * Math.PI / 180;
  const cosine = Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians));
  return {
    width: Math.max(1, Math.round(width * cosine + height * sine)),
    height: Math.max(1, Math.round(height * cosine + width * sine)),
  };
}

export const IMAGE_TRANSFORM_QUEUE = "image-transform";
export interface ImageTransformJob {
  attemptId: string;
}

function annotationInk(a: ImageAnnotation, width: number, height: number): string {
  const escape = (s: string) =>
    s.replace(
      /[&<>"']/gu,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[c] ?? c,
    );
  const p = a.points.map((v) => ({ x: v.x * width, y: v.y * height }));
  const start = p[0];
  const end = p[p.length - 1];
  if (!start || !end) return "";
  const attributes = `stroke="${a.color}" stroke-width="${a.width}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  if (a.kind === "text") {
    const fontSize = Math.max(18, a.width * 5);
    const lines = a.text.split("\n").map((line, index) =>
      `<tspan x="${start.x}" dy="${index ? fontSize * 1.2 : 0}">${escape(line)}</tspan>`);
    return `<text x="${start.x}" y="${start.y}" fill="${a.color}" font-family="sans-serif" font-size="${fontSize}">${lines.join("")}</text>`;
  }
  const left = Math.min(start.x, end.x), top = Math.min(start.y, end.y);
  const w = Math.abs(end.x - start.x), h = Math.abs(end.y - start.y);
  if (a.kind === "rectangle")
    return `<rect x="${left}" y="${top}" width="${w}" height="${h}" ${attributes}/>`;
  if (a.kind === "ellipse")
    return `<ellipse cx="${left + w / 2}" cy="${top + h / 2}" rx="${w / 2}" ry="${h / 2}" ${attributes}/>`;
  if (a.kind === "heart") {
    const at = (x: number, y: number) => `${left + x * w},${top + y * h}`;
    return `<path d="M${at(.5, 1)} C${at(.39, .88)} ${at(0, .58)} ${at(0, .3)} C${at(0, -.04)} ${at(.38, -.1)} ${at(.5, .2)} C${at(.62, -.1)} ${at(1, -.04)} ${at(1, .3)} C${at(1, .58)} ${at(.61, .88)} ${at(.5, 1)} Z" ${attributes}/>`;
  }
  if (a.kind === "triangle" || a.kind === "diamond" || a.kind === "star") {
    const vertices = a.kind === "triangle" ? [[.5, 0], [1, 1], [0, 1]]
      : a.kind === "diamond" ? [[.5, 0], [1, .5], [.5, 1], [0, .5]]
      : Array.from({ length: 10 }, (_, i) => {
        const angle = i * Math.PI / 5 - Math.PI / 2, radius = i % 2 ? .21 : .5;
        return [.5 + radius * Math.cos(angle), .5 + radius * Math.sin(angle)];
      });
    return `<polygon points="${vertices.map(([x = 0, y = 0]) => `${left + x * w},${top + y * h}`).join(" ")}" ${attributes}/>`;
  }
  if (a.kind === "arrow") {
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const length = Math.min(Math.hypot(end.x - start.x, end.y - start.y) / 2, Math.max(16, a.width * 4));
    return `<path d="M${start.x},${start.y} L${end.x},${end.y} M${end.x - length * Math.cos(angle - 0.5)},${end.y - length * Math.sin(angle - 0.5)} L${end.x},${end.y} L${end.x - length * Math.cos(angle + 0.5)},${end.y - length * Math.sin(angle + 0.5)}" ${attributes}/>`;
  }
  if (p.length === 1) return `<circle cx="${start.x}" cy="${start.y}" r="${a.width / 2}" fill="${a.color}"/>`;
  return `<polyline points="${p.map((v) => `${v.x},${v.y}`).join(" ")}" ${attributes}/>`;
}

/** Render the same validated geometry in the editor and the model reference. */
export function imageAnnotationSvgElement(input: ImageAnnotation, width: number, height: number, scope = input.id): string {
  const mark = imageAnnotationSchema.parse(input);
  const ink = annotationInk(mark, width, height);
  const start = mark.points[0];
  if (!mark.erasures?.length || !start || !ink) return ink;
  const id = `annotation-mask-${scope.replace(/[^a-zA-Z0-9_-]/gu, char => `_${char.codePointAt(0)?.toString(16)}_`)}`;
  const end = mark.points.at(-1) ?? start;
  const masks = mark.erasures.map(erase => {
    // Erasures are local to the mark. A straight line can also change length and direction.
    let transform = `translate(${start.x * width} ${start.y * height})`;
    if (erase.lineDirection) {
      const originalX = erase.lineDirection.x * width;
      const originalY = erase.lineDirection.y * height;
      const currentX = (end.x - start.x) * width;
      const currentY = (end.y - start.y) * height;
      const originalLength = Math.hypot(originalX, originalY);
      const currentLength = Math.hypot(currentX, currentY);
      if (originalLength && currentLength) {
        const before = Math.atan2(originalY, originalX) * 180 / Math.PI;
        const after = Math.atan2(currentY, currentX) * 180 / Math.PI;
        transform += ` rotate(${after}) scale(${currentLength / originalLength} 1) rotate(${-before})`;
      }
    }
    const first = erase.points[0];
    if (!first) return "";
    const shape = erase.points.length === 1
      ? `<circle cx="${first.x * width}" cy="${first.y * height}" r="${erase.width / 2}" fill="black"/>`
      : `<polyline points="${erase.points.map(({ x, y }) => `${x * width},${y * height}`).join(" ")}" fill="none" stroke="black" stroke-width="${erase.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
    return `<g transform="${transform}">${shape}</g>`;
  });
  return `<mask id="${id}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="white"/>${masks.join("")}</mask><g mask="url(#${id})">${ink}</g>`;
}

export function imageAnnotationsSvg(
  items: readonly ImageAnnotation[], width: number, height: number, markers: readonly ImageCommentMarker[] = [],
): string {
  const shapes = items.map((item, index) => imageAnnotationSvgElement(item, width, height, String(index)));
  const radius = Math.min(Math.max(12, Math.min(width, height) * .025), 32, Math.min(width, height) / 4);
  const pins = markers.map(input => {
    const marker = imageCommentMarkerSchema.parse(input);
    const px = marker.point.x * width, py = marker.point.y * height;
    const inset = radius + 1;
    const x = Math.max(inset, Math.min(width - inset, px));
    const y = Math.max(inset, Math.min(height - inset, py));
    // Keep edge labels readable while the line retains the exact selected point.
    return `<g><path d="M${px},${py} L${x},${y}" stroke="#ffffff" stroke-width="3"/><circle cx="${x}" cy="${y}" r="${radius}" fill="#214e40" stroke="#ffffff" stroke-width="2"/><text x="${x}" y="${y + radius * .36}" text-anchor="middle" font-family="sans-serif" font-size="${radius * 1.05}" font-weight="700" fill="#ffffff">${marker.number}</text></g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.join("")}${pins.join("")}</svg>`;
}
