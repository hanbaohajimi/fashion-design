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
    move: (id: string, dx: number, dy: number) => setPins(current => current.map(pin => pin.id === id ? {
      ...pin,
      point: {
        x: Math.max(0, Math.min(1, pin.point.x + dx)),
        y: Math.max(0, Math.min(1, pin.point.y + dy)),
      },
    } : pin)),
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
    const workspace = host.closest('[aria-label="图片工作区"]');
    const toolbar = workspace?.querySelector('nav[aria-label="图片工具"]');
    const header = workspace?.querySelector(":scope > header");
    const position = () => {
      const mark = anchor.getBoundingClientRect(), bounds = host.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const width = Math.min(340, Math.max(1, bounds.width - 16)), height = field.current?.parentElement?.offsetHeight ?? 46;
      const right = mark.right - bounds.left + 10, left = mark.left - bounds.left - width - 10;
      const side = right + width <= bounds.width - 8 ? right : left >= 8 ? left : null;
      const x = side ?? Math.min(Math.max(8, mark.left - bounds.left + (mark.width - width) / 2), bounds.width - width - 8);
      const minY = (header?.getBoundingClientRect().bottom ?? bounds.top) - bounds.top + 8;
      const maxY = bounds.height - height - 8;
      let y = mark.top - bounds.top + (mark.height - height) / 2;
      if (side === null) {
        const below = mark.bottom - bounds.top + 8;
        y = below <= maxY ? below : mark.top - bounds.top - height - 8;
      }
      let top = Math.min(maxY, Math.max(minY, y));
      // Keep the active field clear of the draggable tool bar, including after zoom or a line wrap.
      const bar = toolbar?.getBoundingClientRect();
      if (bar && x + bounds.left < bar.right && x + width + bounds.left > bar.left) {
        const above = bar.top - bounds.top - height - 8, below = bar.bottom - bounds.top + 8;
        if (top > above && top < below) {
          if (above >= minY && (below > maxY || top - above <= below - top)) top = above;
          else if (below <= maxY) top = below;
        }
      }
      setPopup(previous => previous?.host === host && previous.width === width && previous.left === x && previous.top === top
        ? previous : { host, width, left: x, top });
    };
    const observer = new ResizeObserver(position);
    observer.observe(host); observer.observe(anchor);
    if (toolbar) observer.observe(toolbar);
    if (field.current?.parentElement) observer.observe(field.current.parentElement);
    const frame = anchor.closest("[data-image-frame]");
    const camera = new MutationObserver(position);
    if (frame) camera.observe(frame, { attributes: true, attributeFilter: ["style"] });
    if (toolbar) camera.observe(toolbar, { attributes: true, attributeFilter: ["style"] });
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
      aria-description="方向键微调评论位置，按住 Shift 加快"
      disabled={locked} style={{ left: `${pin.point.x * 100}%`, top: `${pin.point.y * 100}%` }}
      onKeyDown={event => {
        if (locked || event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
        const dx = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const dy = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? .1 : .01;
        editor.move(pin.id, dx * step, dy * step);
      }}
      onClick={() => { if (pin.id === activeId) field.current?.focus({ preventScroll: true }); else editor.open(pin.id); }}>
      <span>{i + 1}</span>
    </TooltipButton>)}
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
      <button type="button" aria-label={`删除评论 ${index + 1}`} disabled={locked} onClick={() => closeField(true)}>删除</button>
      <TooltipButton type="button" className={styles.pinDone} aria-label={`完成评论 ${index + 1}`} title="完成编辑" disabled={locked}
        onClick={() => closeField()}><WorkspaceIcon name="check" /></TooltipButton>
    </div>, popup.host)}
  </div>;
}
