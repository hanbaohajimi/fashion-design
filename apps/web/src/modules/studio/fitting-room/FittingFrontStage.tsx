"use client";

import type { FittingBoundModel, FittingHotspot } from "@fashion/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./fitting-room.module.css";

type Plate = { id: string; url: string; width: number; height: number };
export type StagePin = FittingHotspot & { number: number; name: string };

export function FittingPins({ pins, width, height, show, onPick, zoom = 1 }: {
  pins: StagePin[]; width: number; height: number; show: boolean; zoom?: number; onPick: (id: string) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const resize = () => setArea({ w: node.clientWidth, h: node.clientHeight });
    resize();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const scale = Math.min(area.w / width, area.h / height);
  const w = width * scale;
  const h = height * scale;
  return <div ref={element} className={styles.hotspots} hidden={!show} aria-label="查看穿着单品">
    {pins.map(pin => {
      // The photo zooms about 50% / 4% of the viewport. Keep each visible pin at its original screen size.
      const left = area.w / 2 + (pin.x - .5) * w * zoom;
      const origin = area.h * .04;
      const top = origin + ((area.h - h) / 2 + pin.y * h - origin) * zoom;
      if (left < 0 || top < 0 || left > area.w || top > area.h) return null;
      return <button key={pin.revisionId} type="button" className={styles.hotspot}
      style={{ left, top }}
      aria-label={`更换${pin.name}`} onClick={() => onPick(pin.revisionId)}>
      {pin.number}<span>{pin.name}</span>
    </button>;
    })}
  </div>;
}

export function FittingFrontStage({ model, front, fallbackUrl, pins, zoom, onPick }: {
  model: FittingBoundModel;
  zoom: number;
  front?: { assetId: string; url: string } | undefined;
  fallbackUrl?: string | undefined;
  pins: StagePin[];
  onPick: (id: string) => void;
}) {
  const [current, setCurrent] = useState<Plate | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [errorAsset, setErrorAsset] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [baseFailure, setBaseFailure] = useState<string | null>(null);
  const currentRef = useRef<Plate | null>(null);
  const assetId = front?.assetId;
  const url = front?.url;
  useEffect(() => {
    if (!assetId || !url || currentRef.current?.id === assetId) return;
    const baseUrl = currentRef.current?.url ?? fallbackUrl ?? model.url;
    let active = true;
    const image = new Image();
    image.src = url;
    void image.decode().then(() => {
      if (!active) return;
      const plate = { id: assetId, url, width: image.naturalWidth, height: image.naturalHeight };
      setPrevious(window.matchMedia("(prefers-reduced-motion: reduce)").matches ? null : baseUrl);
      currentRef.current = plate;
      setCurrent(plate);
      setErrorAsset(null);
    }).catch(() => { if (active) setErrorAsset(assetId); });
    return () => { active = false; };
  }, [assetId, url, model.url, fallbackUrl, attempt]);
  const matching = Boolean(current && current.id === assetId);
  const revealing = Boolean(previous && matching);
  const baseImage = (revealing ? previous : matching ? current?.url : fallbackUrl) ?? model.url;
  return <div className={styles.stageImage}>
    <div key={revealing ? "previous-" + current?.id : "base-" + attempt} className={revealing ? styles.retiring : undefined}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className={styles.photo}
      src={baseImage} onLoad={() => setBaseFailure(null)} onError={() => setBaseFailure(baseImage)}
      alt={revealing ? "" : matching ? `${model.name}正面试穿` : fallbackUrl ? "上一次试穿" : `${model.name}参考图`}
      draggable={false} /></div>
    {revealing && current ? <div key={current.id} className={styles.reveal} onAnimationEnd={() => setPrevious(null)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={styles.photo} src={current.url} alt={`${model.name}正面试穿`} draggable={false} />
    </div> : null}
    {revealing ? <div className={styles.scan} aria-hidden="true" /> : null}
    {current ? <FittingPins pins={pins} zoom={zoom} width={current.width} height={current.height} show={matching && !previous} onPick={onPick} /> : null}
    {(assetId && errorAsset === assetId) || (baseFailure === baseImage && !revealing) ? <div className={styles.imageError} role="alert">
      {assetId || fallbackUrl ? "正面图暂未加载。" : "模特参考图暂未加载。"} <button type="button" onClick={() => setAttempt(value => value + 1)}>重新加载</button>
    </div> : null}
  </div>;
}
