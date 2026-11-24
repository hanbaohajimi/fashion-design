import Link from "next/link";
import type { ReactNode } from "react";
import { BrandLockup } from "./BrandLockup";
import styles from "./feedback.module.css";

export function PageStatus({
  title,
  description,
  role,
  details,
  action,
  returnLink,
}: {
  readonly title: string;
  readonly description?: string;
  readonly role?: "status" | "alert";
  readonly details?: ReactNode;
  readonly action?: ReactNode;
  readonly returnLink?: { readonly href: string; readonly label: string };
}) {
  return (
    <main className={styles.page}>
      <div className={`${styles.card} ${styles.statusCard}`}>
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
                {returnLink.label}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
