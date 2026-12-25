"use client";

import { useLayoutEffect, useRef } from "react";
import { useAssistantWindow } from "../../../components/AssistantWindow";
import styles from "./canvas-welcome.module.css";
import { CanvasAction } from "./CanvasAction";

function PatternStudy() {
  return (
    <svg
      className={styles.mark}
      width="224"
      height="144"
      viewBox="-10 -5 186 120"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform="rotate(-14 39 62)" stroke="var(--assistant-reference-border)">
        <rect x="10" y="23" width="58" height="74" rx="4" fill="var(--color-paper)" />
        <rect x="16" y="29" width="46" height="44" rx="2" fill="var(--color-welcome-lavender)" stroke="none" />
        <path d="M16 40h46m-46 4h46M16 60h46m-46 4h46M24 29v44m4-44v44M43 29v44m4-44v44" />
        <path d="M16 53h46M35 29v44" stroke="var(--color-paper)" strokeWidth="2" />
        <path d="M17 81h25M17 87h15" />
      </g>
      <g transform="rotate(14 127 62)" stroke="none">
        <rect x="98" y="23" width="58" height="74" rx="4" fill="var(--color-paper)" stroke="var(--color-study-outline)" />
        <rect x="108" y="29" width="42" height="18" rx="2" fill="var(--color-welcome-mist)" />
        <rect x="108" y="51" width="42" height="18" rx="2" fill="var(--color-primary-fill)" />
        <rect x="108" y="73" width="42" height="18" rx="2" fill="var(--color-action)" />
        <path d="M143 32v3m3-3v3M143 54v3m3-3v3M143 76v3m3-3v3" stroke="var(--color-paper)" />
      </g>
      <rect x="48" y="7" width="70" height="92" rx="4" fill="var(--color-paper)" stroke="var(--color-study-outline)" />
      <path d="M55 30h56M55 54h56M55 83h56M83 12v79" stroke="var(--color-study-outline)" strokeDasharray="2 3" opacity=".65" />
      <path d="M55 20v-6h6m44 0h6v6m0 66v6h-6m-44 0h-6v-6" stroke="var(--color-study-outline)" opacity=".6" />
      <path d="M75 25 78 20h10l3 5 13 5 8 36-8 3-6-22 3 35-15 2-3-4-3 4-15-2 3-35-6 22-8-3 8-36Z" fill="var(--color-action-subtle)" />
      <path d="m78 20 5 23 5-23m-13 5-3 5 5 1-3 3 9 12v34m8-55 3 5-5 1 3 3-9 12M63 30l5 17m35-17-5 17M70 62l7-3m12 0 7 3M90 42l6-1" />
      <path d="m55 62 8 3m40 0 8-3M69 79l10 1m8 0 10-1" strokeDasharray="1.5 2" />
      <circle cx="86" cy="52" r="1" />
      <circle cx="86" cy="60" r="1" />
    </svg>
  );
}

export function CanvasWelcome({
  canEdit,
  assistantOpen,
  onStart,
  onUpload,
  onSketch,
}: {
  canEdit: boolean;
  assistantOpen: boolean;
  onStart?: ((focusInput: boolean) => void) | undefined;
  onUpload: () => void;
  onSketch: () => void;
}) {
  const pointer = useRef("mouse");
  const welcome = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const assistant = useAssistantWindow();
  const floatingSurface = assistant?.floatingSurface;
  const actionLabel = (label: string) =>
    assistant?.mode === "mobile" ? { label } : { label, text: label };

  // Center only the empty-state controls in the larger free portion of the
  // board. The assistant can keep a saved position on either side after resize.
  useLayoutEffect(() => {
    const frame = welcome.current;
    const controls = content.current;
    const dialog = floatingSurface?.current;
    if (!frame || !controls || !dialog) return;
    const reset = () => {
      frame.style.paddingInline = "";
      controls.style.transform = "";
    };
    const place = () => {
      if (!dialog.open) return reset();
      if (dialog.hasAttribute("data-adjusting")) return;
      const board = frame.getBoundingClientRect();
      const panel = dialog.getBoundingClientRect();
      const left = Math.max(0, panel.left - board.left - 12);
      const right = Math.max(0, board.right - panel.right - 12);
      // Reserve the available width for container queries in a single step.
      // Only the controls' translation interpolates between the two centres.
      const inset = Math.max(0, (board.width - Math.max(left, right)) / 2);
      frame.style.paddingInline = `${inset}px`;
      controls.style.transform = `translateX(${right > left ? inset : -inset}px)`;
    };
    place();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    resize?.observe(frame, { box: "border-box" });
    const move = new MutationObserver(place);
    move.observe(dialog, { attributeFilter: ["style", "open", "data-adjusting"] });
    return () => {
      resize?.disconnect();
      move.disconnect();
      reset();
    };
  }, [floatingSurface]);

  return (
    <section
      ref={welcome}
      className={styles.welcome}
      aria-label="开始创作"
    >
      <div ref={content} className={styles.content}>
        <PatternStudy />
        <h2>
          {!canEdit
            ? "白板中还没有素材"
            : assistantOpen
              ? "把参考素材放在这里"
              : "从一个想法开始"}
        </h2>
        {canEdit ? (
          <>
            <div className={styles.actions}>
              {!assistantOpen && onStart ? (
                <CanvasAction
                  {...actionLabel("描述设计想法")}
                  icon="comment"
                  className={styles.primary}
                  type="button"
                  onPointerDown={(event) => {
                    pointer.current = event.pointerType;
                  }}
                  onClick={(event) =>
                    onStart(event.detail === 0 || pointer.current !== "touch")
                  }
                />
              ) : null}
              <CanvasAction {...actionLabel("上传参考图")} icon="image" onClick={onUpload} />
              <CanvasAction {...actionLabel("绘制草图")} icon="annotate" onClick={onSketch} />
            </div>
            <small>{assistantOpen ? "选中画布素材即可引用到对话。" : "也可以将参考图拖到画布上，或直接粘贴。"}</small>
          </>
        ) : null}
      </div>
    </section>
  );
}
