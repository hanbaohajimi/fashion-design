import type { ReactNode } from "react";
import { WorkspaceDirectoryToggle } from "./WorkspaceDirectory";
import styles from "./workspace-page.module.css";

export function WorkspacePageHeader({
  title,
  showDirectoryToggle = false,
  context,
  actions,
  className,
}: {
  readonly title: string;
  readonly showDirectoryToggle?: boolean;
  readonly context?: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  return (
    <header className={[styles.header, className].filter(Boolean).join(" ")}>
      <div className={styles.identity} data-workspace-heading>
        <div className={styles.title}>
          {showDirectoryToggle && <WorkspaceDirectoryToggle />}
          <h1>{title}</h1>
        </div>
        {context}
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}
