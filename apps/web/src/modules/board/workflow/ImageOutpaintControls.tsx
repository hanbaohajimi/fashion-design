import { useId, useState, type ReactNode } from "react";
import type { ImageRect, ImageSize } from "./ImageViewer";
import {
  initialOutpaintFrame,
  moveOutpaintFrame,
  outpaintProblem,
  resizeOutpaintFrame,
} from "./image-outpaint";
import styles from "./image-outpaint.module.css";
import markupStyles from "./image-markup.module.css";

export function ImageOutpaintControls({
  frame,
  size,
  prompt,
  locked,
  busy,
  methodControl,
  onFrame,
  onPrompt,
  onSubmit,
}: {
  frame: ImageRect;
  size: ImageSize | null;
  prompt: string;
  locked: boolean;
  busy: boolean;
  methodControl: ReactNode;
  onFrame: (frame: ImageRect) => void;
  onPrompt: (prompt: string) => void;
  onSubmit: () => void;
}) {
  const hint = useId();
  const problemId = useId();
  const [input, setInput] = useState<{
    key: keyof ImageRect;
    text: string;
  } | null>(null);
  const problem = outpaintProblem(frame, size);
  const unavailable = !size || size.width > 2048 || size.height > 2048;
  const update = (value: ImageRect) => {
    setInput(null);
    onFrame(value);
  };
  const commitInput = () => {
    setInput(null);
    if (
      !input ||
      !size ||
      !input.text.trim() ||
      !Number.isFinite(Number(input.text))
    )
      return;
    const value = Number(input.text);
    update(
      input.key === "width" || input.key === "height"
        ? resizeOutpaintFrame(
            frame,
            size,
            input.key === "width" ? value : frame.width,
            input.key === "height" ? value : frame.height,
          )
        : moveOutpaintFrame(
            frame,
            size,
            input.key === "left" ? value : frame.left,
            input.key === "top" ? value : frame.top,
          ),
    );
  };
  return <>
    {methodControl}
    <fieldset className={styles.controls} aria-label="扩图设置" disabled={locked || unavailable}>
      {(["width", "height", "left", "top"] as const).map(key => {
        const dimension = key === "width" || key === "height";
        const label = { width: "画布宽度", height: "画布高度", left: "原图左边距", top: "原图上边距" }[key];
        return <label key={key}>{label}
          <input type="number" min={dimension ? 256 : 0}
            max={dimension ? 2048 : key === "left" ? frame.width - (size?.width ?? 0) : frame.height - (size?.height ?? 0)}
            step={dimension ? 16 : 1} value={input?.key === key ? input.text : frame[key]}
            aria-describedby={hint} onChange={event => setInput({ key, text: event.currentTarget.value })}
            onBlur={commitInput} onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); commitInput(); }
              if (event.key === "Escape") { event.preventDefault(); setInput(null); }
            }} />
        </label>;
      })}
      <label>扩图要求<textarea rows={1} value={prompt} maxLength={1000} onChange={event => onPrompt(event.currentTarget.value)} /></label>
      <div className={styles.actions}>
        <button type="button" onClick={() => size && update(initialOutpaintFrame(size))}>四周留白</button>
        <button type="button" onClick={() => size && update(moveOutpaintFrame(frame, size,
          (frame.width - size.width) / 2, (frame.height - size.height) / 2))}>原图居中</button>
      </div>
    </fieldset>
    <span className={markupStyles.visuallyHidden} id={hint}>拖动原图调整位置，拉动右下角扩展边界。尺寸按 16 像素对齐。</span>
    <button type="button" className={markupStyles.apply} disabled={locked || Boolean(problem)}
      aria-describedby={problem ? problemId : undefined} aria-label="生成扩图版本" onClick={onSubmit}>{busy ? "正在提交…" : "生成扩图"}</button>
    {problem ? <span id={problemId} className={styles.issue} role="status">{problem}</span> : null}
  </>;
}
