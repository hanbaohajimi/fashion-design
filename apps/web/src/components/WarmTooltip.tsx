"use client";

import {
  cloneElement, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ComponentProps, type FocusEvent, type HTMLAttributes, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { afterSurfaceMotion, floatingPanelCoordinates } from "./interactions/floating-position";
import styles from "./warm-tooltip.module.css";

// Adapted from the user's React Bits WarmTooltip source: shared warmth and one
// travelling label, with viewport collision handling and no canvas pointer capture.
type Side = "top" | "bottom" | "left" | "right";
type Label = { content: ReactNode; shortcut: ReactNode; side: Side };
type Entry = Label & { id: string; anchor: HTMLElement; instant: boolean; visibleLabelSelector: string | undefined };
type Group = {
  id: string;
  activeId: string | null;
  delay: number;
  warm: () => boolean;
  show: (entry: Entry) => void;
  hide: (id: string, instant?: boolean) => void;
  updateLabel: (id: string, label: Label) => void;
};
const Context = createContext<Group | null>(null);
const EASE = [0.23, 1, 0.32, 1] as const;

function hasVisibleLabel(anchor: HTMLElement, selector: string | undefined) {
  return Boolean(selector && anchor.querySelector(selector)?.getClientRects().length);
}

export function WarmTooltipGroup({ children, delay = 400, warmWindow = 300, travel = 180 }: { children: ReactNode; delay?: number; warmWindow?: number; travel?: number }) {
  const id = useId();
  const [layer, setLayer] = useState<{ entry: Entry | null; container: Element | null }>({ entry: null, container: null });
  const active = useRef<Entry | null>(null);
  const warmUntil = useRef(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = useCallback((target: string, instant = false) => {
    if (active.current?.id !== target) return;
    clearTimeout(closeTimer.current);
    const close = () => {
      active.current = null;
      warmUntil.current = Date.now() + warmWindow;
      setLayer(current => ({ ...current, entry: null }));
    };
    if (instant) close(); else closeTimer.current = setTimeout(close, 80);
  }, [warmWindow]);
  const show = useCallback((next: Entry) => {
    clearTimeout(closeTimer.current);
    active.current = next;
    setLayer({ entry: next, container: next.anchor.closest("dialog[open]") ?? document.fullscreenElement ?? document.body });
  }, []);
  const updateLabel = useCallback((target: string, label: Label) => {
    const current = active.current;
    if (current?.id !== target) return;
    const entry = { ...current, ...label };
    active.current = entry;
    setLayer(layer => ({ ...layer, entry }));
  }, []);
  const warm = useCallback(() => Boolean(active.current) || Date.now() < warmUntil.current, []);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const activeId = layer.entry?.id ?? null;
  const group = useMemo(() => ({ id, activeId, delay, show, hide, warm, updateLabel }), [id, activeId, delay, show, hide, warm, updateLabel]);
  return <Context.Provider value={group}>{children}<TooltipLayer id={id} {...layer} travel={travel} onClose={hide} /></Context.Provider>;
}

function TooltipLayer({ id, entry, container, travel, onClose }: { id: string; entry: Entry | null; container: Element | null; travel: number; onClose: Group["hide"] }) {
  const reduce = useReducedMotion();
  const measurement = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<{ x: number; y: number; side: Side; arrow: number } | null>(null);
  const attachMeasurement = useCallback((element: HTMLSpanElement | null) => { measurement.current = element; if (!element) setBox(null); }, []);
  useLayoutEffect(() => {
    if (!entry || !measurement.current) return;
    const place = () => {
      if (!entry.anchor.isConnected || !measurement.current || hasVisibleLabel(entry.anchor, entry.visibleLabelSelector)) { onClose(entry.id, true); return; }
      const anchor = entry.anchor.getBoundingClientRect();
      const width = measurement.current.offsetWidth, height = measurement.current.offsetHeight;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth), bottom = top + (viewport?.height ?? innerHeight);
      const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));
      let side = entry.side;
      if (side === "top" && anchor.top - height - 9 < top + 8) side = "bottom";
      if (side === "bottom" && anchor.bottom + height + 9 > bottom - 8 && anchor.top > height + 16) side = "top";
      if (side === "left" && anchor.left - width - 9 < left + 8) side = "right";
      if (side === "right" && anchor.right + width + 9 > right - 8) side = "left";
      const horizontal = side === "top" || side === "bottom";
      const x = clamp(horizontal ? anchor.left + anchor.width / 2 - width / 2 : side === "left" ? anchor.left - width - 9 : anchor.right + 9, left + 8, right - width - 8);
      const y = clamp(horizontal ? side === "top" ? anchor.top - height - 9 : anchor.bottom + 9 : anchor.top + anchor.height / 2 - height / 2, top + 8, bottom - height - 8);
      const position = floatingPanelCoordinates(measurement.current, x, y);
      setBox({ x: position.left, y: position.top, side, arrow: horizontal ? clamp(anchor.left + anchor.width / 2 - x, 10, width - 10) : clamp(anchor.top + anchor.height / 2 - y, 10, height - 10) });
    };
    place();
    const stopSurface = afterSurfaceMotion(measurement.current, place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(measurement.current);
    observer?.observe(entry.anchor);
    const dismiss = () => onClose(entry.id, true);
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Node) || !entry.anchor.contains(event.target)) dismiss(); };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      dismiss();
      // Dialogs and controls with an explicit Escape handler dismiss in the same keystroke.
      const escapeOwner = entry.anchor.closest('dialog[open],[role="dialog"][aria-modal="true"],[data-tooltip-escape-owner]');
      if (!escapeOwner && !event.defaultPrevented && (entry.anchor.contains(document.activeElement) || document.activeElement === document.body)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const hidden = () => { if (document.hidden) dismiss(); };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("visibilitychange", hidden);
    return () => { stopSurface(); observer?.disconnect(); window.removeEventListener("scroll", dismiss, true); window.removeEventListener("resize", place); window.visualViewport?.removeEventListener("resize", place); document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key, true); document.removeEventListener("visibilitychange", hidden); };
  }, [container, entry, onClose]);
  if (!container) return null;
  const instant = Boolean(reduce || entry?.instant);
  const content = entry ? <>{entry.content}{entry.shortcut ? <kbd>{entry.shortcut}</kbd> : null}</> : null;
  return createPortal(<>
    {entry ? <span ref={attachMeasurement} className={`${styles.label} ${styles.measure}`} aria-hidden="true">{content}</span> : null}
    <AnimatePresence initial={false}>{entry && box ? <motion.span key="shared-label" id={id} role="tooltip" className={styles.floating} data-side={box.side}
      initial={{ opacity: 0, transform: `translate(${box.x}px, ${box.y}px)` }} animate={{ opacity: 1, transform: `translate(${box.x}px, ${box.y}px)` }} exit={{ opacity: 0 }}
      transition={{ duration: instant ? 0 : travel / 1000, ease: EASE }}>
      <motion.span className={styles.label} initial={instant ? false : { transform: "translateY(2px) scale(0.96)" }} animate={{ transform: "translateY(0px) scale(1)" }} transition={{ duration: instant ? 0 : .16, ease: EASE }}>
        {content}<i className={styles.arrow} data-side={box.side} style={box.side === "top" || box.side === "bottom" ? { left: box.arrow } : { top: box.arrow }} aria-hidden="true" />
      </motion.span>
    </motion.span> : null}</AnimatePresence>
  </>, container);
}

