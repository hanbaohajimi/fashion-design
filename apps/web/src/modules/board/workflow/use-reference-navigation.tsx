"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor, TLShape } from "tldraw";
import { motionOptions } from "../../../components/ui-config";
import { centerCameraForViewport } from "./canvas-placements";
import styles from "./reference-navigation.module.css";

/** Temporary camera navigation never changes selection, materials, or the edited draft. */
export function useReferenceNavigation(
  editor: Editor,
  scope: string,
  resolve: (id: string, instances?: readonly string[]) => readonly TLShape[],
) {
  const origin = useRef<{
    scope: string;
    editor: Editor;
    camera: { x: number; y: number; z: number };
    viewport: { w: number; h: number };
    returning: boolean;
    onReturn?: (() => void) | undefined;
  } | null>(null);
  const [target, setTarget] = useState<{ id: string; scope: string } | null>(
    null,
  );
  if (target && target.scope !== scope) setTarget(null);
  const resolver = useRef(resolve);
  useEffect(() => {
    resolver.current = resolve;
  }, [resolve]);
  const dismiss = useCallback(() => {
    origin.current = null;
    setTarget(null);
  }, []);
  const workingView = useCallback(() => {
    const saved = origin.current;
    return saved?.scope === scope && saved.editor === editor ? { ...saved.camera, ...saved.viewport } : null;
  }, [scope, editor]);
  const goBack = useCallback(() => {
    const saved = origin.current;
    if (!saved || saved.scope !== scope || saved.editor !== editor) return;
    const options = motionOptions();
    saved.returning = true;
    editor.setCamera(
      centerCameraForViewport(
        saved.camera,
        saved.viewport,
        editor.getViewportScreenBounds(),
      ),
      options,
    );
    setTarget(null);
    if (options.animation) {
      // A reload during the return flight still belongs to its destination. A
      // later gesture or camera command takes ownership of the viewport again.
      editor.once("stop-camera-animation", () => {
        if (origin.current === saved && saved.returning) origin.current = null;
      });
    } else origin.current = null;
    saved.onReturn?.();
  }, [editor, scope]);
  const visit = useCallback(
    (id: string, instances?: readonly string[], onReturn?: () => void) => {
      if (!id) return false;
      const shape = resolver
        .current(id, instances)
        .find((item) => !editor.isShapeHidden(item));
      const bounds = shape && editor.getShapePageBounds(shape);
      if (!bounds) return false;
      if (!origin.current || origin.current.scope !== scope || origin.current.editor !== editor) {
        const camera = editor.getCamera(),
          viewport = editor.getViewportScreenBounds();
        origin.current = {
          editor, scope, returning: false,
          camera: { x: camera.x, y: camera.y, z: camera.z },
          viewport: { w: viewport.w, h: viewport.h },
          onReturn,
        };
      }
      origin.current.returning = false;
      editor.zoomToBounds(bounds, {
        targetZoom: 1,
        inset: Math.min(100, editor.getViewportScreenBounds().w * 0.12),
        ...motionOptions(),
      });
      setTarget({ id, scope });
      return true;
    },
    [editor, scope],
  );
  useEffect(() => {
    if (origin.current && (origin.current.scope !== scope || origin.current.editor !== editor)) origin.current = null;
  }, [editor, scope]);
  useEffect(() => {
    if (!target) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector(
          "dialog:modal,[data-adjusting='true'],[data-popup-kind],[data-voice-state='listening'],[data-voice-state='requesting'],[data-voice-state='finishing']",
        )
      )
        return;
      if (
        document.activeElement?.hasAttribute("aria-describedby") &&
        document.querySelector(
          '[role="tooltip"]:not([hidden]):not([aria-hidden="true"])',
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      goBack();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [goBack, target]);
  return {
    visit,
    dismiss,
    workingView,
    hud: target ? (
      <div
        className={styles.hud}
        data-reference-navigation
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <span role="status">已聚焦到引用素材</span>
        <button type="button" onClick={goBack}>
          返回节点
        </button>
        <button type="button" className={styles.stay} onClick={dismiss}>留在此处</button>
      </div>
    ) : null,
  };
}
