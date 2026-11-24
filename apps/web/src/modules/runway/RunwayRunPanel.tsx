"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  runwayActionStage,
  runwayRequiredAbilities,
  type RunwayAction,
  type RunwayCapabilities,
  type RunwayMediaView,
  type RunwayRunView,
  type RunwayStage,
} from "@fashion/shared";
import { Button, Field, ImagePreview, Notice, Textarea } from "../../components/ui";
import { StudioApiError } from "../studio/studio-api";
import { actOnRunway, cancelRunway, forkRunway } from "./runway-api";
import { RunwayHistory } from "./RunwayHistory";
import { RunwayPairing } from "./RunwayPairing";
import {
  formatRunwayDuration,
  RUNWAY_MEDIA_LABELS,
  RUNWAY_REVIEWS,
  RUNWAY_STAGE_LABELS,
  RUNWAY_STATUS_LABELS,
  runwayDownloadHref,
  stageMedia,
} from "./runway-ui";
import styles from "./runway.module.css";

export function RunwayRunPanel({
  projectId,
  run,
  canEdit,
  capabilities,
  historyContent,
  onRun,
  onDirty,
  onRefresh,
}: {
  projectId: string;
  run: RunwayRunView;
  canEdit: boolean;
  capabilities: RunwayCapabilities;
  historyContent?: ReactNode;
  onRun: (run: RunwayRunView) => void;
  onDirty: (dirty: boolean) => void;
  onRefresh: () => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const packet = useRef<{ signature: string; requestKey: string } | null>(null);
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    onDirty(Boolean(instruction.trim()));
    return () => onDirty(false);
  }, [instruction, onDirty]);
  const submit = async (signature: string, operation: (key: string) => Promise<RunwayRunView>) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    if (packet.current?.signature !== signature)
      packet.current = { signature, requestKey: crypto.randomUUID() };
    try {
      const next = await operation(packet.current.requestKey);
      if (!mounted.current) return;
      onRun(next);
      packet.current = null;
      setHistoryOpen(false);
      setEditingId(null);
      setInstruction("");
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof StudioApiError && cause.status === 409) {
        setError("制作进度已变化，请重新核对。当前修改要求已保留。");
        onRefresh();
      } else {
        setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
      }
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const action = (value: Omit<RunwayAction, "requestKey" | "expectedVersion">) => {
    void submit(JSON.stringify([run.id, run.version, value]), (requestKey) =>
      actOnRunway(projectId, run.id, { ...value, expectedVersion: run.version, requestKey }),
    );
  };

  const live = run.modelSnapshot.mode === "live";
  const ready = (stage: RunwayStage) =>
    live &&
    capabilities.mode === "live" &&
    capabilities.workerOnline &&
    runwayRequiredAbilities(stage, run.inputSnapshot.withMusic).every(
      (key) => capabilities.capabilities[key] === true,
    );
  const active = run.status === "QUEUED" || run.status === "RUNNING";
  const failed = run.status === "FAILED" || run.status === "NEEDS_ATTENTION";
  const complete = run.status === "SUCCEEDED";
  const pending =
    run.status === "WAITING_INPUT" && run.pendingInput?.stage === run.stage ? run.pendingInput : null;
  const canAct = (kind: RunwayAction["kind"]) =>
    canEdit && !busy && !run.cancelRequestedAt && !active && ready(runwayActionStage(run.stage, kind));
  const review = pending ? RUNWAY_REVIEWS[run.stage] : undefined;
  const silent = stageMedia(run, "silent_video").at(-1);
  const movie = stageMedia(run, "final_video").at(-1) ?? silent;
  const step = run.stage;
  const kinds: RunwayMediaView["kind"][] =
    step === "prepare"
      ? ["model", "cloth", "background"]
      : step === "tryon" || step === "storyboard" || step === "video"
        ? [step]
        : [];
  const editingAllowed = Boolean(
    pending?.kind === "confirm" && editingId && pending.mediaIds?.includes(editingId),
  );
  const confirmKind = pending?.kind === "pair" ? "pair" : "confirm";
  const canStop = canEdit && live && !run.cancelRequestedAt && (active || Boolean(pending));
  const expectedVideos =
    Array.isArray(run.state.pairings) && run.state.pairings.length
      ? run.state.pairings.length
      : run.inputSnapshot.modelCount;
  return (
    <section className={styles.execution} aria-label="服装秀制作进度" aria-busy={busy}>
      <header className={styles.executionHeader}>
        <div className={styles.stepTitle}>
          {live && review && <span className={styles.stepCount}>第 {review.step}/4 步</span>}
          <h3>
            {!live ? "历史制作记录" : (review?.title ?? (complete ? "成片" : RUNWAY_STAGE_LABELS[run.stage]))}
          </h3>
          {live && !review && !complete && <span role="status">{RUNWAY_STATUS_LABELS[run.status]}</span>}
        </div>
        <div className={styles.toolbar}>
          {canStop && (
            <Button
              size="small"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void submit(`cancel:${run.id}:${run.version}`, (key) => cancelRunway(projectId, run, key))
              }
            >
              停止制作
            </Button>
          )}
          <Button size="small" variant="secondary" onClick={() => setHistoryOpen(true)}>
            制作记录
          </Button>
        </div>
      </header>
      {historyOpen && (
        <RunwayHistory
          run={run}
          canFork={canEdit && live && !active}
          busy={busy}
          error={error}
          musicAvailable={capabilities.capabilities.music === true}
          isReady={ready}
          onClose={() => setHistoryOpen(false)}
          onFork={(stage, mediaId) =>
            void submit(JSON.stringify(["fork", run.id, run.version, stage, mediaId]), (key) =>
              forkRunway(projectId, run, stage, key, mediaId),
            )
          }
        >
          {historyContent}
        </RunwayHistory>
      )}
      {!live ? (
        <Notice tone="info">
          {run.modelSnapshot.mode === "mock" ? "这是一条历史模拟记录。" : "这条历史记录的生成来源尚未核实。"}
        </Notice>
      ) : (
        <>
          {run.cancelRequestedAt && run.status !== "CANCELED" && (
            <Notice tone="warning">正在停止制作，已开始的镜头可能仍会完成。</Notice>
          )}
          {failed && (
            <Notice tone={run.status === "FAILED" ? "error" : "warning"}>
              {run.status === "NEEDS_ATTENTION"
                ? "上次制作结果尚未确认。请先查看已有成果，重试会重新生成。"
                : run.errorCode === "ARK_MODEL_NOT_OPEN" || run.state.errorCode === "ARK_MODEL_NOT_OPEN"
                  ? "本阶段所需模型尚未开通，请联系管理员后重试。"
                  : run.errorCode === "PROVIDER_NOT_CONFIGURED"
                    ? "生成服务尚未配置，请联系管理员后重试。"
                    : "本阶段制作失败，已有成果已保留。"}
            </Notice>
          )}
          {canEdit &&
            (pending || failed) &&
            capabilities.workerOnline &&
            capabilities.mode === "live" &&
            !ready(failed ? step : runwayActionStage(step, confirmKind)) && (
              <Notice tone="warning">下一步所需的生成服务暂不可用。</Notice>
            )}
          {error && !historyOpen && (
            <Notice tone="error" onClose={() => setError(null)}>
              {error}
            </Notice>
          )}
          {active && step === "video" && (
            <p className={styles.muted} role="status">
              已完成 {stageMedia(run, "video").length} / {expectedVideos} 个镜头
            </p>
          )}
          {pending?.kind === "pair" && (
            <RunwayPairing
              key={pending.interruptId}
              run={run}
              canEdit={canEdit}
              disabled={!canAct("pair")}
              onSubmit={(pairings) => action({ kind: "pair", interruptId: pending.interruptId, pairings })}
            />
          )}
          {complete && !movie && <Notice tone="info">这次制作没有可播放的成片，可在制作记录中查看已有素材。</Notice>}
          {movie && (complete || (failed && step === "music")) && (
            <div className={styles.delivery}>
              <MediaPreview
                media={movie}
                label="服装秀成片"
                poster={stageMedia(run, "poster").at(-1)?.contentUrl}
              />
              <div className={styles.deliveryTools}>
                <span>
                  {RUNWAY_MEDIA_LABELS[movie.kind]}　{formatRunwayDuration(movie.durationMs)}
                </span>
                <a
                  className={styles.downloadMovie}
                  href={runwayDownloadHref(movie)}
                  download={movie.originalName}
                >
                  下载成片
                </a>
              </div>
            </div>
          )}
          {!complete &&
            kinds.map((kind) => {
              const media = stageMedia(run, kind);
              if (!media.length) return null;
              return (
                <div className={styles.gallery} key={kind}>
                  {media.map((item, index) => {
                    const label = RUNWAY_MEDIA_LABELS[kind] + " " + (index + 1);
                    const image = item.mimeType.startsWith("image/");
                    return (
                      <figure key={item.id} className={styles.media}>
                        {image ? (
                          <a
                            href={item.contentUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`查看${label}原图`}
                          >
                            <MediaPreview media={item} label={label} />
                          </a>
                        ) : (
                          <MediaPreview media={item} label={label} />
                        )}
                        <figcaption>
                          <strong>{label}</strong>
                          {canEdit && pending?.kind === "confirm" && pending.mediaIds?.includes(item.id) && (
                            <Button
                              size="small"
                              variant="ghost"
                              disabled={!canAct("edit") || Boolean(editingId)}
                              onClick={() => {
                                setEditingId(item.id);
                                setInstruction("");
                              }}
                            >
                              修改这张图
                            </Button>
                          )}
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
              );
            })}
          {editingId && (
            <form
              className={styles.imageEdit}
              onSubmit={(event) => {
                event.preventDefault();
                if (editingAllowed && pending && canAct("edit") && instruction.trim())
                  action({
                    kind: "edit",
                    mediaId: editingId,
                    instruction: instruction.trim(),
                    interruptId: pending.interruptId,
                  });
              }}
            >
              {!editingAllowed && <Notice tone="warning">图片审核状态已变化，修改要求已保留。</Notice>}
              <Field label="图片修改要求">
                <Textarea
                  rows={3}
                  maxLength={4000}
                  required
                  value={instruction}
                  readOnly={!canEdit || !editingAllowed}
                  onChange={(event) => setInstruction(event.target.value)}
                />
              </Field>
              <div className={styles.toolbar}>
                <Button
                  type="submit"
                  variant="primary"
                  loading={busy}
                  disabled={!canAct("edit") || !editingAllowed || !instruction.trim()}
                >
                  生成修改版本
                </Button>
                <Button
                  onClick={() => {
                    setEditingId(null);
                    setInstruction("");
                  }}
                >
                  取消修改
                </Button>
              </div>
            </form>
          )}
          {canEdit && pending?.kind === "confirm" && review && !editingId && (
            <footer className={styles.actionBar}>
              <Button
                variant="primary"
                disabled={!canAct("confirm")}
                onClick={() => action({ kind: "confirm", interruptId: pending.interruptId })}
              >
                {review.confirm}
              </Button>
            </footer>
          )}
          {canEdit && failed && (
            <div className={styles.toolbar}>
              <Button
                variant="primary"
                disabled={!canAct("retry")}
                onClick={() => action({ kind: "retry", stage: step })}
              >
                {run.status === "NEEDS_ATTENTION" ? "确认重新尝试本阶段" : "重试失败阶段"}
              </Button>
              {step === "music" && silent && (
                <Button disabled={!canAct("keep_silent")} onClick={() => action({ kind: "keep_silent" })}>
                  保留无配乐成片
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function MediaPreview({
  media,
  label,
  poster,
}: {
  readonly media: RunwayMediaView;
  readonly label: string;
  readonly poster?: string | undefined;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [buffering, setBuffering] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasFrame = useRef(false);
  const clearBuffer = () => {
    if (waiting.current) clearTimeout(waiting.current);
    waiting.current = null;
    setBuffering(false);
  };
  const waitForMedia = () => {
    if (!hasFrame.current || video.current?.paused || waiting.current) return;
    waiting.current = setTimeout(() => {
      waiting.current = null;
      if (video.current && !video.current.paused && video.current.readyState < 3) setBuffering(true);
    }, 250);
  };
  useEffect(
    () => () => {
      if (waiting.current) clearTimeout(waiting.current);
    },
    [],
  );
  return (
    <>
      <div className={styles.mediaStage}>
        {media.mimeType.startsWith("video/") ? (
          <video
            ref={video}
            key={attempt}
            controls
            preload="metadata"
            poster={poster}
            playsInline
            src={media.contentUrl}
            aria-label={label}
            onLoadedData={() => {
              hasFrame.current = true;
            }}
            onWaiting={waitForMedia}
            onStalled={waitForMedia}
            onPlaying={clearBuffer}
            onCanPlay={clearBuffer}
            onPause={clearBuffer}
            onEnded={clearBuffer}
            onError={() => {
              clearBuffer();
              setFailed(true);
            }}
          />
        ) : media.mimeType.startsWith("audio/") ? (
          <audio
            key={attempt}
            controls
            preload="metadata"
            src={media.contentUrl}
            aria-label="背景音乐试听"
            onError={() => setFailed(true)}
          />
        ) : (
          <ImagePreview src={media.contentUrl} alt={label} retryable={false} />
        )}
        {media.mimeType.startsWith("video/") ? (
          <span
            aria-hidden="true"
            className={styles.bufferOverlay}
            data-buffering={(buffering && !failed) || undefined}
          >
            <span />
          </span>
        ) : null}
      </div>
      {buffering && !failed ? (
        <span className={styles.bufferStatus} role="status">
          视频正在缓冲
        </span>
      ) : null}
      {failed ? (
        <div className={styles.playbackError}>
          <p>暂时无法播放，可下载后查看。</p>
          <Button
            size="small"
            onClick={() => {
              setFailed(false);
              clearBuffer();
              hasFrame.current = false;
              setAttempt((current) => current + 1);
            }}
          >
            重试播放
          </Button>
        </div>
      ) : null}
    </>
  );
}
