import Link from "next/link";
import type { ReactNode } from "react";
import { BrandLockup } from "./BrandLockup";
import styles from "./feedback.module.css";

export function PageStatus({
  title,
  statusCode,
  description,
  role,
  details,
  action,
  returnLink,
}: {
  readonly title: string;
  readonly statusCode?: number;
  readonly description?: string;
  readonly role?: "status" | "alert";
  readonly details?: ReactNode;
  readonly action?: ReactNode;
  readonly returnLink?: { readonly href: string; readonly label: string };
}) {
  return (
    <main className={styles.page}>
      <div className={`${styles.card} ${styles.statusCard}`}>
        {statusCode !== undefined && (
          <div className={styles.statusCode}>{statusCode}</div>
        )}
        <BrandLockup size={44} />
        <div className={styles.statusCopy} role={role}>
          <h1>{title}</h1>
          {description ? <p>{description}</p> : null}
          {details}
        </div>
        {action || returnLink ? (
          <div className={styles.statusActions}>
            {action}
            {returnLink ? (
              <Link
                className={action ? undefined : styles.recoveryLink}
                href={returnLink.href}
              >
                {returnLink.href === "/" && (
                  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 12H4m7-7-7 7 7 7" />
                  </svg>
                )}
                {returnLink.label}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
