import type { ReactNode } from "react";

interface Props {
  label: string | null;
  actionable?: boolean;
  className?: string | undefined;
  children?: ReactNode;
}
export function CanvasSaveStatus({ label, actionable = false, className, children }: Props) {
  if (!label) return null;
  return <div className={className} data-actionable={actionable} role="status" aria-label="画布保存状态">{label}{children}</div>;
}
