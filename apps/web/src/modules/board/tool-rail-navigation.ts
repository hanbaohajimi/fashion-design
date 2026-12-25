import type { KeyboardEvent } from "react";

/** Keep normal Tab stops and let the browser scroll a focused tool into view. */
export function navigateToolRail(event: KeyboardEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
  ) return;

  const { currentTarget, target } = event;
  // Commands in the add-node popup bubble through React's portal ancestry.
  if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
  const tools = Array.from(currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled, [aria-disabled="true"]), summary:not([aria-disabled="true"])',
  ));
  const current = tools.indexOf(target);
  if (current < 0) return;
  const step = event.key === "ArrowRight" ? 1 : -1;
  const next = event.key === "Home" ? 0
    : event.key === "End" ? tools.length - 1
    : (current + step + tools.length) % tools.length;
  event.preventDefault();
  event.stopPropagation();
  tools[next]?.focus();
}
