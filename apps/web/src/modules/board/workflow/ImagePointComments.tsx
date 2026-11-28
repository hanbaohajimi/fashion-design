"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { imagePointCommentsSchema, type ImagePointComment } from "@fashion/shared";
import { usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./image-markup.module.css";
import { TooltipButton } from "../../../components/WarmTooltip";

export function useImagePointComments(assetId: string) {
  const [pins, setPins] = useState<ImagePointComment[]>([]);
  const [activeId, select] = useState<string | null>(null);
  const completed = pins.filter(pin => pin.text.trim()).map(pin => ({ ...pin, text: pin.text.trim() }));
  const persistence = usePersistentDraft({
    objectKey: `image-point-comments:${assetId}`, value: completed, baseline: "[]",
    restore: (value: ImagePointComment[]) => {
      const parsed = imagePointCommentsSchema.safeParse(value);
      setPins(parsed.success ? parsed.data : []); select(null);
    },
  });
  function place(point: ImagePointComment["point"]) {
    const remaining = pins.filter(pin => pin.text.trim());
    if (remaining.length >= 100) return;
    const pin = { id: crypto.randomUUID(), point, text: "" };
    setPins([...remaining, pin]); select(pin.id);
  }
  function open(id: string | null) {
    setPins(current => current.filter(pin => pin.id === id || pin.text.trim()));
    select(id);
  }
  return {
    pins, completed, activeId, ready: persistence.ready, place, open,
    write: (id: string, text: string) => setPins(current => current.map(pin => pin.id === id ? { ...pin, text } : pin)),
    remove: (id: string) => { setPins(current => current.filter(pin => pin.id !== id)); select(null); },
    checkpoint: (requireSaved = false) => persistence.checkpoint(completed, "[]", requireSaved),
    clear: () => { void persistence.acknowledge(completed); setPins([]); select(null); },
    acknowledge: async (snapshot: ImagePointComment[]) => {
      await persistence.acknowledge(snapshot);
      setPins(current => current.filter(pin => pin.text.trim() && !snapshot.some(sent =>
        sent.id === pin.id && sent.text === pin.text.trim() && sent.point.x === pin.point.x && sent.point.y === pin.point.y)));
      select(null);
    },
  };
}

export function ImagePointComments({ editor, scale, locked }: {
  editor: ReturnType<typeof useImagePointComments>; scale: number; locked: boolean;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [popup, setPopup] = useState<{ host: HTMLElement; left: number; top: number; width: number } | null>(null);
  const active = editor.pins.find(pin => pin.id === editor.activeId);
  const index = editor.pins.findIndex(pin => pin.id === editor.activeId);
  const popupHost = popup?.host, activeId = active?.id;
  useLayoutEffect(() => {
    const anchor = layer.current?.querySelector<HTMLElement>('[aria-expanded="true"]');
    const host = layer.current?.closest<HTMLElement>('[aria-label="图片查看区域"]');
    if (!anchor || !host) { setPopup(null); return; }
    const position = () => {
      const mark = anchor.getBoundingClientRect(), bounds = host.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const width = Math.min(294, Math.max(1, bounds.width - 16)), height = field.current?.parentElement?.offsetHeight ?? 46;
      const right = mark.right - bounds.left + 10, left = mark.left - bounds.left - width - 10;
      const side = right + width <= bounds.width - 8 ? right : left >= 8 ? left : null;
      const y = side !== null ? mark.top - bounds.top + (mark.height - height) / 2 : mark.bottom - bounds.top + 8;
      setPopup({ host, width, left: side ?? Math.min(Math.max(8, right - width / 2), bounds.width - width - 8),
        top: Math.max(6, Math.min(bounds.height - height - 6, y)) });
    };
    const observer = new ResizeObserver(position);
    observer.observe(host); observer.observe(anchor);
    if (field.current?.parentElement) observer.observe(field.current.parentElement);
    const frame = anchor.closest("[data-image-frame]");
    const camera = new MutationObserver(position);
    if (frame) camera.observe(frame, { attributes: true, attributeFilter: ["style"] });
    position();
    return () => { observer.disconnect(); camera.disconnect(); };
  }, [activeId, active?.point.x, active?.point.y, popupHost, scale]);
  useLayoutEffect(() => { if (popupHost && activeId) field.current?.focus({ preventScroll: true }); }, [popupHost, activeId]);
  function closeField(remove = false) {
    if (!active) return;
    const id = active.id;
    if (remove) editor.remove(id); else editor.open(null);
    if (!remove && active.text.trim()) layer.current?.querySelector<HTMLElement>(`[data-pin-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    else popup?.host.focus({ preventScroll: true });
  }
  return <div ref={layer} className={styles.commentLayer} aria-label="图上评论" style={{ "--pin-scale": `var(--image-scale, ${scale})` } as CSSProperties}>
    {editor.pins.map((pin, i) => <TooltipButton key={pin.id} type="button" className={styles.commentPin} data-pin-id={pin.id}
      aria-label={`评论 ${i + 1}`} title={pin.text || `评论 ${i + 1}`} aria-expanded={pin.id === editor.activeId}
      disabled={locked} style={{ left: `${pin.point.x * 100}%`, top: `${pin.point.y * 100}%` }}
      onClick={() => { if (pin.id === activeId) field.current?.focus({ preventScroll: true }); else editor.open(pin.id); }}>{i + 1}</TooltipButton>)}
    {active && popup && createPortal(<div className={styles.pinEditor} style={{ left: popup.left, top: popup.top, width: popup.width }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <textarea key={active.id} rows={1} ref={field} aria-label={`评论 ${index + 1} 的内容`} maxLength={2000}
        value={active.text} disabled={locked} onChange={event => editor.write(active.id, event.currentTarget.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
            event.preventDefault(); event.stopPropagation(); closeField();
          }
        }} />
      <TooltipButton type="button" aria-label={`删除评论 ${index + 1}`} title="删除这条评论" disabled={locked}
        onClick={() => closeField(true)}><WorkspaceIcon name="close" /></TooltipButton>
    </div>, popup.host)}
  </div>;
}
