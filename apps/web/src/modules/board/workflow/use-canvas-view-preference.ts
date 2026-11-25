"use client";

import { useEffect, useRef } from "react";
import type { Editor } from "tldraw";

type View = { x: number; y: number; z: number; w: number; h: number };

/** Personal camera preferences never write the shared canvas document. */
export function useCanvasViewPreference(
  editor: Editor, key: string, ready: boolean, workingView: () => View | null, visiting: boolean,
) {
  const flush = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!ready || !key) return;
    function snapshot() {
      const pinned = workingView();
      if (pinned) return JSON.stringify(pinned);
      const { x, y, z } = editor.getCamera();
      const { w, h } = editor.getViewportScreenBounds();
      return w > 1 && h > 1 ? JSON.stringify({ x, y, z, w, h }) : null;
    }
    // Closing an untouched tab must not replace another tab's newer position.
    let observed = snapshot();
    const save = () => {
      const next = snapshot();
      if (!next) return;
      try {
        if (next !== observed || localStorage.getItem(key) === null) localStorage.setItem(key, next);
        observed = next;
      } catch { /* Storage is optional. */ }
    };
    flush.current = save;
    let timer: ReturnType<typeof setTimeout>;
    const unlisten = editor.store.listen(() => {
      clearTimeout(timer);
      timer = setTimeout(save, 180);
    }, { scope: "session", source: "user" });
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      unlisten();
      window.removeEventListener("pagehide", save);
      save();
      flush.current = null;
    };
  }, [editor, key, ready, workingView]);

  // Choosing to stay at a reference can leave the camera completely still.
  const wasVisiting = useRef(false);
  useEffect(() => {
    if (visiting || wasVisiting.current) flush.current?.();
    wasVisiting.current = visiting;
  }, [visiting, ready, key]);
}
