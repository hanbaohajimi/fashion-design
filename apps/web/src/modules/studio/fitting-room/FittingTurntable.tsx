"use client";

import type { FittingOrbitPlayerData } from "@fashion/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui";
import { FittingPins, type StagePin } from "./FittingFrontStage";
import { createTurntablePlayer, type TurntableCover, type TurntablePlayback } from "./fitting-turntable-player";
import styles from "./fitting-room.module.css";

export function FittingTurntable({ media, pins, onPick }: {
  media: FittingOrbitPlayerData; pins: StagePin[]; onPick: (id: string) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const degrees = useRef<HTMLOutputElement>(null);
  const player = useRef<ReturnType<typeof createTurntablePlayer> | null>(null);
  const playback = useRef<TurntablePlayback | undefined>(undefined);
  const [autoplay, setAutoplay] = useState(true);
  const [cover, setCover] = useState<TurntableCover>("front");
  const [showPins, setShowPins] = useState(true);
  const [readError, setReadError] = useState(false);

  useEffect(() => {
    if (!viewport.current || !canvas.current || !slider.current || !degrees.current) return;
    const control = createTurntablePlayer(media, { viewport: viewport.current, canvas: canvas.current,
      slider: slider.current, degrees: degrees.current }, { setAutoplay, setCover, setShowPins, setReadError }, playback.current);
    player.current = control;
    return () => { playback.current = control.dispose(); player.current = null; };
  }, [media]);

  return <>
    <div ref={viewport} className={styles.stageImage} data-orbit-viewport>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img hidden={cover === null} className={styles.photo} src={cover === "back" ? media.back : media.poster}
        alt={cover === "back" ? "360° 背面封面" : "360° 展示封面"} draggable={false} />
      <canvas ref={canvas} hidden={cover !== null} className={styles.photo} width={media.frameWidth} height={media.frameHeight}
        aria-label="转台当前画面" />
      <FittingPins pins={pins} width={media.frameWidth} height={media.frameHeight} show={showPins} onPick={onPick} />
      {readError ? <div className={styles.imageError} role="alert">部分画面加载失败。 <button type="button"
        onClick={() => player.current?.retry()}>重新加载</button></div> : null}
    </div>
    <div className={styles.orbitControls} aria-label="旋转角度控制">
      <Button variant="ghost" onClick={() => player.current?.setAuto(!autoplay)}>{autoplay ? "暂停" : "自动旋转"}</Button>
      <Button variant="ghost" onClick={() => player.current?.seek(0, true)}>正面</Button>
      <input ref={slider} aria-label="旋转角度" type="range" min={0} max={359} defaultValue={0}
        onInput={event => player.current?.seek(Number(event.currentTarget.value), false)} />
      <Button variant="ghost" onClick={() => player.current?.seek(180, true)}>背面</Button>
      <output ref={degrees} aria-hidden="true">000°</output>
    </div>
  </>;
}
