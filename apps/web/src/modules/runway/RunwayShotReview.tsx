"use client";

import { useRef, useState } from "react";
import { Button, Dialog, DialogHeading, ImagePreview, Notice } from "../../components/ui";
import { PicturePreview } from "../../components/interactions/picture-preview";
import type { ShotPicture } from "./runway-shot-review";
import styles from "./runway-shot-review.module.css";

export interface ReviewedShot {
  stage: "tryon" | "storyboard";
  slot: number;
  version: number;
  interruptId: string | null;
  pictures: ShotPicture[];
  label: string;
}

export function RunwayShotReview({ shot, stale, onUpdate, onClose }: {
  shot: ReviewedShot; stale: boolean; onUpdate?: (() => void) | undefined; onClose: () => void;
}) {
  const table = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ index: number; origin: HTMLButtonElement; keyboard: boolean } | null>(null);
  const pictures = shot.pictures.flatMap(({ label, media }) => media ? [{ id: media.id, name: label, src: media.contentUrl }] : []);
  return <>
    <Dialog label={`核对${shot.label}`} className={styles.dialog} onClose={onClose}
      returnFocusSelector={`[data-runway-shot="${shot.stage}-${shot.slot}"]`}>
      <DialogHeading title={`核对${shot.label}`} description={`制作版本 ${shot.version}`} onClose={onClose} />
      <div ref={table} className={styles.body}>
        {stale && <Notice tone="warning" action={onUpdate && <Button onClick={onUpdate}>查看当前版本</Button>}>
          制作版本已更新。当前仍显示打开时的图片。
        </Notice>}
        <div className={styles.compare}>
          {shot.pictures.map(({ label, media }, index) => <figure key={label} className={index === 0 ? styles.result : styles.source}>
            <figcaption>{label}</figcaption>
            {media ? <button type="button" className={styles.zoom} title="放大查看纹理" aria-label={`放大：${label}`}
              data-shot-image={media.id} onClick={event => setPreview({ index: pictures.findIndex(item => item.id === media.id),
                origin: event.currentTarget, keyboard: event.detail === 0 })}>
              <ImagePreview src={media.contentUrl} alt={label} fit="contain" retryable={false} revealOnLoad={false} />
              <span className={styles.zoomLabel} aria-hidden="true">放大</span>
            </button> : <div className={styles.missing}>本次记录未提供这张图</div>}
          </figure>)}
        </div>
        {shot.pictures.length === 1 && <p className={styles.note}>本次记录未提供对应的出场素材。</p>}
      </div>
    </Dialog>
    {preview && <PicturePreview pictures={pictures} initialIndex={preview.index} sourceElement={preview.origin}
      keyboardOpened={preview.keyboard} getSourceElement={id => table.current?.querySelector(`[data-shot-image="${CSS.escape(id)}"]`) ?? null}
      onClose={() => setPreview(null)} />}
  </>;
}
