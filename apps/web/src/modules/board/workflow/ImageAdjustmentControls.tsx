import { useId, useState, type CSSProperties } from "react";
import { hasImageAdjustments, imageTransformSchema, originalImageAdjustments, type ImageAdjustments, type ImageTransform } from "@fashion/shared";
import type { ImageSize } from "./ImageViewer";
import { ImageTransformActions } from "./ImageTransformActions";
import styles from "./image-adjustment.module.css";

const controls = [
  { key: "brightness", label: "亮度" },
  { key: "contrast", label: "对比度" },
  { key: "saturation", label: "饱和度" },
  { key: "warmth", label: "冷暖" },
] as const;

export function ImageAdjustmentControls({ value, onChange, size, locked, comparing, onCompare, onSave }: {
  value: ImageAdjustments;
  onChange: (value: ImageAdjustments) => void;
  size: ImageSize | null;
  locked: boolean;
  comparing: boolean;
  onCompare: (value: boolean) => void;
  onSave: (params: ImageTransform) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<{ key: keyof ImageAdjustments; text: string } | null>(null);
  const invalid = draft !== null && (!draft.text.trim() || !Number.isFinite(Number(draft.text)) || Math.abs(Number(draft.text)) > 100);
  const changed = hasImageAdjustments(value);
  const parsed = size ? imageTransformSchema.safeParse({ ...size, adjustments: value, prompt: "调整图片色彩与明暗" }) : null;
  const update = (next: ImageAdjustments) => { onCompare(false); onChange(next); };
  return <>
    <fieldset className={styles.controls} aria-label="色彩调整参数" disabled={locked || !size}>
      {controls.map(({ key, label }) => {
        const position = 50 + value[key] / 2;
        const track = {
          "--adjust-start": `${Math.min(50, position)}%`,
          "--adjust-end": `${Math.max(50, position)}%`,
        } as CSSProperties;
        return <div className={styles.parameter} data-changed={value[key] !== 0} key={key}>
          <label htmlFor={`${id}-${key}`}>{label}<input id={`${id}-${key}`} type="number" min={-100} max={100} step={1}
            value={draft?.key === key ? draft.text : value[key]}
            aria-invalid={draft?.key === key && invalid || undefined} aria-describedby={draft?.key === key && invalid ? `${id}-error` : undefined}
            onChange={event => {
              const amount = event.currentTarget.valueAsNumber;
              if (Number.isFinite(amount) && Math.abs(amount) <= 100) update({ ...value, [key]: amount });
              setDraft({ key, text: event.currentTarget.value });
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); setDraft(null); }
            }} /></label>
          <input className={styles.slider} style={track} type="range" aria-label={`拖动调整${label}`} min={-100} max={100} step={1} value={value[key]}
            onChange={event => { setDraft(null); update({ ...value, [key]: event.currentTarget.valueAsNumber }); }} />
        </div>;
      })}
    </fieldset>
    <ImageTransformActions changed={changed} locked={locked || !size} valid={Boolean(parsed?.success) && !invalid} comparing={comparing}
      onCompare={onCompare} onReset={() => { setDraft(null); update({ ...originalImageAdjustments }); }}
      onSave={() => { if (parsed?.success) onSave(parsed.data); }} />
    {invalid ? <span id={`${id}-error`} className={styles.issue} role="alert">请输入 −100 至 100 的数值。</span> : null}
    {parsed && !parsed.success ? <span className={styles.issue} role="alert">图片尺寸超出保存范围，请先调整像素尺寸。</span> : null}
  </>;
}
