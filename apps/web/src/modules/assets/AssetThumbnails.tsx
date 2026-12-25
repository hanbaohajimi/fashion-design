"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { GeneratedFileKind, LibraryAsset } from "@fashion/shared";
import styles from "./assets.module.css";

export function FileIcon({ kind, size = 30 }: { kind: GeneratedFileKind; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={size < 24 ? 1.6 : 1.3}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {kind === "video" ? (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="m10 8 6 4-6 4Z" />
        </>
      ) : kind === "audio" ? (
        <>
          <path d="M9 17V5l11-2v12M9 8l11-2" />
          <ellipse cx="6" cy="18" rx="3" ry="2" />
          <ellipse cx="17" cy="16" rx="3" ry="2" />
        </>
      ) : kind === "document" ? (
        <path d="M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6M9 16h6" />
      ) : (
        <>
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <circle cx="8" cy="8" r="1.5" />
          <path d="m3 18 6-6 4 4 3-3 5 5" />
        </>
      )}
    </svg>
  );
}

const sizeFormatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
export function formatAssetSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${sizeFormatter.format(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${sizeFormatter.format(bytes / 1024 ** 2)} MB`;
  return `${sizeFormatter.format(bytes / 1024 ** 3)} GB`;
}

export function AssetThumbnail({ asset, compact = false }: { asset: LibraryAsset; compact?: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (asset.previewUrl && failedUrl !== asset.previewUrl) {
    // Keep authenticated preview URLs intact. Full-size assets are opened on demand.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={asset.previewUrl} alt="" loading="lazy" decoding="async"
      onError={() => setFailedUrl(asset.previewUrl)} />;
  }
  if (compact) return <FileIcon kind={asset.kind} size={19} />;
  return (
    <span className={styles.filePlaceholder}>
      <FileIcon kind={asset.kind} />
      {asset.previewUrl && failedUrl === asset.previewUrl && asset.status === "ready" ? <span>预览暂不可用</span> : null}
      {asset.durationMs != null || asset.sizeBytes != null ? (
        <span className={styles.fileMetadata}>
          {asset.durationMs != null ? <span>{Math.round(asset.durationMs / 1000)} 秒</span> : null}
          {asset.sizeBytes != null ? <span>{formatAssetSize(asset.sizeBytes)}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

const STRIP_LENGTH = 5;

/** Only mount neighbouring thumbnails. The dialog's arrow keys also handle pagination. */
export function AssetPreviewStrip({ files, selectedIndex, onSelect }: {
  readonly files: readonly LibraryAsset[];
  readonly selectedIndex: number;
  readonly onSelect: (asset: LibraryAsset, index: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (strip.current?.contains(document.activeElement)) {
      strip.current.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    }
  }, [selectedIndex]);
  if (files.length < 2 || selectedIndex < 0) return null;
  const start = Math.max(0, Math.min(selectedIndex - Math.floor(STRIP_LENGTH / 2), files.length - STRIP_LENGTH));
  return (
    <div className={styles.neighbours} role="group" aria-label="快速切换资产">
      <div className={styles.stripHeading}>
        <h3>快速浏览</h3>
        <span aria-hidden="true"><kbd>←</kbd><kbd>→</kbd> 切换</span>
      </div>
      <div className={styles.strip} ref={strip}>
        {files.slice(start, start + STRIP_LENGTH).map((asset, offset) => {
          const index = start + offset;
          const selected = index === selectedIndex;
          return (
            <button key={asset.id} type="button" aria-current={selected || undefined}
              aria-label={`第 ${index + 1} 件，${asset.title}`} tabIndex={selected ? 0 : -1}
              onClick={() => { if (!selected) onSelect(asset, index); }}>
              <AssetThumbnail asset={asset} compact />
            </button>
          );
        })}
      </div>
    </div>
  );
}
