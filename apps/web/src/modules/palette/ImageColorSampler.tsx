"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Dialog, DialogFooter, DialogHeading, Input, Notice, Select } from "../../components/ui";
import { imageMimeType } from "../board/file-upload-api";
import type { PaletteColor } from "../board/generation/collection-types";
import { colorForeground, PALETTE_LIMIT } from "./color-exploration";
import styles from "./image-color-sampler.module.css";

type Source = { id: string; label: string; url: string; preview?: string };
type Point = { x: number; y: number };
type Reading = Point & { hex: string; alpha: number };
type Sample = Reading & { name: string; source: string; label: string };
const loupeSize = 9;
const middle = Math.floor(loupeSize / 2);

function SamplingImage({ source, samples, onPick, onPreview }: {
  source: Source; samples: readonly Sample[]; onPick: (pixel: Reading) => void; onPreview: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const frame = useRef(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [pixel, setPixel] = useState<Reading | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const help = useId();
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function read(point: Point) {
    const img = image.current;
    if (!img?.naturalWidth) return null;
    try {
      const ctx = loupe.current?.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
      if (!ctx) throw new Error("canvas");
      const x = Math.max(0, Math.min(img.naturalWidth - 1, point.x));
      const y = Math.max(0, Math.min(img.naturalHeight - 1, point.y));
      if (pixel && pixel.x === x && pixel.y === y) return pixel;
      ctx.clearRect(0, 0, loupeSize, loupeSize);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x - middle, y - middle, loupeSize, loupeSize, 0, 0, loupeSize, loupeSize);
      const rgba = ctx.getImageData(middle, middle, 1, 1).data;
      const hex = "#" + Array.from(rgba.subarray(0, 3), value => value.toString(16).padStart(2, "0")).join("").toUpperCase();
      const next = { x, y, hex, alpha: rgba[3] ?? 0 };
      setPixel(next);
      return next;
    } catch {
      setFailed(true); setPixel(null);
      return null;
    }
  }
  function imagePoint(element: HTMLElement, x: number, y: number) {
    if (!size) return null;
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    return { x: Math.floor((x - box.left) * size.w / box.width), y: Math.floor((y - box.top) * size.h / box.height) };
  }
  function retry() {
    cancelAnimationFrame(frame.current);
    setPixel(null); setSize(null); setFailed(false); setAttempt(value => value + 1);
  }
  return <div className={styles.inspection}>
    <div className={styles.stage}>
      {!failed && <button type="button" data-sampler-image className={styles.picture} aria-label="取色图像" aria-describedby={`${help} ${help}-pixel`}
        disabled={!size} style={size ? { width: `min(100cqw, ${100 * size.w / size.h}cqh)`, aspectRatio: `${size.w} / ${size.h}` } : { visibility: "hidden" }}
        onPointerMove={event => {
          if (!size || event.pointerType === "touch") return;
          setKeyboard(false);
          const point = imagePoint(event.currentTarget, event.clientX, event.clientY);
          cancelAnimationFrame(frame.current);
          if (point) frame.current = requestAnimationFrame(() => read(point));
        }}
        onClick={event => {
          cancelAnimationFrame(frame.current);
          const point = event.detail === 0 ? pixel : imagePoint(event.currentTarget, event.clientX, event.clientY);
          const value = point && read(point);
          if (value) onPick(value);
        }}
        onKeyDown={event => {
          if (!pixel || !event.key.startsWith("Arrow") || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault(); setKeyboard(true); cancelAnimationFrame(frame.current);
          const step = event.shiftKey ? 10 : 1;
          read({ x: pixel.x + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0),
            y: pixel.y + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0) });
        }}>
        {/* Native dimensions and the displayed image must come from the very same decode. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={image} key={attempt} src={source.url} alt={source.label} draggable={false} onError={() => setFailed(true)}
          onLoad={event => {
            const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
            setSize({ w, h }); read({ x: Math.floor(w / 2), y: Math.floor(h / 2) });
          }} />
        {size && samples.map((item, index) => item.source === source.url && <span key={item.hex} aria-hidden="true"
          className={styles.pin} style={{ left: `${100 * (item.x + .5) / size.w}%`, top: `${100 * (item.y + .5) / size.h}%` }}>{index + 1}</span>)}
        {size && pixel && !samples.some(item => item.source === source.url && item.x === pixel.x && item.y === pixel.y) && <span className={styles.crosshair} aria-hidden="true"
          style={{ left: `${100 * (pixel.x + .5) / size.w}%`, top: `${100 * (pixel.y + .5) / size.h}%` }} />}
      </button>}
      {failed ? <div className={styles.loadState} role="alert"><p>暂时无法读取「{source.label}」的像素。</p>
        <Button onClick={retry}>重新读取</Button> {source.preview && <Button onClick={onPreview}>使用预览图取色</Button>}</div>
        : !size && <p className={styles.loadState} role="status">正在读取图片…</p>}
    </div>
    <div className={styles.readout}>
      <span className={styles.loupe} data-ready={Boolean(pixel && !failed)} aria-hidden="true"><canvas ref={loupe} width={loupeSize} height={loupeSize} /></span>
      <div><span id={`${help}-pixel`} aria-live={keyboard ? "polite" : "off"} aria-atomic="true">{pixel && !failed && <><strong>{pixel.alpha ? pixel.hex : "透明像素"}</strong>
        <small>像素 ({pixel.x + 1}, {pixel.y + 1})</small>
        {pixel.alpha > 0 && pixel.alpha < 255 && <small>不透明度 {Math.round(pixel.alpha / 255 * 100)}%</small>}</>}</span>
        <p id={help}>点击或按 Enter 取色。方向键移动 1 像素，按住 Shift 移动 10 像素。</p>
      </div>
    </div>
  </div>;
}

export function ImageColorSampler({ heroId, referenceFileIds, palette, locked, onApply, onClose }: {
  heroId: string; referenceFileIds: readonly string[]; palette: readonly PaletteColor[]; locked: boolean;
  onApply: (colors: PaletteColor[]) => boolean; onClose: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const nameHelpId = useId();
  const [local, setLocal] = useState<Source | null>(null);
  const [sourceId, setSourceId] = useState("hero");
  const [preview, setPreview] = useState(false);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(true);
  const hero = `/api/design-assets/${encodeURIComponent(heroId)}`;
  const heroSource = { id: "hero", label: "核心款原图", url: hero + "/content?inline=1", preview: hero + "/thumbnail?inline=1" };
  const sources: Source[] = [heroSource,
    ...referenceFileIds.map((id, i) => ({ id: `file:${id}`, label: `参考图 ${i + 1}`, url: `/api/files/${encodeURIComponent(id)}/content?inline=1`,
      preview: `/api/files/${encodeURIComponent(id)}/thumbnail/1024?inline=1` })), ...(local ? [local] : [])];
  const picked = sources.find(source => source.id === sourceId);
  const source = preview && picked?.preview
    ? { id: picked.id, label: picked.id === "hero" ? "核心款预览图" : `${picked.label}预览图`, url: picked.preview } : picked;
  useEffect(() => () => { if (local) URL.revokeObjectURL(local.url); }, [local]);
  const existing = new Set(palette.map(item => item.hex.toUpperCase()));
  const capacity = PALETTE_LIMIT - palette.length;
  const canApply = !locked && samples.length > 0 && samples.length <= capacity &&
    samples.every(item => item.name.trim() && !existing.has(item.hex));

  function pick(pixel: Reading) {
    if (!source) return;
    if (!pixel.alpha) { setNotice("这里是透明背景，请在服装或面料上取色。"); return; }
    if (existing.has(pixel.hex)) { setNotice(`系列色板已有 ${pixel.hex}。`); return; }
    if (samples.some(item => item.hex === pixel.hex)) { setNotice(`${pixel.hex} 已在待加入色样中。`); return; }
    if (locked || samples.length >= capacity) { setNotice("当前色板没有可追加的位置。"); return; }
    let number = 1;
    const names = new Set([...palette, ...samples].map(item => item.name));
    while (names.has(`取样色 ${number}`)) number++;
    setSamples([...samples, { ...pixel, name: `取样色 ${number}`, label: source.label, source: source.url }]);
    setNotice(pixel.alpha === 255 ? "" : "所选像素含透明度，色板将使用它的 RGB 色值。");
  }
  const close = () => setOpen(false);
  return <Dialog open={open} label="从图取色" className={styles.dialog} onClose={close} onAfterClose={onClose}
    returnFocusSelector="[data-collection-pick-color]">
    <DialogHeading title="从图取色" onClose={close} />
    <div ref={body} className={styles.body}>
      <div className={styles.sourceBar}>{sources.length === 1 && source ? <strong>{source.label}</strong> : <label>取色来源
        <Select value={sourceId} onChange={event => { setSourceId(event.target.value); setPreview(false); setNotice(""); }}>
          {!picked && <option value={sourceId} disabled>原参考图已移除</option>}
          {sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </Select></label>}
        <Button data-sampler-file onClick={() => fileInput.current?.click()}>打开本机图片</Button>
        <input hidden ref={fileInput} type="file" aria-label="本机取色图片" accept="image/jpeg,image/png,image/webp" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
          if (!file) return;
          if (!["image/jpeg", "image/png", "image/webp"].includes(imageMimeType(file))) { setNotice("请选择 JPG、PNG 或 WebP 图片。"); return; }
          const url = URL.createObjectURL(file);
          setLocal({ id: "local", label: file.name, url }); setSourceId("local"); setPreview(false); setNotice("");
        }} />
      </div>
      {picked?.id === "local" && <p className={styles.hint}>本机图片仅用于本页取色，加入色板时保存颜色和名称。</p>}
      {preview && picked?.preview && <p className={styles.hint}>正在使用预览图取色。 <Button size="small" onClick={() => setPreview(false)}>重新读取原图</Button></p>}
      <div className={styles.workbench}>
        {source ? <SamplingImage key={source.url} source={source} samples={samples} onPick={pick} onPreview={() => setPreview(true)} />
          : <Notice tone="warning">这张参考图已从系列移除，请重新选择取色来源。</Notice>}
        <section className={styles.tray} aria-label="待加入色样">
          <h3>待加入色样 <span aria-live="polite">{samples.length} / {Math.max(0, capacity)}</span></h3>
          {samples.length === 0 ? <p>点选衣身、袖口或辅料，取得第一个色样。</p> :
            <ol>{samples.map((item, index) => <li key={item.hex}>
              <span className={styles.swatch} style={{ backgroundColor: item.hex, color: colorForeground(item.hex) }}
                aria-hidden="true">{index + 1}</span>
              <div><Input data-sample-name={item.hex} aria-label={`色样 ${index + 1} 名称`} maxLength={40} value={item.name}
                aria-invalid={!item.name.trim() || undefined}
                aria-describedby={!item.name.trim() ? `${nameHelpId}-${index}` : undefined}
                onChange={event => setSamples(samples.map(sample => sample.hex === item.hex ? { ...sample, name: event.target.value } : sample))} />
                {!item.name.trim() && <small className={styles.invalid} id={`${nameHelpId}-${index}`}>请填写色样名称</small>}
                <code>{item.hex}</code>
                <small title={item.label}>{item.label}</small>
                {existing.has(item.hex) && <small className={styles.invalid}>色板已有此色</small>}
              </div>
              <Button aria-label={`移除色样 ${index + 1}`} variant="ghost" size="small" onClick={event => {
                if (event.detail === 0) {
                  const next = samples[index + 1] ?? samples[index - 1];
                  const target = next ? body.current?.querySelector<HTMLElement>(`[data-sample-name="${next.hex}"]`)
                    : body.current?.querySelector<HTMLElement>("button[data-sampler-image]:enabled");
                  (target ?? body.current?.querySelector<HTMLElement>("[data-sampler-file]"))?.focus();
                }
                setSamples(samples.filter(sample => sample.hex !== item.hex)); setNotice("");
              }}>移除</Button>
            </li>)}</ol>}
        </section>
      </div>
      {locked ? <Notice tone="warning">当前色板已锁定或只读。</Notice> : samples.length > capacity && <Notice tone="warning">色板可用位置已变化，请移除多余色样。</Notice>}
      <p role="status" className={styles.hint}>{notice}</p>
    </div>
    <DialogFooter><Button onClick={close}>取消</Button><Button variant="primary" disabled={!canApply} onClick={() => {
      if (canApply && onApply(samples.map(({ name, hex }) => ({ name: name.trim(), hex })))) close();
      else setNotice("色板已变化，请重新核对色样。");
    }}>{samples.length ? `加入色板（${samples.length}）` : "加入色板"}</Button></DialogFooter>
  </Dialog>;
}
