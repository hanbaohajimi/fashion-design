"use client";

import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { imageAnnotationSvgElement, type ImageAnnotation } from "@fashion/shared";
import type { ImageSize } from "./ImageViewer";
import { eraseImageMarkup } from "./erase-image-markup";
import { ImageOverlayInteractionContext } from "./image-overlay-interaction";
import { isMarkupShape, limit, MARKUP_HANDLE_SIZE, markupSelection, resizeMarkup, type MarkupHandle, type MarkupPoint } from "./image-markup-geometry";
import { markLabels, type ImageMarkup } from "./use-image-markup";
import styles from "./image-markup.module.css";

type Operation = { type: "draw" | "move" } | { type: "resize"; handle: MarkupHandle };
type MarkGesture = { kind: "mark"; id: number; start: MarkupPoint; original: ImageAnnotation; current: ImageAnnotation; operation: Operation };
type EraserGesture = { kind: "eraser"; id: number; last: MarkupPoint; marks: ImageAnnotation[]; touched: Set<string> };
type Gesture = MarkGesture | EraserGesture;

function position(event: { clientX: number; clientY: number }, box: DOMRect): MarkupPoint {
  const fraction = (n: number, start: number, length: number) => Math.round((n - start) / length * 100_000) / 100_000;
  return { x: fraction(event.clientX, box.left, box.width), y: fraction(event.clientY, box.top, box.height) };
}
const insideImage = (point: MarkupPoint) => ({ x: limit(point.x), y: limit(point.y) });

function moved(mark: ImageAnnotation, dx: number, dy: number): ImageAnnotation {
  const xs = mark.points.map(p => p.x), ys = mark.points.map(p => p.y);
  const x = limit(dx, -Math.min(...xs), 1 - Math.max(...xs));
  const y = limit(dy, -Math.min(...ys), 1 - Math.max(...ys));
  if (!x && !y) return mark;
  return { ...mark, points: mark.points.map(p => insideImage({ x: p.x + x, y: p.y + y })) };
}
function extend(current: MarkGesture, point: MarkupPoint, size: ImageSize, samples: MarkupPoint[] = []) {
  const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
  if (current.operation.type === "move") return moved(current.original, delta.x, delta.y);
  if (current.operation.type === "resize") return resizeMarkup(current.original, current.operation.handle, delta, size);
  point = insideImage(point);
  if (current.current.kind !== "pen") return { ...current.current, points: [current.start, point] };
  let points = [...current.current.points];
  for (const raw of [...samples, point]) {
    const next = insideImage(raw);
    const last = points.at(-1);
    if (last?.x === next.x && last.y === next.y) continue;
    // Keep the entire path and its endpoints on long or high-frequency pen strokes.
    if (points.length >= 1024) points = points.filter((_, i) => i % 2 === 0 || i === points.length - 1);
    points.push(next);
  }
  return { ...current.current, points };
}
const keyDirections: Readonly<Partial<Record<string, MarkupPoint>>> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
function keyDelta(event: KeyboardEvent, size: ImageSize) {
  const direction = keyDirections[event.key];
  if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
  const step = event.shiftKey ? 10 : 1;
  return { x: direction.x * step / size.width, y: direction.y * step / size.height };
}
const Glyph = memo(function Glyph({ mark, width, height }: ImageSize & { mark: ImageAnnotation }) {
  const id = useId();
  return <g data-mark-id={mark.id} aria-label={markLabels[mark.kind]}
    dangerouslySetInnerHTML={{ __html: imageAnnotationSvgElement(mark, width, height, id) }} />;
});

