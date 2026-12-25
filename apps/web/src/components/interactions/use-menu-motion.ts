"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { motionEase, motionTime, observeMotionCancellation } from "./motion-policy";
import { afterSurfaceMotion } from "./floating-position";

interface MenuAnimation {
  animation: Animation;
  from: number;
  to: number;
  cancel: () => void;
}

// React removes the live portal before the exit effect runs. The timeline
// still holds its eased progress even when the node no longer has styles.
function visibleFraction(active: MenuAnimation | null) {
  if (!active || active.animation.playState === "idle") return null;
  const progress = active.animation.effect?.getComputedTiming().progress;
  return progress == null ? null : active.from + (active.to - active.from) * progress;
}

/** Native details closes immediately. Only a noninteractive visual may outlive it. */
export function useMenuMotion(open: boolean, panel: RefObject<HTMLDivElement | null>, placement: "top" | "bottom", variant: "default" | "glide" | "instant" = "default") {
  const previous = useRef<{ element: HTMLDivElement; bounds: DOMRect; container: Element; above: boolean } | null>(null);
  const active = useRef<MenuAnimation | null>(null);
  useLayoutEffect(() => {
    const from = visibleFraction(active.current) ?? (open ? 0 : 1);
    const to = open ? 1 : 0;
    active.current?.cancel();
    if (!open && !previous.current) return;
    const glide = variant === "glide";
    const duration = variant === "instant" || document.hidden ? 0 :
      open ? motionTime(glide ? "--motion-select-enter" : "--motion-menu-enter", 180)
        : motionTime(glide ? "--motion-select-exit" : "--motion-menu-exit", 120);
    const play = (element: HTMLElement, above: boolean) => {
      const frame = (opacity: number) => ({
        opacity,
        transform: opacity === 1 ? "none" : glide ? `scale(${.95 + .05 * opacity})` :
          `translateY(${(above ? 6 : -6) * (1 - opacity)}px) scale(${.98 + .02 * opacity})`,
      });
      const animation = element.animate([frame(from), frame(to)], {
        duration: duration * Math.abs(to - from),
        easing: motionEase(!open && !glide),
      });
      // A closed menu may stay mounted in a long list. Release its cloned
      // presentation and cancellation listeners as soon as the motion ends.
      const finish = () => {
        if (active.current?.animation !== animation) return;
        active.current = null;
        animation.onfinish = null;
        stop();
        if (!open) element.remove();
      };
      const cancel = () => { finish(); animation.cancel(); };
      const stop = observeMotionCancellation(cancel);
      active.current = { animation, from, to, cancel };
      animation.onfinish = finish;
    };
    if (open && panel.current) {
      const element = panel.current;
      const container = element.closest("dialog[open]") ?? document.body;
      const capture = () => {
        if (!element.isConnected) return;
        const rect = element.getBoundingClientRect();
        const fixed = element.style.position === "fixed";
        const bounds = fixed ? DOMRect.fromRect({ x: Number.parseFloat(element.style.left) || rect.left, y: Number.parseFloat(element.style.top) || rect.top, width: element.offsetWidth || rect.width, height: element.offsetHeight || rect.height }) : rect;
        const above = element.dataset.actualPlacement ? element.dataset.actualPlacement === "top" : placement === "top";
        previous.current = { element, bounds, container, above };
      };
      capture();
      if (!duration || !element.animate) return;
      // The whole command list is usable on the first frame, including its focus target.
      play(element, previous.current?.above ?? placement === "top");
      window.addEventListener("resize", capture);
      window.addEventListener("scroll", capture, true);
      const stopSurface = afterSurfaceMotion(element, capture);
      return () => { window.removeEventListener("resize", capture); window.removeEventListener("scroll", capture, true); stopSurface(); };
    } else if (previous.current) {
      const { element, bounds, container, above } = previous.current;
      previous.current = null;
      if (!duration || !from || !element.animate || !bounds.width) return;
      if (!container.isConnected || (container instanceof HTMLDialogElement && !container.open)) return;
      const clone = element.cloneNode(true) as HTMLElement;
      clone.inert = true;
      clone.setAttribute("aria-hidden", "true");
      clone.removeAttribute("id");
      clone.querySelectorAll("[id]").forEach(item => item.removeAttribute("id"));
      Object.assign(clone.style, { position: "fixed", inset: "auto", left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, pointerEvents: "none", margin: "0", boxSizing: "border-box" });
      container.append(clone);
      play(clone, above);
    }
    return;
  }, [open, panel, placement, variant]);
  useLayoutEffect(() => () => { active.current?.cancel(); }, []);
}
