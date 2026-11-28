import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./image-orientation.module.css";
import markupStyles from "./image-markup.module.css";
import { TooltipButton } from "../../../components/WarmTooltip";

export function ImageTransformActions({ changed, locked, valid, comparing, onCompare, onReset, onSave }: {
  changed: boolean; locked: boolean; valid: boolean; comparing: boolean;
  onCompare: (value: boolean) => void; onReset: () => void; onSave: () => void;
}) {
  const compareLabel = comparing ? "返回预览" : "查看原图";
  return <div className={styles.actions}>
    <TooltipButton type="button" aria-label={compareLabel} title={compareLabel} aria-pressed={comparing}
      disabled={locked || !changed} onClick={() => onCompare(!comparing)}><WorkspaceIcon name="compare" /></TooltipButton>
    <TooltipButton type="button" aria-label="复位" title="复位" disabled={locked || !changed}
      onClick={onReset}><WorkspaceIcon name="reset" /></TooltipButton>
    <button type="button" className={markupStyles.apply} aria-label="保存为新版本" disabled={locked || !valid || !changed}
      onClick={onSave}>应用</button>
  </div>;
}
