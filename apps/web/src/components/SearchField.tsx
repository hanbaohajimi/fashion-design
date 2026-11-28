import type { ComponentPropsWithRef } from "react";
import styles from "./ui.module.css";
import { TooltipButton } from "./WarmTooltip";

export function SearchField({
  className,
  onClear,
  clearLabel = "清空搜索",
  ...input
}: Omit<ComponentPropsWithRef<"input">, "type"> & {
  readonly onClear?: () => void;
  readonly clearLabel?: string;
}) {
  return (
    <div className={[styles.searchField, className].filter(Boolean).join(" ")}>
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
        data-clear-control={Boolean(onClear) || undefined}
      />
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