export function ImageMarkupSurface({ markup, size, scale, locked }: { markup: ImageMarkup; size: ImageSize; scale: number; locked: boolean }) {
  const surface = useRef<HTMLDivElement>(null);
  const eraserCursor = useRef<HTMLSpanElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const interacting = useContext(ImageOverlayInteractionContext);
  const notify = useRef(interacting);
  useLayoutEffect(() => { notify.current = interacting; }, [interacting]);
  const [preview, setPreview] = useState<ImageAnnotation | null>(null);
  const [erased, setErased] = useState<ImageAnnotation[] | null>(null);
  const [writing, setWriting] = useState<ImageAnnotation | null>(null);
  const [bounds, setBounds] = useState<DOMRect | null>(null);
  const selected = markup.tool === "select" ? markup.selected : undefined;
  const selectedMark = selected && preview?.id === selected.id ? preview : selected;
  const shape = selectedMark && isMarkupShape(selectedMark) ? markupSelection(selectedMark, size, scale) : undefined;
  const frame = shape?.frame;
  const handleWidth = frame ? Math.min(MARKUP_HANDLE_SIZE, frame.width * scale / 2) : MARKUP_HANDLE_SIZE;
  const handleHeight = frame ? Math.min(MARKUP_HANDLE_SIZE, frame.height * scale / 2) : MARKUP_HANDLE_SIZE;
  const plainMark = selectedMark && !isMarkupShape(selectedMark) && selectedMark.id !== writing?.id ? selectedMark : undefined;
  useLayoutEffect(() => {
    if (!plainMark) return;
    const group = surface.current?.querySelector<SVGGElement>(`g[data-mark-id="${CSS.escape(plainMark.id)}"]`);
    setBounds(group?.getBBox() ?? null);
  }, [plainMark, size.width, size.height]);
  const release = useCallback(() => {
    const active = gesture.current;
    gesture.current = null;
    if (active && surface.current?.hasPointerCapture(active.id)) surface.current.releasePointerCapture(active.id);
    notify.current?.(false);
    setPreview(null);
    setErased(null);
  }, []);
  useEffect(() => {
    const cancel = () => { if (gesture.current) release(); };
    const visibility = () => { if (document.hidden) cancel(); };
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", visibility);
      cancel();
    };
  }, [markup.tool, locked, release]);
  function finishText(mark: ImageAnnotation | null) {
    setWriting(null);
    if (!locked && mark?.text.trim()) markup.put(mark);
  }
  const canBegin = (event: PointerEvent) => !locked && !gesture.current && event.button === 0 && event.isPrimary;
  function capture(event: PointerEvent<HTMLElement>, active: Gesture) {
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    gesture.current = active;
    notify.current?.(true);
    surface.current?.setPointerCapture(event.pointerId);
  }
  function begin(event: PointerEvent<HTMLElement>, mark: ImageAnnotation, start: MarkupPoint, operation: Operation) {
    capture(event, { kind: "mark", id: event.pointerId, start, original: mark, current: mark, operation });
    setPreview(mark);
  }
  function eraseTo(active: EraserGesture, point: MarkupPoint) {
    const result = eraseImageMarkup(active.marks, size, active.last, point, markup.eraserSize / (2 * scale), active.touched);
    active.last = point;
    if (result === active.marks) return;
    active.marks = result;
    setErased(result);
  }
  function placeCursor(point: MarkupPoint) {
    const cursor = eraserCursor.current;
    if (!cursor) return;
    cursor.style.left = `${point.x * 100}%`;
    cursor.style.top = `${point.y * 100}%`;
    cursor.hidden = point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1;
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLTextAreaElement) return;
    event.stopPropagation();
    if (!canBegin(event)) return;
    const point = insideImage(position(event, event.currentTarget.getBoundingClientRect()));
    if (markup.tool === "eraser") {
      const active: EraserGesture = { kind: "eraser", id: event.pointerId, last: point, marks: markup.marks, touched: new Set() };
      capture(event, active);
      placeCursor(point);
      eraseTo(active, point);
      return;
    }
    const id = (event.target as Element).closest("[data-mark-id]")?.getAttribute("data-mark-id");
    const hit = markup.marks.find(mark => mark.id === id);
    let mark: ImageAnnotation;
    if (markup.tool === "select") {
      markup.select(hit?.id ?? null);
      if (!hit) { event.currentTarget.focus({ preventScroll: true }); return; }
      mark = hit;
    } else {
      if (markup.marks.length >= 100) return;
      mark = { id: crypto.randomUUID(), kind: markup.tool, color: markup.color, width: markup.width, text: "", points: [point] };
    }
    if (markup.tool === "text") {
      event.preventDefault();
      setWriting(mark);
      return;
    }
    begin(event, mark, point, { type: markup.tool === "select" ? "move" : "draw" });
  }
  function resizeFromPointer(event: PointerEvent<HTMLButtonElement>, handle: MarkupHandle) {
    event.stopPropagation();
    if (!selected || !surface.current || !canBegin(event)) return;
    const start = position(event, surface.current.getBoundingClientRect());
    begin(event, selected, start, { type: "resize", handle });
  }
  const start = writing?.points[0];
  return <div className={styles.surface} ref={surface} role="application" aria-label="画面标记" tabIndex={0}
    data-tool={markup.tool} data-stroke-count={markup.marks.length} aria-disabled={locked}
    onPointerDown={pointerDown}
    onPointerLeave={() => { if (eraserCursor.current) eraserCursor.current.hidden = true; }}
    onPointerMove={event => {
      const active = gesture.current;
      if (markup.tool !== "eraser" && !active) return;
      const box = event.currentTarget.getBoundingClientRect();
      const point = position(event, box);
      if (markup.tool === "eraser") placeCursor(point);
      if (!active || active.id !== event.pointerId) return;
      if (active.kind === "eraser") { eraseTo(active, point); return; }
      const samples = active.operation.type === "draw" && active.current.kind === "pen"
        ? (event.nativeEvent.getCoalescedEvents?.() ?? []).map(sample => position(sample, box)) : [];
      active.current = extend(active, point, size, samples);
      setPreview(active.current);
    }}
    onPointerUp={event => {
      const active = gesture.current;
      if (!active || active.id !== event.pointerId) return;
      event.stopPropagation();
      const end = position(event, event.currentTarget.getBoundingClientRect());
      if (active.kind === "eraser") {
        eraseTo(active, end);
        release();
        if (!locked) markup.replaceMarks(active.marks);
        return;
      }
      const mark = extend(active, end, size);
      release();
      if (locked) return;
      if (active.operation.type !== "draw") {
        if (mark !== active.original) markup.put(mark);
        return;
      }
      const tip = insideImage(end);
      if (mark.kind !== "pen" && tip.x === active.start.x && tip.y === active.start.y) return;
      markup.put(mark);
      if (isMarkupShape(mark)) {
        markup.setTool("select");
        markup.select(mark.id);
      }
    }}
    onPointerCancel={e => { if (gesture.current?.id === e.pointerId) release(); }}
    onLostPointerCapture={e => { if (gesture.current?.id === e.pointerId) release(); }}
    onDoubleClick={e => {
      e.stopPropagation();
      if (locked || markup.tool !== "select") return;
      const id = (e.target as Element).closest("[data-mark-id]")?.getAttribute("data-mark-id");
      const mark = markup.marks.find(item => item.id === id && item.kind === "text");
      if (mark) setWriting(mark);
    }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229 || locked || writing) return;
      if (e.key === "Escape" && (gesture.current || selected || markup.tool === "eraser")) {
        e.preventDefault();
        e.stopPropagation();
        if (gesture.current) release();
        else if (markup.tool === "eraser") markup.setTool("pen");
        else {
          markup.select(null);
          surface.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (gesture.current) {
        if ((e.ctrlKey || e.metaKey) && /^[zy]$/iu.test(e.key)) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      if (!selected) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); markup.remove(); }
      const delta = keyDelta(e, size);
      if (delta) {
        e.preventDefault();
        const mark = moved(selected, delta.x, delta.y);
        if (mark !== selected) markup.put(mark);
      }
    }}>
    <div className={styles.drawingLayer}>
      <svg viewBox={`0 0 ${size.width} ${size.height}`} className={styles.drawing} aria-hidden="true">
        {(erased ?? markup.marks).map(mark => mark.id === writing?.id ? null : <Glyph key={mark.id}
          mark={preview?.id === mark.id ? preview : mark} {...size} />)}
        {preview && markup.tool !== "select" ? <Glyph mark={preview} {...size} /> : null}
        {plainMark && bounds ? <rect className={styles.selection} x={bounds.x - 4} y={bounds.y - 4} width={bounds.width + 8} height={bounds.height + 8} /> : null}
      </svg>
      {writing && start ? <textarea key={writing.id} autoFocus aria-label="图上文字" maxLength={500} className={styles.onImageText}
        style={{ left: `${start.x * 100}%`, top: `${start.y * 100}%`, color: writing.color, fontSize: Math.max(18, writing.width * 5),
          maxWidth: Math.max(80, size.width * (1 - start.x)) }} value={writing.text}
        onChange={e => setWriting({ ...writing, text: e.currentTarget.value })}
        onBlur={() => finishText(writing)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
            e.preventDefault(); e.stopPropagation(); finishText(e.key === "Escape" ? null : writing);
          }
        }} /> : null}
    </div>
    {markup.tool === "eraser" && !locked ? <span ref={eraserCursor} hidden aria-hidden="true" className={styles.markupEraserCursor}
      style={{ width: markup.eraserSize / scale, borderWidth: 1 / scale }} /> : null}
    {frame ? <div className={styles.shapeSelection} aria-hidden="true"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, borderWidth: 1 / scale }} /> : null}
    {selected && shape?.controls.map(({ label, handle, point, cursor }) => (
      <button key={label} type="button" disabled={locked} className={styles.shapeHandle}
        aria-label={`调整${markLabels[selected.kind]}${label}`}
        style={{
          left: `${point.x * 100}%`,
          top: `${point.y * 100}%`,
          width: handleWidth,
          height: handleHeight,
          transform: `translate(-50%, -50%) scale(calc(1 / var(--image-scale, ${scale})))`,
          cursor: locked ? "default" : cursor,
        }}
        onPointerDown={event => resizeFromPointer(event, handle)}
        onKeyDown={event => {
          if (locked || gesture.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          const delta = keyDelta(event, size);
          if (!delta) return;
          event.preventDefault();
          event.stopPropagation();
          const mark = resizeMarkup(selected, handle, delta, size);
          if (mark !== selected) markup.put(mark);
        }} />
    ))}
  </div>;
}
