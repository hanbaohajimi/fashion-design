import type { ReactNode } from "react";
import { TooltipButton } from "./WarmTooltip";
import styles from "./dialog-parts.module.css";

export function DialogHeading({
  title,
  description,
  descriptionId,
  icon,
  onClose,
  busy,
}: {
  title: string;
  description?: ReactNode;
  descriptionId?: string;
  icon?: ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  return (
    <header className={styles.heading}>
      {icon && (
        <span className={styles.symbol} aria-hidden="true">
          {icon}
        </span>
      )}
      <div className={styles.copy}>
        <h2>{title}</h2>
        {description && <p id={descriptionId}>{description}</p>}
      </div>
      <TooltipButton
        className={styles.close}
        type="button"
        aria-label="关闭"
        title="关闭"
        onClick={onClose}
        disabled={busy}
      >
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </TooltipButton>
    </header>
  );
}

export function DialogBody({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>;
}

export function DialogFooter({ children }: { children: ReactNode }) {
  return <footer className={styles.footer}>{children}</footer>;
}
