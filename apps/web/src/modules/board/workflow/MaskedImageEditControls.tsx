"use client";

import type { useMaskedImageEdit } from "./use-masked-image-edit";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./image-markup.module.css";
import { TooltipButton } from "../../../components/WarmTooltip";

type Edit = ReturnType<typeof useMaskedImageEdit>;
export function ImageBrushSize({ edit, erasing, locked }: { edit: Edit; erasing: boolean; locked: boolean }) {
  if (!erasing && edit.markup.tool === "select" && !edit.markup.selected) return null;
  if (!erasing && edit.markup.tool === "eraser") return (
    <label className={styles.slider}>
      <input type="range" aria-label="标注橡皮大小" min={8} max={64} value={edit.markup.eraserSize}
        aria-valuetext={`${edit.markup.eraserSize} 像素`} disabled={locked}
        onChange={event => edit.markup.setEraserSize(event.currentTarget.valueAsNumber)} />
    </label>
  );
  const label = erasing ? "擦除笔刷大小" : "笔画粗细";
  return <label className={styles.slider}>
    <input type="range" aria-label={label} min={erasing ? 2 : 1} max={erasing ? 16 : 36}
      value={erasing ? Math.round(edit.brushRatio * 100) : edit.markup.width} disabled={locked}
      aria-valuetext={erasing ? `${Math.round(edit.brushRatio * 100)}%` : `${edit.markup.width} 像素`}
      onChange={e => { if (erasing) edit.setBrushRatio(e.currentTarget.valueAsNumber / 100); else edit.markup.setWidth(e.currentTarget.valueAsNumber); }} />
  </label>;
}

export function ImageEditComposer({ edit, busy, locked, pending, placeholder, onSubmit }: {
  edit: Edit; busy: boolean; locked: boolean; pending: boolean; placeholder?: string | undefined; onSubmit: () => void;
}) {
  const send = !busy && (pending || (!locked && edit.markupReady && Boolean(edit.prompt.trim())));
  return <form className={styles.composer} aria-label="局部修改工具" onSubmit={e => { e.preventDefault(); if (send) onSubmit(); }}>
    <textarea rows={1} aria-label="局部修改说明" placeholder={placeholder} maxLength={4000} value={edit.prompt} disabled={locked}
      onChange={e => edit.setPrompt(e.currentTarget.value)} onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault(); if (send) onSubmit();
        }
      }} />
    <TooltipButton type="submit" aria-label={pending ? "重试局部修改" : "发送修改"} title={pending ? "重试局部修改" : "发送修改"}
      disabled={!send} aria-busy={busy}><WorkspaceIcon name={busy ? "spinner" : "send"} /></TooltipButton>
  </form>;
}
