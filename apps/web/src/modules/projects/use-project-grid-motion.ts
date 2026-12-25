"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { motionEase, motionTime, reducedMotion } from "../../components/interactions/motion-policy";
import type { Project } from "./project-types";

interface Pose { x: number; y: number; opacity: number }
interface CardPosition extends Pose { node: HTMLElement; width: number; height: number }
interface Flight { animation: Animation; from: Pose; to: Pose; ghost: HTMLElement | null }
// A row wrap has two visuals for one project. Only the live card can be retargeted.
type Flights = Map<string | symbol, Flight>;

function measure(root: HTMLElement, key: string) {
  const bounds = root.getBoundingClientRect();
  const cards = new Map<string, CardPosition>();
  // Positions stay relative to the grid when the document scrolls or its header changes.
  for (const node of root.querySelectorAll<HTMLElement>(":scope > [data-project-card]")) {
    const rect = node.getBoundingClientRect();
    cards.set(node.dataset.projectId ?? "", {
      node, x: rect.left - bounds.left, y: rect.top - bounds.top,
      width: rect.width, height: rect.height, opacity: 1,
    });
  }
  return { bounds, cards, key };
}

function interrupt(flights: Flights, returning?: Set<string>) {
  const positions = new Map<string, Pose>();
  for (const [id, { animation, from, to, ghost }] of flights) {
    // An unrelated removal can finish independently. An undo takes over its visible pose.
    if (typeof id === "string") {
      if (ghost && returning && !returning.has(id)) continue;
      const progress = animation.effect?.getComputedTiming().progress ?? 1;
      positions.set(id, {
        x: from.x + (to.x - from.x) * progress,
        y: from.y + (to.y - from.y) * progress,
        opacity: from.opacity + (to.opacity - from.opacity) * progress,
      });
    }
    animation.onfinish = null;
    animation.cancel();
    ghost?.remove();
    flights.delete(id);
  }
  return positions;
}

function play(
  flights: Flights, id: string | symbol, node: HTMLElement, from: Pose, to: Pose,
  options: KeyframeAnimationOptions, exiting = false,
) {
  const anchor = exiting ? from : to;
  const frames = [from, to].map((pose) => ({
    transform: `translate(${pose.x - anchor.x}px, ${pose.y - anchor.y}px)`,
    ...((from.opacity !== 1 || to.opacity !== 1) && { opacity: pose.opacity }),
  }));
  const animation = node.animate?.(frames, { ...options, fill: exiting ? "both" : "backwards" });
  if (!animation) {
    if (exiting) node.remove();
    return;
  }
  flights.set(id, { animation, from, to, ghost: exiting ? node : null });
  animation.onfinish = () => {
    flights.delete(id);
    if (exiting) node.remove();
  };
}

function copyAt(root: HTMLElement, card: CardPosition, from: Pose) {
  const ghost = card.node.cloneNode(true) as HTMLElement;
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.removeAttribute("data-project-id");
  ghost.removeAttribute("data-project-card");
  ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  ghost.querySelectorAll("details").forEach((node) => node.removeAttribute("open"));
  Object.assign(ghost.style, {
    position: "absolute", left: `${from.x}px`, top: `${from.y}px`,
    width: `${card.width}px`, height: `${card.height}px`, margin: "0", pointerEvents: "none", zIndex: "1",
  });
  root.append(ghost);
  return ghost;
}

export function useProjectGridMotion(projects: readonly Project[], resultKey: string | null) {
  const ref = useRef<HTMLElement>(null);
  const previous = useRef<ReturnType<typeof measure> | null | undefined>(undefined);
  const flights = useRef<Flights>(new Map());
  useEffect(() => {
    const root = ref.current;
    const running = flights.current;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const reset = () => {
      interrupt(running);
      previous.current = null;
    };
    const revealFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible")) return;
      const id = event.target.closest<HTMLElement>("[data-project-card]")?.dataset.projectId;
      if (!id) return;
      const flight = running.get(id);
      if (!flight || flight.ghost) return;
      flight.animation.onfinish = null;
      flight.animation.cancel();
      running.delete(id);
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      const prior = previous.current;
      if (!root || !prior) return;
      const { width, height } = root.getBoundingClientRect();
      if (prior.bounds.width === width && prior.bounds.height === height) return;
      interrupt(running);
      previous.current = measure(root, prior.key);
    });
    if (root) resize?.observe(root);
    root?.addEventListener("focusin", revealFocus);
    media?.addEventListener("change", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      resize?.disconnect();
      interrupt(running);
      root?.removeEventListener("focusin", revealFocus);
      media?.removeEventListener("change", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, []);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const running = flights.current;
    if (resultKey === null || document.hidden || reducedMotion()) {
      interrupt(running);
      previous.current = null;
      return;
    }
    const prior = previous.current;
    const sameList = prior != null && prior.key === resultKey;
    const ids = projects.map((project) => project.id);
    if (sameList && ids.length === prior.cards.size) {
      const previousIds = prior.cards.keys();
      // The server can acknowledge an optimistic update while its cards are still moving.
      if (ids.every((id) => id === previousIds.next().value)) return;
    }
    const poses = interrupt(running, sameList ? new Set(ids) : undefined);
    const next = measure(root, resultKey);
    previous.current = next;
    // A resize can be committed in the same frame as a mutation, before ResizeObserver.
    if (prior !== undefined && (!sameList || prior.bounds.width !== next.bounds.width)) {
      interrupt(running);
      return;
    }

    const reorder = motionTime("--motion-reorder", 200);
    const enter = prior ? motionTime("--duration-fast", 140) : motionTime("--duration-normal", 180);
    const stagger = motionTime("--motion-stagger-step", 24);
    const easing = motionEase();
    const visible = (y: number, height: number) => next.bounds.top + y < innerHeight && next.bounds.top + y + height > 0;
    let entered = 0;
    for (const [id, card] of next.cards) {
      if (!visible(card.y, card.height)) continue;
      const old = prior?.cards.get(id);
      const from = poses.get(id) ?? old;
      if (from) {
        const dx = Math.abs(from.x - card.x);
        const dy = Math.abs(from.y - card.y);
        if (old && dx > card.width / 2 && dy > card.height / 2) {
          // Keep covers and titles out of the intervening columns when a row wraps.
          const step = Math.sign(from.y - card.y) * 6;
          if (from.opacity && visible(from.y, old.height)) {
            play(running, Symbol(), copyAt(root, old, from), from,
              { x: from.x - step, y: from.y, opacity: 0 }, { duration: enter, easing }, true);
          }
          play(running, id, card.node, { x: card.x + step, y: card.y, opacity: 0 }, card,
            { duration: enter, delay: Math.min(2 * stagger, Math.max(0, reorder - enter)), easing });
        } else if (dx > 1 || dy > 1 || from.opacity !== 1) {
          play(running, id, card.node, from, card, { duration: reorder, easing });
        }
      } else if (entered < 6) {
        play(running, id, card.node, { x: card.x, y: card.y + 4, opacity: 0 }, card, {
          duration: enter, delay: Math.min(entered, 3) * stagger, easing,
        });
        entered += 1;
      }
    }
    if (!prior) return;
    let removed = 0;
    for (const [id, old] of prior.cards) {
      const from = poses.get(id) ?? old;
      if (next.cards.has(id) || !from.opacity || !visible(from.y, old.height) || removed >= 6) continue;
      const ghost = copyAt(root, old, from);
      play(running, id, ghost, from, { x: from.x, y: from.y + 6, opacity: 0 }, { duration: enter, easing }, true);
      removed += 1;
    }
  }, [projects, resultKey]);
  return ref;
}
