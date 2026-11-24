import type { Editor, TLShapeId } from "tldraw";
import type { ImageShape } from "../shapes/shape-types";
import { imageContentBounds } from "../shapes/image-presentation";
import type { CreationShape } from "./CreationShape";

export interface CanvasImageDimensions { width: number; height: number }

export function readCanvasImageDimensions(width: unknown, height: unknown): CanvasImageDimensions | null {
  return typeof width === "number" && Number.isSafeInteger(width) && width > 0 &&
    typeof height === "number" && Number.isSafeInteger(height) && height > 0 ? { width, height } : null;
}

/** Bound a new image without enlarging small originals or changing its aspect ratio. */
export function initialCanvasImageSize(payload: Record<string, unknown>) {
  const source = readCanvasImageDimensions(payload.width, payload.height) ??
    readCanvasImageDimensions(payload.imageWidth, payload.imageHeight);
  if (!source) return { w: 320, h: 380, imageWidth: 0, imageHeight: 0 };
  const scale = Math.min(1, 320 / source.width, 380 / source.height);
  return { w: source.width * scale, h: source.height * scale, imageWidth: source.width, imageHeight: source.height };
}

export function canvasImageSourceDimensions(shape: ImageShape | CreationShape) {
  if (shape.type === "fashion-creation") {
    const { imageUrl, pixelWidth, pixelHeight } = shape.props;
    return imageUrl ? readCanvasImageDimensions(pixelWidth, pixelHeight) : null;
  }
  const { url, pixelWidth, pixelHeight, imageSource, imageWidth, imageHeight } = shape.props;
  if (!url) return null;
  return readCanvasImageDimensions(pixelWidth, pixelHeight) ??
    (imageSource === url ? readCanvasImageDimensions(imageWidth, imageHeight) : null);
}

/** Remove contain margins while preserving the visible image's center, scale and rotation. */
export function canvasImageFitBounds(shape: ImageShape | CreationShape) {
  const { w, h } = shape.props;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const source = canvasImageSourceDimensions(shape);
  if (!source) return null;
  const { x: dx, y: dy, w: width, h: height } = imageContentBounds(w, h, source.width, source.height);
  if (Math.abs(w - width) < .01 && Math.abs(h - height) < .01) return null;
  const cosine = Math.cos(shape.rotation), sine = Math.sin(shape.rotation);
  return { x: shape.x + cosine * dx - sine * dy, y: shape.y + sine * dx + cosine * dy, w: width, h: height };
}

export function canvasImageFitUpdate(editor: Editor, id: TLShapeId) {
  const shape = editor.getShape(id);
  if (!shape || (shape.type !== "fashion-image" && shape.type !== "fashion-creation") ||
    editor.getIsReadonly() || editor.inputs.getIsPointing() ||
    editor.isShapeOrAncestorLocked(shape) || editor.isShapeHidden(shape)) return null;
  const fit = canvasImageFitBounds(shape);
  return fit ? { id, type: shape.type, x: fit.x, y: fit.y, props: { w: fit.w, h: fit.h } } as const : null;
}
