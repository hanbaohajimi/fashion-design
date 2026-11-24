"use client";

import { useState, type ReactNode } from "react";
import { RUNWAY_STAGES, type RunwayRunView, type RunwayStage } from "@fashion/shared";
import { GridDetails } from "../../components/GridDetails";
import {
  Button,
  Dialog,
  DialogBody,
  DialogHeading,
  Field,
  ImagePreview,
  Notice,
  Select,
} from "../../components/ui";
import { RUNWAY_MEDIA_LABELS, RUNWAY_STAGE_LABELS, runwayDownloadHref, stageMedia } from "./runway-ui";
import styles from "./runway.module.css";

export function RunwayHistory({
  run,
  children,
  canFork,
  musicAvailable,
  isReady,
  busy,
  error,
  onClose,
  onFork,
}: {
  run: RunwayRunView;
  children?: ReactNode;
  canFork: boolean;
  musicAvailable: boolean;
  isReady: (stage: RunwayStage) => boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onFork: (stage: RunwayStage, mediaId?: string) => void;
}) {
  const stages = RUNWAY_STAGES.slice(0, RUNWAY_STAGES.indexOf(run.stage) + 1).filter(
    (stage) =>
      stage !== "finished" &&
      stage !== "pairing" &&
      (stage !== "music" || (musicAvailable && stageMedia(run, "silent_video").length > 0)),
  );
  const [stage, setStage] = useState<RunwayStage>(
    stages.includes("storyboard") ? "storyboard" : (stages.at(-1) ?? "prepare"),
  );
  const [mediaId, setMediaId] = useState("");
  const shots =
    stage === "tryon" || stage === "storyboard" || stage === "video" ? stageMedia(run, stage) : [];
  const chosenShot = shots.find((item) => item.id === mediaId);
  return (
    <Dialog label="制作记录" className={styles.historyDialog} onClose={onClose}>
      <DialogHeading title="制作记录" onClose={onClose} />
      <DialogBody>
        <div className={styles.historyBody}>
          {children}
          {canFork && run.media.length > 0 && (
            <section className={styles.fork}>
              <h3>从历史阶段重新制作</h3>
              <p>重新制作将保存为新版本。</p>
              {stages.length > 1 && (
                <Field label="重新制作的起点">
                  <Select
                    value={stage}
                    onChange={(event) => {
                      setStage(event.target.value as RunwayStage);
                      setMediaId("");
                    }}
                  >
                    {stages.map((item) => (
                      <option key={item} value={item}>
                        {RUNWAY_STAGE_LABELS[item]}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {shots.length > 0 && (
                <Field label="重做范围">
                  <Select value={mediaId} onChange={(event) => setMediaId(event.target.value)}>
                    <option value="">整个阶段</option>
                    {shots.map((item, index) => (
                      <option key={item.id} value={item.id}>
                        {RUNWAY_MEDIA_LABELS[item.kind]} {index + 1}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {chosenShot && (
                <div className={styles.shotPreview}>
                  {chosenShot.kind === "video" ? (
                    <video
                      key={chosenShot.id}
                      src={chosenShot.contentUrl}
                      controls
                      preload="metadata"
                      aria-label="选中镜头预览"
                    />
                  ) : (
                    <ImagePreview src={chosenShot.contentUrl} alt="选中图片预览" />
                  )}
                </div>
              )}
              {!isReady(stage) && <p role="status">此阶段的制作服务暂不可用。</p>}
              <Button disabled={busy || !isReady(stage)} onClick={() => onFork(stage, mediaId || undefined)}>
                {stages.length === 1 ? "从头重新制作" : "重新制作"}
              </Button>
            </section>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          {run.media.length > 0 && (
            <GridDetails className={styles.originals}>
              <summary>全部素材与历史版本（{run.media.length}）</summary>
              <ul className={styles.mediaHistory}>
                {run.media.map((media) => (
                  <li key={media.id}>
                    <span>
                      <strong>{RUNWAY_MEDIA_LABELS[media.kind]}</strong>
                      <small>{media.originalName}</small>
                    </span>
                    <a href={media.contentUrl} target="_blank" rel="noreferrer">
                      {media.mimeType.startsWith("image/") ? "查看原图" : "播放"}
                    </a>
                    <a href={runwayDownloadHref(media)} download={media.originalName}>
                      下载
                    </a>
                  </li>
                ))}
              </ul>
            </GridDetails>
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}
