import { useId, useRef, type CSSProperties, type PointerEvent } from "react";
import styles from "./swatch-inspector.module.css";

export interface PickerColor {
  readonly hue: number;
  readonly saturation: number;
  readonly brightness: number;
}

export function SwatchColorPicker({ color, showSelection, onPick, onBrightnessChange }: {
  readonly color: PickerColor;
  readonly showSelection: boolean;
  readonly onPick: (color: PickerColor) => void;
  readonly onBrightnessChange: (brightness: number) => void;
}) {
  const keyboardHint = useId();
  const pointer = useRef<number | null>(null);
  const angle = color.hue * Math.PI / 180;
  const markerX = Math.sin(angle) * color.saturation;
  const markerY = -Math.cos(angle) * color.saturation;
  const brightness = Math.round(color.brightness * 100);
  const pick = (x: number, y: number) => {
    const saturation = Math.min(1, Math.hypot(x, y));
    // Match the conic gradient, with red at the top and hues increasing clockwise.
    const hue = saturation === 0 ? color.hue : (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    onPick({ ...color, hue, saturation });
  };
  const pickAtPointer = (event: PointerEvent<HTMLDivElement>) => {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    if (width === 0 || height === 0) return;
    pick(2 * (event.clientX - left) / width - 1, 2 * (event.clientY - top) / height - 1);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (pointer.current === event.pointerId) pointer.current = null;
  };

  return <div className={styles.picker}>
    <span id={keyboardHint} hidden>用方向键移动选色点，按住 Shift 可加大步长。靠近中心会降低饱和度。</span>
    <div
      role="group"
      aria-label="圆形色盘"
      aria-describedby={keyboardHint}
      className={styles.colorWheel}
      data-autofocus
      tabIndex={0}
      style={{
        // HSV 明度将色盘的每个 RGB 通道等比例缩放，不能混入界面主题的色相。
        "--picker-shade": `rgb(0 0 0 / ${1 - color.brightness})`,
        "--picker-x": `${(1 + markerX) * 50}%`,
        "--picker-y": `${(1 + markerY) * 50}%`,
      } as CSSProperties}
      onPointerDown={event => {
        if (event.button !== 0 || pointer.current !== null) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = event.pointerId;
        pickAtPointer(event);
      }}
      onPointerMove={event => { if (pointer.current === event.pointerId) pickAtPointer(event); }}
      onPointerUp={event => {
        if (pointer.current === event.pointerId) pickAtPointer(event);
        end(event);
      }}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={event => {
        const step = event.shiftKey ? 0.1 : 0.01;
        const x = showSelection ? markerX : 0;
        const y = showSelection ? markerY : 0;
        switch (event.key) {
          case "ArrowLeft": pick(x - step, y); break;
          case "ArrowRight": pick(x + step, y); break;
          case "ArrowDown": pick(x, y + step); break;
          case "ArrowUp": pick(x, y - step); break;
          default: return;
        }
        event.preventDefault();
      }}
    >
      {showSelection && <span className={styles.colorMarker} aria-hidden="true" />}
    </div>
    <label className={styles.brightness}>
      <span>明度</span>
      <span className={styles.brightnessValue} aria-hidden="true">{brightness}%</span>
      <input
        type="range"
        min={0}
        max={100}
        value={brightness}
        aria-valuetext={`${brightness}%`}
        onChange={event => onBrightnessChange(event.currentTarget.valueAsNumber / 100)}
      />
    </label>
  </div>;
}
