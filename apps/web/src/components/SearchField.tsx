"use client";

import { useEffect, useRef, useSyncExternalStore, type ComponentPropsWithRef } from "react";
import styles from "./ui.module.css";
import { TooltipButton } from "./WarmTooltip";

const subscribe = () => () => {};
const platformShortcut = () => /Mac/i.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";
const defaultShortcut = () => "Ctrl K";

function SearchShortcut() {
  const shortcut = useSyncExternalStore(subscribe, platformShortcut, defaultShortcut);
  return <kbd className={styles.searchShortcut} aria-hidden="true">{shortcut}</kbd>;
}

export function SearchField({
  className,
  libraryShortcut = false,
  onClear,
  clearLabel = "清空搜索",
  onKeyDown,
  ...input
}: Omit<ComponentPropsWithRef<"input">, "type"> & {
  readonly libraryShortcut?: boolean;
  readonly onClear?: () => void;
  readonly clearLabel?: string;
}) {
  const field = useRef<HTMLDivElement>(null);
  // Only the page-level library search opts in. Pickers and dialogs own their keys.
  useEffect(() => {
    if (!libraryShortcut) return;
    const focusSearch = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        event.key.toLowerCase() !== "k" || event.defaultPrevented ||
        event.isComposing || event.keyCode === 229
      ) return;

      const search = field.current?.querySelector("input");
      if (!search || search.disabled || search.readOnly ||
        search.closest("[inert], [hidden]") ||
        document.querySelector('dialog[open], [aria-modal="true"]:not(dialog), [data-popup-kind]') ||
        (event.target instanceof Element && event.target !== search &&
          event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'))
      ) return;

      event.preventDefault();
      search.focus();
      search.select();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [libraryShortcut]);

  return (
    <div ref={field} className={[styles.searchField, className].filter(Boolean).join(" ")}>
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m16 16 4 4" />
      </svg>
      <input
        {...input}
        type="search"
        aria-keyshortcuts={libraryShortcut ? "Control+K Meta+K" : input["aria-keyshortcuts"]}
        data-clear-control={Boolean(onClear) || undefined}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!libraryShortcut || event.key !== "Escape" || event.defaultPrevented ||
            event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.currentTarget.value && !onClear) return;
          event.preventDefault();
          if (event.currentTarget.value) onClear?.();
          else event.currentTarget.blur();
        }}
      />
      {libraryShortcut && !input.value && !input.disabled && !input.readOnly ? <SearchShortcut /> : null}
      {onClear && input.value ? (
        <TooltipButton type="button" aria-label={clearLabel} onClick={onClear}>
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="m4 4 8 8m0-8-8 8" />
          </svg>
        </TooltipButton>
      ) : null}
    </div>
  );
}
