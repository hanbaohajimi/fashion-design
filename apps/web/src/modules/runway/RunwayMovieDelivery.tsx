"use client";

import { useEffect, useRef, useState } from "react";
import type { RunwayMediaView } from "@fashion/shared";
import { userFacingError } from "../../components/user-facing-error";
import { downloadGeneratedFile, generatedFileSize } from "../board/workflow/generated-files-api";
import { formatRunwayDuration, RUNWAY_MEDIA_LABELS } from "./runway-ui";
import styles from "./runway.module.css";

export function RunwayMovieDelivery({ projectId, media, preview }: { projectId: string; media: RunwayMediaView; preview: boolean }) {
  const request = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"idle" | "reading" | "sent" | "failed">("idle");
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPhase("reading");
    try {
      await downloadGeneratedFile(projectId, { domain: "runway", resourceId: media.id }, controller);
      if (!controller.signal.aborted) setPhase("sent");
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(userFacingError(cause, "下载暂未开始，请重试。"));
        setPhase("failed");
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  return <div className={styles.deliveryTools}>
    <div className={styles.deliveryFacts}>
      <strong>{RUNWAY_MEDIA_LABELS[media.kind]}</strong>
      {media.durationMs !== null && <span>{formatRunwayDuration(media.durationMs)}</span>}
      {media.width && media.height ? <span>{media.width} × {media.height}</span> : null}
      {media.sizeBytes > 0 && <span>{generatedFileSize(media.sizeBytes)}</span>}
    </div>
    <button type="button" className={styles.downloadMovie} aria-disabled={phase === "reading"} aria-busy={phase === "reading"}
      onClick={() => void download()}>
      {phase === "reading" ? "正在准备下载…" : phase === "failed" ? "重试下载" : preview ? "下载无配乐预览" : "下载成片"}
    </button>
    {phase === "sent" && <span className={styles.downloadFeedback} role="status">已交给浏览器下载。</span>}
    {phase === "failed" && <span className={styles.downloadFeedback} role="alert">{error}</span>}
  </div>;
}