interface Props {
  children: ReactElement<HTMLAttributes<HTMLElement>>;
  content: ReactNode;
  shortcut?: ReactNode;
  side?: Side;
  delay?: number;
  longPress?: number;
  disabled?: boolean;
  className?: string;
  asChild?: boolean;
  visibleLabelSelector?: string | undefined;
}
export default function WarmTooltip(props: Props) {
  const context = useContext(Context);
  return context ? <Trigger {...props} group={context} /> : <WarmTooltipGroup><WarmTooltip {...props} /></WarmTooltipGroup>;
}

/** Names an icon button while keeping the native button as the layout and focus target. */
export function TooltipButton({ title, visibleLabelSelector, ...props }: ComponentProps<"button"> & { visibleLabelSelector?: string }) {
  const button = <button {...props} />;
  const label = title ?? props["aria-label"];
  return label ? <WarmTooltip asChild content={label} visibleLabelSelector={visibleLabelSelector}>{button}</WarmTooltip> : button;
}

function Trigger({ group, content, shortcut, children, side = "top", delay, longPress = 500, disabled = false, className = "", asChild = false, visibleLabelSelector }: Props & { group: Group }) {
  const id = useId();
  const { hide, updateLabel } = group;
  const label = useRef<Label>({ content, shortcut, side });
  const timers = useRef<{ open?: ReturnType<typeof setTimeout> | undefined; press?: ReturnType<typeof setTimeout> | undefined; point?: { x: number; y: number } | undefined; suppressClick: boolean; touch: boolean }>({ suppressClick: false, touch: false });
  const clear = () => { clearTimeout(timers.current.open); clearTimeout(timers.current.press); timers.current.point = undefined; };
  const canShow = (anchor: HTMLElement) => !disabled && !hasVisibleLabel(anchor, visibleLabelSelector);
  const show = (anchor: HTMLElement, instant = false) => {
    if (anchor.isConnected && canShow(anchor)) group.show({ id, anchor, ...label.current, instant, visibleLabelSelector });
  };
  useEffect(() => {
    const owned = timers.current;
    return () => { clearTimeout(owned.open); clearTimeout(owned.press); hide(id, true); };
  }, [hide, id]);
  useEffect(() => { if (disabled) { clearTimeout(timers.current.open); clearTimeout(timers.current.press); hide(id, true); } }, [disabled, hide, id]);
  useLayoutEffect(() => {
    label.current = { content, shortcut, side };
    updateLabel(id, label.current);
  }, [content, id, shortcut, side, updateLabel]);
  const described = group.activeId === id ? [children.props["aria-describedby"], group.id].filter(Boolean).join(" ") : children.props["aria-describedby"];
  const original: HTMLAttributes<HTMLElement> = asChild ? children.props : {};
  const trigger = {
    "data-warm-tooltip-trigger": "",
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      const anchor = event.currentTarget;
      if (event.pointerType !== "touch" && !event.buttons && canShow(anchor)) {
        clear();
        timers.current.touch = false;
        if (group.warm()) show(anchor);
        else timers.current.open = setTimeout(() => show(anchor), delay ?? group.delay);
      }
      original.onPointerEnter?.(event);
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
      clear();
      if (event.pointerType !== "touch") hide(id);
      original.onPointerLeave?.(event);
    },
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      clear();
      timers.current.suppressClick = false;
      timers.current.touch = event.pointerType === "touch";
      hide(id, true);
      const anchor = event.currentTarget;
      if (timers.current.touch && canShow(anchor)) {
        timers.current.point = { x: event.clientX, y: event.clientY };
        timers.current.press = setTimeout(() => { timers.current.point = undefined; timers.current.suppressClick = true; show(anchor); }, longPress);
      }
      original.onPointerDown?.(event);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      const point = timers.current.point;
      if (point && Math.hypot(point.x - event.clientX, point.y - event.clientY) > 10) clear();
      original.onPointerMove?.(event);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      clear();
      original.onPointerUp?.(event);
    },
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
      clear();
      hide(id, true);
      original.onPointerCancel?.(event);
    },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (timers.current.suppressClick) {
        timers.current.suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      hide(id, true);
      original.onClickCapture?.(event);
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (timers.current.point || timers.current.suppressClick) event.preventDefault();
      original.onContextMenu?.(event);
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.target) && !timers.current.touch && event.target.matches(":focus-visible")) {
        clear();
        show(event.currentTarget, true);
      }
      original.onFocus?.(event);
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      clear();
      hide(id, true);
      original.onBlur?.(event);
    },
  };
  if (asChild) {
    // Cloning forwards the event handlers, which read their refs when invoked.
    // eslint-disable-next-line react-hooks/refs
    return cloneElement(children, { ...trigger, "aria-describedby": described });
  }
  return <span {...trigger} className={`${styles.trigger} ${className}`}>
    {cloneElement(children, { "aria-describedby": described })}
  </span>;
}
