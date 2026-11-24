import type { ReactNode } from "react";
import { Button, IconButton } from "../../../components/ui";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./canvas-panel.module.css";

export function CanvasPanelHeader({
  title,
  context,
  children,
  onClose,
  closeLabel,
  closing = false,
  className,
}: {
  readonly title: string;
  readonly context?: string;
  readonly children?: ReactNode;
  readonly onClose: () => void;
  readonly closeLabel?: string;
  readonly closing?: boolean;
  readonly className?: string | undefined;
}) {
  return (
    <header
      className={[styles.header, className].filter(Boolean).join(" ")}
      data-canvas-panel-header
    >
      <div className={styles.identity}>
        <h2>{title}</h2>
        {context ? <span title={context}>{context}</span> : null}
      </div>
      {children}
      {closeLabel ? (
        <IconButton label={closeLabel} variant="ghost" onClick={onClose}>
          <WorkspaceIcon name="close" />
        </IconButton>
      ) : (
        <Button loading={closing} onClick={onClose}>
          <WorkspaceIcon name="back" />
          返回画布
        </Button>
      )}
    </header>
  );
}
