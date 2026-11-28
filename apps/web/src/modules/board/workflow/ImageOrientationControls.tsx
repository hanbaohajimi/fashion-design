import {
  rotatedImageSize,
  imageTransformSchema,
  type ImageTransform,
} from "@fashion/shared";
import { useId, useState } from "react";
import type { ImageSize } from "./ImageViewer";
import { WorkspaceIcon } from "./WorkspaceIcon";
import {
  hasOrientationChange,
  originalOrientation,
  turnImage,
  type ImageOrientation,
} from "./image-orientation";
import styles from "./image-orientation.module.css";
import { ImageTransformActions } from "./ImageTransformActions";
import { TooltipButton } from "../../../components/WarmTooltip";

export function ImageOrientationControls({
  value,
  onChange,
  size,
  busy,
  pending,
  comparing,
  onCompare,
  onSave,
}: {
  value: ImageOrientation;
  onChange: (value: ImageOrientation) => void;
  size: ImageSize | null;
  busy: boolean;
  pending: boolean;
  comparing: boolean;
  onCompare: (value: boolean) => void;
  onSave: (params: ImageTransform) => void;
}) {
  const angleHintId = useId();
  const [angleDraft, setAngleDraft] = useState<string | null>(null);
  const angleInvalid =
    angleDraft !== null &&
    (!angleDraft.trim() ||
      !Number.isFinite(Number(angleDraft)) ||
      Number(angleDraft) < -180 ||
      Number(angleDraft) > 180);
  const changed = hasOrientationChange(value);
  const output = size
    ? rotatedImageSize(size.width, size.height, value.rotate)
    : null;
  const params = output
    ? imageTransformSchema.safeParse({
        ...value,
        ...output,
        prompt: "旋转与翻转图片",
      })
    : null;
  const invalid = params && !params.success;
  const update = (next: ImageOrientation) => {
    setAngleDraft(null);
    onCompare(false);
    onChange(next);
  };
  const locked = busy || pending || !size;
  return <>
    <fieldset className={styles.strip} aria-label="方向调整参数" disabled={locked}>
      <div className={styles.icons}>
        <TooltipButton type="button" aria-label="向左旋转 90 度" title="向左旋转 90°" onClick={() => update(turnImage(value, -90))}><WorkspaceIcon name="rotate_left" /></TooltipButton>
        <TooltipButton type="button" aria-label="向右旋转 90 度" title="向右旋转 90°" onClick={() => update(turnImage(value, 90))}><WorkspaceIcon name="orient" /></TooltipButton>
      </div>
      <div className={styles.parameter}>
        <label>旋转角度<input type="number" min={-180} max={180} step={0.1} value={angleDraft ?? value.rotate}
          aria-invalid={angleInvalid || undefined} aria-describedby={angleInvalid ? angleHintId : undefined}
          onChange={event => {
            const angle = event.currentTarget.valueAsNumber;
            if (Number.isFinite(angle) && Math.abs(angle) <= 180) update({ ...value, rotate: angle });
            setAngleDraft(event.currentTarget.value);
          }}
          onBlur={() => setAngleDraft(null)}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); setAngleDraft(null); }
          }} /></label>
        <input type="range" aria-label="拖动调整旋转角度" min={-180} max={180} step={1} value={value.rotate}
          onChange={event => update({ ...value, rotate: event.currentTarget.valueAsNumber })} />
      </div>
      <div className={styles.icons}>
        <TooltipButton type="button" aria-label="水平翻转" title="水平翻转" aria-pressed={value.flipHorizontal} onClick={() => update({ ...value, flipHorizontal: !value.flipHorizontal })}><WorkspaceIcon name="flip_horizontal" /></TooltipButton>
        <TooltipButton type="button" aria-label="垂直翻转" title="垂直翻转" aria-pressed={value.flipVertical} onClick={() => update({ ...value, flipVertical: !value.flipVertical })}><WorkspaceIcon name="flip_vertical" /></TooltipButton>
      </div>
      {output ? <output className={styles.dimensions} aria-label="输出尺寸">{output.width} × {output.height} px</output> : null}
    </fieldset>
    <ImageTransformActions changed={changed} locked={locked} valid={Boolean(params?.success) && !angleInvalid} comparing={comparing}
      onCompare={onCompare} onReset={() => update(originalOrientation)} onSave={() => { if (params?.success) onSave(params.data); }} />
    {angleInvalid ? <span className={styles.issue} id={angleHintId} role="alert">请输入 −180° 至 180° 的角度。</span> : null}
    {invalid ? <span className={styles.issue} role="alert">输出尺寸超出保存范围。每边需为 16–8192 px，总计最多 3200 万像素。</span> : null}
  </>;
}
