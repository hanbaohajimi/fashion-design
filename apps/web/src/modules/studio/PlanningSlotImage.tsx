"use client";

import { useId, useRef } from "react";
import { Button, ImagePreview } from "../../components/ui";
import { AssetPicker, type StudioAsset } from "./studio-ui";
import styles from "./studio.module.css";

export function PlanningSlotImage({ assets, assetId, editable, busy, required, onChange }: {
  assets: readonly StudioAsset[];
  assetId: string | undefined;
  editable: boolean;
  busy: boolean;
  required: boolean;
  onChange: (assetId: string | undefined) => void;
}) {
  const labelId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const index = assets.findIndex(asset => asset.id === assetId);
  const asset = assets[index];
  const name = asset ? asset.name ?? `设计图片 ${index + 1}` : "";
  return <section className={styles.slotImageField} aria-labelledby={labelId}>
    <h4 ref={heading} id={labelId} tabIndex={-1}>关联设计图片</h4>
    <AssetPicker label="选择款式关联图" assets={assets} selected={assetId ? [assetId] : []}
      disabled={!editable || busy} onChange={ids => onChange(ids[0])}
      renderControl={({ openPicker, openPreview }) => <div className={styles.slotImageRow}>
        {asset ? <button type="button" className={styles.slotImagePreview} onClick={openPreview}
          aria-label={`放大关联图：${name}`} title="查看完整设计图">
          <ImagePreview src={asset.thumbnailUrl ?? asset.url} fit="contain" alt={name} retryable={false} />
        </button> : null}
        <div className={styles.slotImageInfo}>
          {asset ? <strong>{name}</strong> : <span>{assetId
            ? "原关联图未出现在当前项目的图片列表中。"
            : required ? "标记为已完成前，请关联一张设计图片。" : "尚未关联设计图片"}</span>}
          {!assets.length && editable && !assetId && <small>在画布中添加设计图后，可在这里选择。</small>}
          {editable && <div className={styles.slotImageActions}>
            {assets.length > 0 && <Button ref={choose} size="small" disabled={busy}
              onClick={openPicker}>{assetId ? "更换关联图" : "选择关联图"}</Button>}
            {assetId && <Button size="small" variant="ghost" disabled={busy} onClick={() => {
              onChange(undefined);
              (choose.current ?? heading.current)?.focus({ preventScroll: true });
            }}>移除关联</Button>}
          </div>}
        </div>
      </div>}
    />
  </section>;
}
