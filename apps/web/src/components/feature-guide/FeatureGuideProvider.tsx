"use client";

import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "../../modules/auth/AuthProvider";
import { FeatureGuideOverlay } from "./FeatureGuideOverlay";
import { guidePageRoot, hasGuideBlocker, resolveGuideSteps } from "./guide-dom";
import { guideSurfaceForPath, type ResolvedGuideStep } from "./guide-model";
import { clearLoginGuide, hasLoginGuide } from "./login-guide";

interface GuideRun {
  readonly id: number;
  readonly accountId: string;
  readonly routeKey: string;
  readonly steps: readonly ResolvedGuideStep[];
  readonly index: number;
  readonly paused: boolean;
  readonly closing: boolean;
}

interface GuideContextValue {
  readonly available: boolean;
  readonly startGuide: () => void;
}

const GuideContext = createContext<GuideContextValue>({ available: false, startGuide: () => {} });
export const useFeatureGuide = () => useContext(GuideContext);

interface GuideActions {
  readonly start: () => void;
  readonly move: (direction: number) => void;
  readonly finish: () => void;
  readonly afterClose: (id: number) => void;
}

/** Route-dependent guide hydration never suspends the page it introduces. */
export function FeatureGuideProvider({ children }: { readonly children: ReactNode }) {
  const controllerRef = useRef<GuideActions | null>(null);
  const [available, setAvailable] = useState(false);
  const startGuide = useCallback(() => controllerRef.current?.start(), []);
  const value = useMemo(() => ({ available, startGuide }), [available, startGuide]);
  return <GuideContext value={value}>
    {children}
    <Suspense fallback={null}><FeatureGuideController controllerRef={controllerRef} onAvailable={setAvailable} /></Suspense>
  </GuideContext>;
}

/** Observe page targets only while a guide has been requested. */
function FeatureGuideController({ controllerRef, onAvailable }: {
  readonly controllerRef: { current: GuideActions | null };
  readonly onAvailable: (available: boolean) => void;
}) {
  const { session, loading } = useAuth();
  const pathname = usePathname();
  const search = useSearchParams();
  const routeKey = `${pathname}?${search.toString()}`;
  const surface = guideSurfaceForPath(pathname);
  const accountId = session?.user.id ?? null;
  const runSequence = useRef(0);
  const [run, setRun] = useState<GuideRun | null>(null);

  useEffect(() => { onAvailable(Boolean(accountId && surface && !loading)); }, [accountId, surface, loading, onAvailable]);

  useEffect(() => {
    if (loading || !accountId || !surface) return;
    let alive = true;
    let active: GuideRun | null = null;
    let frame = 0;
    let observer: MutationObserver | null = null;
    const publish = (next: GuideRun | null) => {
      active = next;
      if (alive) setRun(next);
    };
    const inspect = () => {
      frame = 0;
      if (!alive || !observer) return;
      const ready = Boolean(guidePageRoot(surface));
      const blocked = document.hidden || hasGuideBlocker();
      if (active?.closing) return;
      if (!ready || blocked) {
        if (active && !active.paused) publish({ ...active, paused: true });
        return;
      }
      const steps = resolveGuideSteps(surface);
      if (!steps.length) {
        if (hasLoginGuide(accountId)) return;
        stopWatching();
        publish(null);
        return;
      }
      if (active) {
        const previousId = active.steps[active.index]?.id;
        const sameStep = steps.findIndex(step => step.id === previousId);
        const index = sameStep >= 0 ? sameStep : Math.min(active.index, steps.length - 1);
        const changed = active.paused || index !== active.index || steps.length !== active.steps.length || steps.some((step, i) => step.target !== active?.steps[i]?.target || step.title !== active.steps[i]?.title || step.description !== active.steps[i]?.description);
        if (changed) publish({ ...active, steps, index, paused: false });
        return;
      }
      if (hasLoginGuide(accountId)) clearLoginGuide();
      publish({ id: ++runSequence.current, accountId, routeKey, steps, index: 0, paused: false, closing: false });
    };
    const schedule = () => { if (alive && !frame) frame = requestAnimationFrame(inspect); };
    const stopWatching = () => {
      observer?.disconnect();
      observer = null;
      cancelAnimationFrame(frame);
      frame = 0;
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("resize", schedule);
    };
    const start = () => {
      if (observer) return;
      observer = new MutationObserver(records => {
        if (records.some(record => !(record.target instanceof Element && record.target.closest("[data-feature-guide]")))) schedule();
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "inert", "hidden", "aria-hidden", "aria-modal", "aria-disabled", "disabled", "data-guide", "data-guide-page", "data-guide-ready", "data-guide-title", "data-guide-variant", "data-guide-switcher", "data-guide-revision", "class", "style"] });
      document.addEventListener("visibilitychange", schedule);
      window.addEventListener("resize", schedule);
      schedule();
    };
    const finish = () => {
      if (active && !active.paused && !active.closing) publish({ ...active, closing: true });
    };
    controllerRef.current = {
      start,
      move: direction => {
        if (!active || active.paused || active.closing) return;
        const index = active.index + direction;
        if (index >= active.steps.length) finish();
        else if (index >= 0) publish({ ...active, index });
      },
      finish,
      afterClose: id => {
        if (!active?.closing || active.id !== id) return;
        stopWatching();
        publish(null);
      },
    };
    if (hasLoginGuide(accountId)) start();
    return () => {
      alive = false;
      stopWatching();
      controllerRef.current = null;
      setRun(null);
    };
  }, [accountId, loading, routeKey, surface, controllerRef]);

  const move = useCallback((direction: number) => controllerRef.current?.move(direction), [controllerRef]);
  const dismiss = useCallback(() => controllerRef.current?.finish(), [controllerRef]);
  const current = run?.accountId === accountId && run.routeKey === routeKey && !loading ? run : null;
  return current ? <FeatureGuideOverlay key={current.id} step={current.steps[current.index]} index={current.index} total={current.steps.length} paused={current.paused} closing={current.closing} onMove={move} onDismiss={dismiss} onAfterClose={() => controllerRef.current?.afterClose(current.id)} /> : null;
}
