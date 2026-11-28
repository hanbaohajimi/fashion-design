"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { HISTORY_POSITION, navigationPosition, registerNavigationGuard, registerTraversalGuard } from "../../navigation";

export function useCanvasNavigationGuard(beforeLeave: () => Promise<void>, hasUnsavedChanges: () => boolean, hasUnprotectedChanges = hasUnsavedChanges) {
  const router = useRouter();
  useEffect(() => {
    let leaving = false;
    let restoring = false;
    let permitted = false;
    let traversal = 0;
    const unregister = registerNavigationGuard(beforeLeave);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnprotectedChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      if (!hasUnsavedChanges() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin !== location.origin || url.pathname === location.pathname && url.search === location.search) return;
      event.preventDefault();
      event.stopPropagation();
      if (leaving) return;
      leaving = true;
      void beforeLeave().then(() => router.push(url.pathname + url.search + url.hash)).catch(() => undefined).finally(() => { leaving = false; });
    };
    const popstate = (event: PopStateEvent) => {
      if (permitted) {
        permitted = false;
        leaving = false;
        return;
      }
      if (restoring) {
        event.stopImmediatePropagation();
        restoring = false;
        void beforeLeave().then(() => {
          permitted = true;
          history.go(-traversal);
        }).catch(() => { permitted = false; leaving = false; });
        return;
      }
      if (!hasUnsavedChanges()) return;
      const distance = navigationPosition() - Number(event.state?.[HISTORY_POSITION] ?? 0);
      if (!distance) return;
      event.stopImmediatePropagation();
      if (leaving) return;
      traversal = distance;
      leaving = true;
      restoring = true;
      history.go(traversal);
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    const unregisterTraversal = registerTraversalGuard(popstate);
    return () => {
      unregister();
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
      unregisterTraversal();
    };
  }, [beforeLeave, hasUnsavedChanges, hasUnprotectedChanges, router]);
}
