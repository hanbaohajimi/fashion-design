"use client";

import Image from "next/image";
import { useEffect, useRef, type MouseEventHandler, type Ref } from "react";
import { mountPearlMotion } from "./pearl-motion";
import pearlTexture from "./pearl-texture.png";
import styles from "./design-assistant-entry.module.css";

interface Props {
  variant: "toolbar" | "collapsed";
  panelId: string;
  expanded?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
}

export function DesignAssistantEntry({ variant, panelId, expanded = false, onClick, ref }: Props) {
  const orb = useRef<HTMLSpanElement>(null);
  const texture = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (orb.current && texture.current) return mountPearlMotion(orb.current, texture.current);
    return undefined;
  }, []);

  const label = variant === "toolbar" ? "设计助手" : "展开设计助手";
  return (
    <button
      ref={ref}
      type="button"
      className={styles.entry}
      aria-label={label}
      aria-controls={panelId}
      aria-expanded={expanded}
      data-canvas-assistant-entry
      data-canvas-assistant-toggle={variant === "toolbar" ? "" : undefined}
      data-guide={expanded ? undefined : "workspace-assistant"}
      data-guide-variant={variant}
      onClick={onClick}
    >
      <span ref={orb} className={styles.orb} aria-hidden="true" data-render-mode="static">
        <span className={styles.still}>
          <Image ref={texture} src={pearlTexture} alt="" loading="eager" unoptimized draggable={false} />
        </span>
      </span>
      <span>设计助手</span>
    </button>
  );
}
