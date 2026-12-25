"use client";

import { useLayoutEffect, useRef } from "react";
import {
  motionEase,
  motionTime,
  observeMotionCancellation,
  reducedMotion,
} from "../../components/interactions/motion-policy";

/** Move visible articles only. Virtuoso measures the surrounding grid cells. */
export function useComparisonMotion(comparing: boolean) {
  const list = useRef<HTMLElement>(null);
  const previous = useRef(new Map<HTMLElement, number>());

  const capture = () => {
    if (!list.current || document.hidden || reducedMotion()) return;
    for (const card of list.current.querySelectorAll<HTMLElement>("article[data-compact]")) {
      const { top, bottom } = card.getBoundingClientRect();
      if (top < window.innerHeight && bottom > 0) previous.current.set(card, top);
    }
  };

  useLayoutEffect(() => {
    if (!previous.current.size) return;
    const offsets = Array.from(previous.current, ([card, top]) => ({
      card,
      y: top - card.getBoundingClientRect().top,
    }));
    previous.current.clear();
    const duration = motionTime("--duration-normal", 180);
    if (!duration || document.hidden) return;
    const easing = motionEase();
    const animations = offsets.flatMap(({ card, y }) =>
      !card.isConnected || !card.animate || Math.abs(y) < 1 ? [] : [
        card.animate([{ transform: `translateY(${y}px)` }, { transform: "none" }], { duration, easing }),
      ],
    );
    if (!animations.length) return;
    const cancel = () => animations.forEach((animation) => animation.cancel());
    const unobserve = observeMotionCancellation(cancel);
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      animations.length = 0;
      unobserve();
    });
    return () => {
      unobserve();
      cancel();
    };
  }, [comparing]);

  return { list, capture };
}
