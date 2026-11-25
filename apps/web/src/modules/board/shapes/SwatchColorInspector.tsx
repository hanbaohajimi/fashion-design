"use client";

import { useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Button, Dialog, DialogBody, DialogFooter, DialogHeading, Field, Input, Notice } from "../../../components/ui";
import { normalizeSwatchHex, type SwatchColor } from "./swatch-colors";
import styles from "./swatch-inspector.module.css";

export function SwatchColorInspector({ entry, readOnly, stale, removable, onApply, onRemove, onClose }: {
  entry: SwatchColor; readOnly: boolean; stale: boolean; removable: boolean;
  onApply: (color: string, label: string) => boolean; onRemove: () => boolean; onClose: () => void;
}) {
  const [hex, setHex] = useState(entry.color.toUpperCase());
  const [label, setLabel] = useState(entry.label);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const normalized = normalizeSwatchHex(hex);
  const disabled = readOnly || stale;
  const dirty = normalized !== entry.color || label.trim() !== entry.label;
  const copyHex = async () => {
    if (!normalized) return;
    try {
      await navigator.clipboard.writeText(normalized.toUpperCase());
      setMessage("已复制色号");
    } catch {
      field.current?.focus();
      field.current?.select();
      setMessage("已选中色号，可使用复制快捷键。");
    }
  };
  const apply = () => {
    if (disabled || !dirty || !normalized || !label.trim()) return;
    if (onApply(normalized, label.trim())) onClose();
    else setMessage("颜色或编辑权限已变化，请重新打开核对。");
  };
  // Portals leave the canvas DOM, but pointer/key events still bubble through
  // the React shape tree. Keep modal controls independent of tldraw gestures.
  const shield = (event: SyntheticEvent) => event.stopPropagation();
  return createPortal(<div onPointerDown={shield} onPointerUp={shield} onClick={shield} onDoubleClick={shield} onKeyDown={shield} onKeyUp={shield}>
    <Dialog label="色卡颜色" onClose={onClose} className={styles.dialog}>
      <DialogHeading title={readOnly ? "查看颜色" : "编辑颜色"} onClose={onClose} />
      <div onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 &&
          event.target instanceof HTMLInputElement && event.target.type === "text") {
          event.preventDefault(); apply();
        }
      }}>
      <DialogBody>
        <div className={styles.fields}>
          <label className={styles.sample} style={{ backgroundColor: normalized ?? entry.color }}>
            <input type="color" aria-label="选择颜色" disabled={disabled}
              value={normalized ?? entry.color} onChange={event => { setHex(event.target.value.toUpperCase()); setMessage(""); }} />
          </label>
          <div className={styles.inputs}>
            <Field label="HEX 色号"><Input ref={field} readOnly={disabled} value={hex} autoComplete="off" spellCheck={false}
              aria-invalid={!normalized || undefined} onChange={event => { setHex(event.target.value); setMessage(""); }} /></Field>
            {!normalized && <span role="status" className={styles.invalid}>请输入三位或六位十六进制色号。</span>}
            <Field label="颜色名称"><Input readOnly={disabled} value={label} maxLength={48} onChange={event => setLabel(event.target.value)} /></Field>
          </div>
        </div>
        <div className={styles.utilities}>
          <Button size="small" type="button" disabled={!normalized} onClick={() => void copyHex()}>复制色号</Button>
          {removable && !disabled && <Button variant="ghost" size="small" type="button" onClick={() => {
            if (onRemove()) onClose();
            else setMessage("颜色已更新，请重新打开核对。");
          }}>删除此颜色</Button>}
        </div>
        {stale && <Notice tone="warning">该颜色已更新或移除，请关闭后查看最新色卡。</Notice>}
        {message && <p role="status">{message}</p>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={onClose}>{disabled ? "关闭" : "取消"}</Button>
        {!disabled && <Button variant="primary" type="button" onClick={apply} disabled={!dirty || !normalized || !label.trim()}>应用颜色</Button>}
      </DialogFooter>
      </div>
    </Dialog>
  </div>, document.body);
}
