"use client";

import type { ButtonHTMLAttributes } from "react";
import { TooltipButton } from "../../../components/WarmTooltip";
import { WorkspaceIcon, type AssistantIconName } from "./WorkspaceIcon";
import styles from "./assistant-redesign.module.css";

export function AssistantIconButton({
  label,
  icon,
  primary = false,
  busy = false,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  icon: AssistantIconName;
  primary?: boolean;
  busy?: boolean;
}) {
  return (
    <TooltipButton
      {...props}
      type="button"
      aria-label={label}
      aria-busy={busy || undefined}
      className={`${styles.iconButton} ${primary ? styles.sendButton : ""} ${className}`}
    >
      <WorkspaceIcon name={icon} />
    </TooltipButton>
  );
}
