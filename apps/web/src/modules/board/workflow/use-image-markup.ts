"use client";

import { useReducer, useState } from "react";
import { imageAnnotationSchema, type ImageAnnotation } from "@fashion/shared";
import { useDraftScope, usePersistentDraft, type DraftScope } from "../../../components/drafts/use-persistent-draft";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { isMaskCanvasDraft } from "../generation/MaskCanvas";
import type { ImageSize } from "./ImageViewer";

export const markupShapes = ["line", "arrow", "rectangle", "ellipse", "triangle", "diamond", "star", "heart"] as const;
export const markLabels: Record<ImageAnnotation["kind"], string> = {
  pen: "线笔", text: "文字", line: "直线", arrow: "箭头", rectangle: "矩形", ellipse: "椭圆",
  triangle: "三角形", diamond: "菱形", star: "星形", heart: "心形",
};
export type MarkupTool = ImageAnnotation["kind"] | "select" | "eraser";
type History = { past: ImageAnnotation[][]; marks: ImageAnnotation[]; future: ImageAnnotation[][] };
type Action = { type: "restore" | "change"; marks: ImageAnnotation[] } | { type: "undo" | "redo" };
const empty: History = { past: [], marks: [], future: [] };
function historyReducer(state: History, action: Action): History {
  switch (action.type) {
    case "restore": return { ...empty, marks: action.marks };
    case "change": return { past: [...state.past.slice(-49), state.marks], marks: action.marks, future: [] };
    case "undo": {
      const previous = state.past.at(-1);
      return previous ? { past: state.past.slice(0, -1), marks: previous, future: [state.marks, ...state.future] } : state;
    }
    case "redo": {
      const [next, ...future] = state.future;
      return next ? { past: [...state.past, state.marks], marks: next, future } : state;
    }
  }
}
const storedMarks = imageAnnotationSchema.array().max(100);
/** Previous releases shared one mask between both tools. Recover it once in its last editor. */
export async function previousBrushDraft(scope: DraftScope | null, assetId: string, size: ImageSize | null, forMarkup: boolean) {
  if (!scope || !size) return;
  const key = (name: string) => JSON.stringify([scope.accountId, scope.projectId, scope.editor, `${name}:${assetId}`]);
  const [mask, workspace] = await Promise.all([
    draftRepository.read(key("image-mask")), draftRepository.read<{ mode?: string }>(key("image")),
  ]);
  if (!mask || !isMaskCanvasDraft(mask.value) || !mask.value.strokes.length) return;
  const asMarks = workspace?.value?.mode === "inpaint" && mask.value.strokes.length <= 100
    && mask.value.width === size.width && mask.value.height === size.height;
  if (asMarks !== forMarkup) return;
  return { value: mask.value, finish: async () => { await draftRepository.remove(mask.key, mask.revision, mask.value); } };
}
export function useImageMarkup(assetId: string, size: ImageSize | null, initialTool: MarkupTool = "pen") {
  const scope = useDraftScope();
  const [history, dispatch] = useReducer(historyReducer, empty);
  const [tool, setTool] = useState<MarkupTool>(initialTool);
  const [color, setColor] = useState("#dc2828");
  const [width, setWidth] = useState(4);
  const [eraserSize, setEraserSize] = useState(24);
  const [selection, select] = useState<string | null>(null);
  const persistence = usePersistentDraft({
    objectKey: `image-markup:${assetId}`, enabled: Boolean(size), value: history.marks, baseline: "[]", restore: value => {
      const parsed = storedMarks.safeParse(value);
      if (parsed.success) { dispatch({ type: "restore", marks: parsed.data }); select(null); }
    },
    migrate: async () => {
      const old = await previousBrushDraft(scope, assetId, size, true);
      if (!old) return;
      const { width, height, strokes } = old.value;
      const value: ImageAnnotation[] = strokes.map((stroke, i) => {
        const stride = Math.max(1, Math.ceil((stroke.points.length - 1) / 3999));
        return { id: `previous-stroke-${i}`, kind: "pen", color: "#dc2828", text: "", width: 4,
          points: stroke.points.filter((_, j) => j % stride === 0 || j === stroke.points.length - 1).map(p => ({
            x: Math.max(0, Math.min(1, p.x / width)), y: Math.max(0, Math.min(1, p.y / height)),
          })) };
      });
      return { value, finish: old.finish };
    },
  });
  const selected = history.marks.find(mark => mark.id === selection);
  const replace = (mark: ImageAnnotation) => dispatch({ type: "change",
    marks: history.marks.map(item => item.id === mark.id ? mark : item) });
  return {
    marks: history.marks, ready: persistence.ready, selected, select, tool, eraserSize, setEraserSize,
    setTool: (next: MarkupTool) => { setTool(next); if (next !== "select") select(null); },
    color: tool === "select" && selected ? selected.color : color,
    width: tool === "select" && selected ? selected.width : width,
    setColor: (next: string) => { setColor(next); if (tool === "select" && selected && selected.color !== next) replace({ ...selected, color: next }); },
    setWidth: (next: number) => { setWidth(next); if (tool === "select" && selected && selected.width !== next) replace({ ...selected, width: next }); },
    put: (mark: ImageAnnotation) => {
      if (history.marks.some(item => item.id === mark.id)) replace(mark);
      else if (history.marks.length < 100) dispatch({ type: "change", marks: [...history.marks, mark] });
    },
    replaceMarks: (marks: ImageAnnotation[]) => {
      if (marks !== history.marks) dispatch({ type: "change", marks });
    },
    remove: () => { if (selected) { dispatch({ type: "change", marks: history.marks.filter(mark => mark.id !== selection) }); select(null); } },
    canUndo: Boolean(history.past.length), canRedo: Boolean(history.future.length),
    undo: () => dispatch({ type: "undo" }), redo: () => dispatch({ type: "redo" }),
    checkpoint: (requireSaved = false) => persistence.checkpoint(history.marks, "[]", requireSaved),
  };
}
export type ImageMarkup = ReturnType<typeof useImageMarkup>;
