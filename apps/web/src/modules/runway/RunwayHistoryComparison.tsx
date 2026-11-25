"use client";

import { useRef, useState } from "react";
import type { RunwayMediaView, RunwayRunView } from "@fashion/shared";
import { GridDetails } from "../../components/GridDetails";
import { Button, Field, ImagePreview, Select } from "../../components/ui";
import { PicturePreview } from "../../components/interactions/picture-preview";
import { runwayDownloadHref, runwayMediaSlots } from "./runway-ui";
import styles from "./runway.module.css";
import review from "./runway-history.module.css";

interface ShotPair { position: number; tryon: RunwayMediaView; storyboard: RunwayMediaView }

function ShotPairView({ pair }: { pair: ShotPair }) {
  const pictures = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ index: number; origin: HTMLButtonElement; keyboard: boolean } | null>(null);
  const images = [pair.tryon, pair.storyboard].map((media, index) => ({
    id: media.id, src: media.contentUrl, name: `第 ${pair.position} 场${index === 0 ? "试衣" : "分镜"}`, media,
  }));
  return <>
    <div ref={pictures} className={styles.pairPictures} aria-label={`第 ${pair.position} 场试衣与分镜`} role="group">
      {images.map((image, index) => <figure key={image.id}>
        <button type="button" className={review.sample} aria-label={`放大${image.name}`}
          data-history-sample={image.id} onClick={event => setPreview({ index, origin: event.currentTarget, keyboard: event.detail === 0 })}>
          <span className={styles.pairImage}>
            <ImagePreview src={image.src} alt={image.name} fit="contain" retryable={false} revealOnLoad={false} />
          </span>
        </button>
        <figcaption className={review.caption}>
          {index === 0 ? "试衣" : "秀场分镜"}
          <a href={runwayDownloadHref(image.media)} download={image.media.originalName} aria-label={`下载${image.name}原图`}>下载原图</a>
        </figcaption>
      </figure>)}
    </div>
    {preview && <PicturePreview pictures={images} initialIndex={preview.index}
      sourceElement={preview.origin} keyboardOpened={preview.keyboard}
      getSourceElement={id => pictures.current?.querySelector<HTMLElement>(`[data-history-sample="${CSS.escape(id)}"]`) ?? null}
      onClose={() => setPreview(null)} />}
  </>;
}

export function RunwayHistoryComparison({ run, onChooseStoryboard }: {
  run: RunwayRunView;
  onChooseStoryboard?: ((id: string) => void) | undefined;
}) {
  const [viewed, setViewed] = useState(false);
  const [position, setPosition] = useState<number | null>(null);
  const tryons = runwayMediaSlots(run, "tryon");
  const pairs = runwayMediaSlots(run, "storyboard").flatMap((storyboard, index) => {
    const tryon = tryons[index];
    return storyboard?.mimeType.startsWith("image/") && tryon?.mimeType.startsWith("image/")
      ? [{ position: index + 1, tryon, storyboard }] : [];
  });
  const pair = pairs.find(item => item.position === position) ?? pairs[0];
  if (!pair) return null;
  return <GridDetails className={styles.originals} onOpenChange={open => { if (open) setViewed(true); }}>
    <summary>按出场对照试衣与分镜（{pairs.length} 组）</summary>
    {viewed && <div className={review.body}>
      {pairs.length > 1 ? <Field label="对照的出场顺序">
        <Select value={String(pair.position)} onChange={event => setPosition(Number(event.target.value))}>
          {pairs.map(item => <option key={item.position} value={item.position}>第 {item.position} 场</option>)}
        </Select>
      </Field> : <strong>第 {pair.position} 场</strong>}
      <ShotPairView key={JSON.stringify([pair.tryon.id, pair.storyboard.id])} pair={pair} />
      {onChooseStoryboard && <Button size="small" onClick={() => onChooseStoryboard(pair.storyboard.id)}>
        选择第 {pair.position} 场分镜作为重做范围
      </Button>}
    </div>}
  </GridDetails>;
}
