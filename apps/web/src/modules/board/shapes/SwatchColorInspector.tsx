"use client";

import { useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import chroma from "chroma-js";
import { Button, Dialog, DialogBody, DialogFooter, DialogHeading, Field, Input, Notice } from "../../../components/ui";
import { SwatchColorPicker, type PickerColor } from "./SwatchColorPicker";
import { normalizeSwatchHex } from "./swatch-colors";
import styles from "./swatch-inspector.module.css";

function pickerColor(hex: string, fallbackHue = 0): PickerColor {
  const [hue, saturation, brightness] = chroma(hex).hsv();
  return { hue: Number.isFinite(hue) ? hue : fallbackHue, saturation, brightness };
}

export function SwatchColorInspector({ initialColor, initialLabel, readOnly, stale, onApply, onRemove, onClose }: {
  initialColor?: string | undefined; initialLabel: string; readOnly: boolean; stale: boolean;
  onApply: (color: string, label: string) => boolean; onRemove?: (() => boolean) | undefined; onClose: () => void;
}) {
  const [hex, setHex] = useState(initialColor?.toUpperCase() ?? "");
  const [picker, setPicker] = useState(() => {
    const color = normalizeSwatchHex(initialColor ?? "");
    return color ? pickerColor(color) : { hue: 0, saturation: 0, brightness: 1 };
  });
  const [label, setLabel] = useState(initialLabel);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const normalized = normalizeSwatchHex(hex);
  const adding = initialColor === undefined;
  const invalid = normalized === null && (!adding || hex.length > 0);
  const disabled = readOnly || stale;
  const name = label.trim();
  const canApply = !disabled && normalized !== null && name.length > 0 &&
    (adding || normalized !== initialColor || name !== initialLabel);
  const updateHex = (value: string) => {
    setHex(value);
    setMessage("");
    const color = normalizeSwatchHex(value);
    if (color) setPicker(previous => pickerColor(color, previous.hue));
  };
  const pickColor = (color: PickerColor) => {
    setPicker(color);
    setHex(chroma.hsv(color.hue, color.saturation, color.brightness).hex().toUpperCase());
    setMessage("");
  };
  const changeBrightness = (brightness: number) => {
    const color = { ...picker, brightness };
    if (normalized) pickColor(color);
    else setPicker(color);
  };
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
    if (!canApply || !normalized) return;
    if (onApply(normalized, name)) onClose();
    else setMessage("颜色或编辑权限已变化，请重新打开核对。");
  };
  // Portals leave the canvas DOM, but pointer/key events still bubble through
  // the React shape tree. Keep modal controls independent of tldraw gestures.
  const shield = (event: SyntheticEvent) => event.stopPropagation();
  return createPortal(<div onPointerDown={shield} onPointerUp={shield} onClick={shield} onDoubleClick={shield} onKeyDown={shield} onKeyUp={shield}>
    <Dialog label="色卡颜色" onClose={onClose} className={styles.dialog}>
      <DialogHeading title={adding ? "添加颜色" : readOnly ? "查看颜色" : "编辑颜色"} onClose={onClose} />
      <div onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 &&
          event.target instanceof HTMLInputElement && event.target.type === "text") {
          event.preventDefault(); apply();
        }
      }}>
      <DialogBody>
        {!disabled && <SwatchColorPicker color={picker} showSelection={normalized !== null}
          onPick={pickColor} onBrightnessChange={changeBrightness} />}
        <div className={styles.fields}>
          <span className={styles.sample} style={{ backgroundColor: normalized ?? initialColor }} aria-hidden="true" />
          <Field label="HEX 色号" {...(invalid ? { error: "请输入三位或六位十六进制色号。" } : {})}>
            <Input ref={field} className={styles.hex} readOnly={disabled} value={hex} autoComplete="off" spellCheck={false}
              onChange={event => updateHex(event.target.value)} />
          </Field>
          <Field label="颜色名称"><Input readOnly={disabled} value={label} maxLength={48} onChange={event => setLabel(event.target.value)} /></Field>
        </div>
        <div className={styles.utilities}>
          <Button size="small" type="button" disabled={!normalized} onClick={() => void copyHex()}>复制色号</Button>
          {onRemove && !disabled && <Button variant="ghost" size="small" type="button" onClick={() => {
            if (onRemove()) onClose();
            else setMessage("颜色已更新，请重新打开核对。");
          }}>删除此颜色</Button>}
        </div>
        {stale && <Notice tone="warning">{adding ? "色卡已达到颜色数量上限。" : "该颜色已更新或移除，请关闭后查看最新色卡。"}</Notice>}
        {message && <p role="status">{message}</p>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={onClose}>{disabled ? "关闭" : "取消"}</Button>
        {!disabled && <Button variant="primary" type="button" onClick={apply} disabled={!canApply}>{adding ? "添加到色卡" : "应用颜色"}</Button>}
      </DialogFooter>
      </div>
    </Dialog>
  </div>, document.body);
}
