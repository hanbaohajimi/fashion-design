"use client";

import { useId, useState, type CSSProperties } from "react";
import { createImeGuard } from "../../../components/assistant-ime";
import type { useMaskedImageEdit } from "./use-masked-image-edit";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./image-markup.module.css";
import { TooltipButton } from "../../../components/WarmTooltip";

type Edit = ReturnType<typeof useMaskedImageEdit>;
export function ImageBrushSize({ edit, erasing, locked }: { edit: Edit; erasing: boolean; locked: boolean }) {
  if (!erasing && edit.markup.tool === "select" && !edit.markup.selected) return null;
  const { label, min, max, value, change } = erasing
    ? { label: "擦除笔刷大小", min: 2, max: 16, value: Math.round(edit.brushRatio * 100),
        change: (next: number) => edit.setBrushRatio(next / 100) }
    : edit.markup.tool === "eraser"
      ? { label: "标注橡皮大小", min: 8, max: 64, value: edit.markup.eraserSize, change: edit.markup.setEraserSize }
      : { label: "笔画粗细", min: 1, max: 36, value: edit.markup.width, change: edit.markup.setWidth };
  const progress = { "--brush-progress": `${(value - min) / (max - min) * 100}%` } as CSSProperties;
  return <label className={styles.slider} style={progress}>
    <input type="range" aria-orientation="vertical" aria-label={label} min={min} max={max} value={value}
      aria-valuetext={erasing ? `${value}%` : `${value} 像素`} disabled={locked}
      onChange={event => change(event.currentTarget.valueAsNumber)} />
    <span aria-hidden="true">{value}{erasing ? "%" : "px"}</span>
  </label>;
}

export function ImageEditComposer({ edit, busy, locked, pending, placeholder, onSubmit }: {
  edit: Edit; busy: boolean; locked: boolean; pending: boolean; placeholder?: string | undefined; onSubmit: () => void;
}) {
  const [ime] = useState(createImeGuard);
  const hint = useId();
  const send = !busy && (pending || (!locked && edit.markupReady && Boolean(edit.prompt.trim())));
  return <form className={styles.composer} aria-label="局部修改工具" onSubmit={e => { e.preventDefault(); if (send) onSubmit(); }}>
    <span className={styles.composerIcon} aria-hidden="true"><WorkspaceIcon name="annotate" /></span>
    <textarea rows={1} aria-label="局部修改说明" placeholder={placeholder} maxLength={4000} value={edit.prompt} disabled={locked}
      aria-describedby={hint} aria-keyshortcuts="Enter"
      onCompositionStart={ime.start} onCompositionEnd={ime.end}
      onChange={e => edit.setPrompt(e.currentTarget.value)} onKeyDown={e => {
        if (ime.blocks(e.nativeEvent)) {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) e.preventDefault();
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault(); if (send) onSubmit();
        }
      }} />
    <span className={styles.composerHint} id={hint}>Shift + Enter 换行</span>
    <TooltipButton type="submit" aria-label={pending ? "重试局部修改" : "发送修改"} title={pending ? "重试局部修改" : "发送修改"}
      disabled={!send} aria-busy={busy}><WorkspaceIcon name={busy ? "spinner" : "send"} /></TooltipButton>
  </form>;
}
