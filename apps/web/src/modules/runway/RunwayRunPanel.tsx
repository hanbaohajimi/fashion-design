"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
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
import { RunwayProgress } from "./RunwayProgress";
import { RunwayShotReview, type ReviewedShot } from "./RunwayShotReview";
import { runwayShotReview, shotLabel } from "./runway-shot-review";
import {
  RUNWAY_MEDIA_LABELS,
  RUNWAY_REVIEWS,
  RUNWAY_STAGE_LABELS,
  stageMedia,
  runwayMediaSlots,
} from "./runway-ui";
import { RunwayMovieDelivery } from "./RunwayMovieDelivery";
import styles from "./runway.module.css";

const deliveryErrors = new Map([
  ["RUNWAY_DELIVERY_FILE_UNAVAILABLE", "成片文件缺失或大小与制作记录不符。请在原文件恢复后重新核验。"],
  ["RUNWAY_DELIVERY_STORAGE_UNAVAILABLE", "暂时无法读取成片文件。文件服务恢复后，可以重新核验这份成片。"],
]);

const nextReview: Partial<Record<RunwayStage, string>> = {
  prepare: "素材就绪后会自动显示，可以核对或修改单张图片。",
  pairing: "接下来为出场模特选择服装。",
  tryon: "试衣图生成后，可以逐套核对服装的上身效果。",
  storyboard: "分镜图生成后，可以逐张核对走秀画面。",
};

const reviewTransitions: Partial<Record<RunwayStage, { title: string; guidance: string }>> = {
  prepare: { title: "正在准备搭配", guidance: "素材确认已提交。搭配就绪后会自动显示。" },
  pairing: { title: "正在准备试衣", guidance: "搭配确认已提交。试衣图完成后会自动显示。" },
  tryon: { title: "正在准备分镜", guidance: "试衣确认已提交。分镜图完成后会自动显示。" },
  storyboard: { title: "正在准备成片", guidance: "分镜确认已提交。接下来会生成并拼接走秀镜头。" },
};

export function RunwayRunPanel({
  projectId,
  run,
  canEdit,
  capabilities,
  actions,
  headingRef,
  historyContent,
  onRun,
  onDirty,
  onRefresh,
}: {
  projectId: string;
  run: RunwayRunView;
  canEdit: boolean;
  capabilities: RunwayCapabilities;
  actions?: ReactNode;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  historyContent?: ReactNode;
  onRun: (run: RunwayRunView) => void;
  onDirty: (dirty: boolean) => void;
  onRefresh: () => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewSubmission, setReviewSubmission] = useState<{ phase: "submitting" | "queued"; version: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejectedRun, setRejectedRun] = useState<RunwayRunView | null>(null);
  const [edit, setEdit] = useState<{
    id: string;
    interruptId: string;
    version: number;
    label: string;
    trigger: HTMLButtonElement;
  } | null>(null);
  const editingId = edit?.id;
  const [shot, setShot] = useState<ReviewedShot | null>(null);
  const [pairingDirty, setPairingDirty] = useState(false);
  const [instruction, setInstruction] = useState("");
  const packet = useRef<{ signature: string; requestKey: string } | null>(null);
  const flight = useRef(false);
  const mounted = useRef(true);
  const localHeadingRef = useRef<HTMLHeadingElement>(null);
  const heading = headingRef ?? localHeadingRef;
  const focusAfterAction = useRef<number | null>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (edit) {
      editTrigger.current = edit.trigger;
      editForm.current?.querySelector("textarea")?.focus();
    } else if (editTrigger.current) {
      if (editTrigger.current.isConnected) editTrigger.current.focus();
      else heading.current?.focus();
      editTrigger.current = null;
    }
  }, [edit, heading]);
  useLayoutEffect(() => {
    if (focusAfterAction.current === run.version) {
      focusAfterAction.current = null;
      heading.current?.focus();
    }
  }, [run.version, heading]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    onDirty(Boolean(instruction.trim()) || pairingDirty);
    return () => onDirty(false);
  }, [instruction, pairingDirty, onDirty]);
  const submit = async (
    signature: string,
    operation: (key: string) => Promise<RunwayRunView>,
    confirmingReview = false,
  ) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setReviewSubmission(confirmingReview ? { phase: "submitting", version: run.version } : null);
    setError(null);
    if (packet.current?.signature !== signature)
      packet.current = { signature, requestKey: crypto.randomUUID() };
    try {
      const next = await operation(packet.current.requestKey);
      if (!mounted.current) return;
      const queuedConfirmation = confirmingReview && next.id === run.id && next.stage === run.stage &&
        next.status === "QUEUED" && next.version > run.version;
      setReviewSubmission(queuedConfirmation ? { phase: "queued", version: next.version } : null);
      if (next.id === run.id && next.version > run.version && (next.stage !== run.stage || next.status !== run.status))
        focusAfterAction.current = next.version;
      onRun(next);
      packet.current = null;
      setHistoryOpen(false);
      editTrigger.current = null;
      setEdit(null);
      setInstruction("");
    } catch (cause) {
      if (!mounted.current) return;
      setReviewSubmission(null);
      if (cause instanceof StudioApiError && cause.status === 409) {
        setRejectedRun(run);
        setError(instruction.trim() ? "制作进度已变化，请重新核对。当前修改要求已保留。" : "制作进度已变化，请重新核对当前版本。");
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
    void submit(
      JSON.stringify([run.id, run.version, value]),
      (requestKey) => actOnRunway(projectId, run.id, { ...value, expectedVersion: run.version, requestKey }),
      value.kind === "confirm" || value.kind === "pair",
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
  const pending = run.status === "WAITING_INPUT" && run.pendingInput?.stage === run.stage &&
    run.pendingInput.kind === (run.stage === "pairing" ? "pair" : "confirm") ? run.pendingInput : null;
  const canAct = (kind: RunwayAction["kind"]) =>
    canEdit && !busy && rejectedRun !== run && !run.cancelRequestedAt && !active && ready(runwayActionStage(run.stage, kind));
  const review = pending ? RUNWAY_REVIEWS[run.stage] : undefined;
  const step = run.stage;
  const currentSubmission = reviewSubmission?.version === run.version ? reviewSubmission : null;
  const submittingReview = currentSubmission?.phase === "submitting";
  const queuedReview = run.status === "QUEUED" && !run.cancelRequestedAt && currentSubmission?.phase === "queued"
    ? reviewTransitions[step] : undefined;
  let guidance: string | undefined;
  if (live && run.status === "CANCELED") guidance = "可在制作记录中查看已生成的成果。";
  else if (live && !run.cancelRequestedAt) {
    if (submittingReview) guidance = "正在提交确认…";
    else if (queuedReview) guidance = queuedReview.guidance;
    else if (review) guidance = !canEdit && (step === "prepare" || step === "pairing")
      ? "可查看本轮待确认的素材。" : review.instruction;
    else if (run.status === "QUEUED" && run.pendingInput?.stage === step) guidance = "操作已提交，制作进度会自动更新。";
    else if (run.status === "QUEUED" && step === "prepare") guidance = "制作已排队。素材就绪后会自动显示。";
    else if (active) guidance = nextReview[step] ?? "成片生成后，可以在这里预览和下载。";
    else if (run.status === "WAITING_INPUT") guidance = "正在同步本轮待确认内容。";
  }
  const hasVideoSource = (item: RunwayMediaView) => item.mimeType.startsWith("video/") && Boolean(item.contentUrl);
  const silent = stageMedia(run, "silent_video").filter(hasVideoSource).at(-1);
  const silentDelivery = !run.inputSnapshot.withMusic || run.state.keepSilent === true;
  const finalOutput = silentDelivery ? silent : stageMedia(run, "final_video").filter(hasVideoSource).at(-1);
  const previewOnly = (failed && step === "music") || (complete && !finalOutput);
  const movie = previewOnly ? silent : finalOutput;
  const errorCode = run.errorCode ?? run.state.errorCode;
  const deliveryFailure = failed && step === "finished" && typeof errorCode === "string"
    ? deliveryErrors.get(errorCode) : undefined;
  const musicDisabled = failed && step === "music" &&
    errorCode === "RUNWAY_MUSIC_DISABLED";
  const shotStage = step === "tryon" || step === "storyboard" ? step : null;
  const reviewShots = shotStage ? runwayShotReview(run, shotStage) : null;
  const inspect = (media: RunwayMediaView, slot: number) => {
    if (!shotStage || !reviewShots) return;
    const label = shotLabel(shotStage, slot);
    setShot({ stage: shotStage, slot, label, version: run.version, interruptId: pending?.interruptId ?? null,
      pictures: [{ label, media }, ...reviewShots.sources(slot)] });
  };
  const currentShot = shot && shot.stage === step ? reviewShots?.rows.find(row => row.slot === shot.slot) : undefined;
  const shotStale = Boolean(shot && (shot.version !== run.version || shot.interruptId !== (pending?.interruptId ?? null) ||
    currentShot?.media.id !== shot.pictures[0]?.media?.id));
  const kinds: RunwayMediaView["kind"][] =
    step === "prepare"
      ? ["model", "cloth", "background"]
      : step === "tryon" || step === "storyboard" || step === "video"
        ? [step]
        : [];
  const editingAllowed = Boolean(
    pending?.kind === "confirm" && edit && edit.interruptId === pending.interruptId &&
    edit.version === run.version && pending.mediaIds?.includes(edit.id),
  );
  const confirmKind = pending?.kind === "pair" ? "pair" : "confirm";
  // Stopping an unfinished record uses its existing command; it never starts a supplier.
  const canStop = canEdit && rejectedRun !== run && !run.cancelRequestedAt && ["QUEUED", "RUNNING", "WAITING_INPUT"].includes(run.status);
  return (
    <section className={styles.execution} aria-label="服装秀制作进度" aria-busy={busy}>
      {live && <RunwayProgress run={run} confirmationSubmitted={Boolean(queuedReview)}
        hasFinalMovie={Boolean(finalOutput)} silentDecision={musicDisabled && Boolean(silent)} />}
      <header className={styles.executionHeader}>
        <div className={styles.stepTitle}>
          <h3 ref={heading} tabIndex={-1}>
            {!live ? "历史制作记录" : (queuedReview?.title ?? review?.title ?? (complete ? "成片" : RUNWAY_STAGE_LABELS[step]))}
          </h3>
          {guidance && <p role="status">{guidance}</p>}
        </div>
        <div className={styles.toolbar}>
          {actions}
          {canStop && (
            <Button
              size="small"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void submit(`cancel:${run.id}:${run.version}`, (key) => cancelRunway(projectId, run, key))
              }
            >
              {live ? "停止制作" : "停止未结束的记录"}
            </Button>
          )}
          <Button size="small" variant="secondary" onClick={() => setHistoryOpen(true)}>
            制作记录
          </Button>
        </div>
      </header>
      {run.cancelRequestedAt && run.status !== "CANCELED" && !complete && (
        <Notice tone="warning">正在停止制作，已开始的镜头可能仍会完成。</Notice>
      )}
      {error && !historyOpen && (
        <Notice tone="error" {...(rejectedRun === run ? {} : { onClose: () => setError(null) })}
          action={rejectedRun === run && <Button onClick={onRefresh}>重新读取进度</Button>}>
          {error}
        </Notice>
      )}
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
          {failed && (
            <Notice tone={musicDisabled || run.status === "NEEDS_ATTENTION" ? "warning" : "error"}
              action={((musicDisabled && !silent) || (deliveryFailure && !canEdit)) && <Button onClick={onRefresh}>重新读取成片</Button>}>
              {deliveryFailure ?? (musicDisabled ? silent
                ? canEdit ? "配乐服务已关闭。可先预览无配乐成片，再决定是否保留。" : "配乐服务已关闭，可预览下方的无配乐成片。"
                : "配乐服务已关闭，本次记录尚未提供可预览的无配乐成片。"
                : run.status === "NEEDS_ATTENTION"
                ? "上次制作结果尚未确认。请先查看已有成果，重试会重新生成。"
                : errorCode === "ARK_MODEL_NOT_OPEN"
                  ? "本阶段所需模型尚未开通，请联系管理员后重试。"
                  : errorCode === "PROVIDER_NOT_CONFIGURED"
                    ? "生成服务尚未配置，请联系管理员后重试。"
                    : "本阶段制作失败，已有成果已保留。")}
            </Notice>
          )}
          {canEdit &&
            (pending || failed) &&
            !musicDisabled &&
            capabilities.workerOnline &&
            capabilities.mode === "live" &&
            !ready(failed ? step : runwayActionStage(step, confirmKind)) && (
              <Notice tone="warning">下一步所需的生成服务暂不可用。</Notice>
            )}
          {pending?.kind === "pair" && (
            <RunwayPairing
              key={pending.interruptId}
              run={run}
              canEdit={canEdit}
              disabled={!canAct("pair")}
              onDirty={setPairingDirty}
              onRefresh={onRefresh}
              onSubmit={(pairings) => action({ kind: "pair", interruptId: pending.interruptId, pairings })}
            />
          )}
          {complete && !finalOutput && <Notice tone="warning" action={<Button onClick={onRefresh}>重新读取成片</Button>}>
            {silentDelivery ? "本次记录尚未列出可播放的无配乐成片。"
              : silent ? "本次需求包含配乐，尚未找到配乐成片。下方可预览或下载无配乐版本。"
                : "本次记录尚未列出可播放的配乐成片。"}
          </Notice>}
          {movie && (complete || (failed && step === "music")) && (
            <div className={styles.delivery}>
              <MediaPreview
                key={movie.id}
                media={movie}
                label={previewOnly ? "无配乐成片预览" : "服装秀成片"}
                poster={stageMedia(run, "poster").at(-1)?.contentUrl}
              />
              <RunwayMovieDelivery key={`download:${movie.id}`} projectId={projectId} media={movie} preview={previewOnly} />
            </div>
          )}
          {!complete &&
            kinds.map((kind) => {
              const media = reviewShots ? reviewShots.rows : runwayMediaSlots(run, kind, "all")
                .flatMap((item, slot) => item ? [{ media: item, slot }] : []);
              if (!media.length) return null;
              return (
                <div className={styles.gallery} key={kind} data-kind={kind}>
                  {step === "prepare" && <h4>{RUNWAY_MEDIA_LABELS[kind]} <span>{media.length} 张</span></h4>}
                  {media.map(({ media: item, slot }) => {
                    const label = RUNWAY_MEDIA_LABELS[kind] + " " + (slot + 1);
                    const image = item.mimeType.startsWith("image/");
                    return (
                      <figure key={item.id} className={styles.media}>
                        {image && reviewShots ? (
                          <button type="button" className={styles.inspectShot} data-runway-shot={`${kind}-${slot}`}
                            aria-label={`对照查看${label}`} onClick={() => inspect(item, slot)}>
                            <MediaPreview media={item} label={label} />
                            <span aria-hidden="true">对照查看</span>
                          </button>
                        ) : image ? (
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
                              disabled={!canAct("edit") || editingAllowed}
                              onClick={event => {
                                setEdit({ id: item.id, label, interruptId: pending.interruptId, version: run.version, trigger: event.currentTarget });
                                if (!editingId) setInstruction("");
                              }}
                            >
                              {edit && !editingAllowed ? "将要求用于这张图" : "修改这张图"}
                            </Button>
                          )}
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
              );
            })}
          {shot && <RunwayShotReview shot={shot} stale={shotStale} onClose={() => setShot(null)}
            onUpdate={currentShot ? () => inspect(currentShot.media, currentShot.slot) : undefined} />}
          {edit && (
            <form
              ref={editForm}
              aria-label={`修改${edit.label}`}
              className={styles.imageEdit}
              onSubmit={(event) => {
                event.preventDefault();
                if (editingAllowed && pending && canAct("edit") && instruction.trim())
                  action({
                    kind: "edit",
                    mediaId: edit.id,
                    instruction: instruction.trim(),
                    interruptId: pending.interruptId,
                  });
              }}
            >
              <div className={styles.editContext}><strong>{edit.label}</strong><span>制作版本 {edit.version}</span></div>
              {!editingAllowed && <Notice tone="warning">图片审核版本已变化，原修改要求已保留。核对当前图片后可重新选择修改目标。</Notice>}
              <Field label="图片修改要求">
                <Textarea
                  rows={3}
                  maxLength={4000}
                  required
                  value={instruction}
                  readOnly={busy || !canEdit || !editingAllowed}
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
                  disabled={busy}
                  onClick={() => {
                    setEdit(null);
                    setInstruction("");
                  }}
                >
                  取消修改
                </Button>
              </div>
            </form>
          )}
          {pending?.kind === "confirm" && reviewShots && !reviewShots.complete && (
            <Notice tone="warning" action={<Button onClick={onRefresh}>重新读取审核资料</Button>}>
              本轮待确认图片尚未完整载入。
            </Notice>
          )}
          {canEdit && pending?.kind === "confirm" && review && !editingId && (
            <footer className={styles.actionBar}>
              {reviewShots?.complete && <span>本轮共 {reviewShots.rows.length} 张图</span>}
              <Button
                variant="primary"
                loading={submittingReview}
                disabled={!canAct("confirm") || Boolean(reviewShots && !reviewShots.complete)}
                onClick={() => action({ kind: "confirm", interruptId: pending.interruptId })}
              >
                {review.confirm}
              </Button>
            </footer>
          )}
          {canEdit && failed && (
            <div className={styles.toolbar}>
              {(!musicDisabled || ready("music")) && <Button
                variant={musicDisabled && silent ? "secondary" : "primary"}
                disabled={!canAct("retry")}
                onClick={() => action({ kind: "retry", stage: step })}
              >
                {deliveryFailure ? "重新核验成片" : musicDisabled ? "重试配乐" : run.status === "NEEDS_ATTENTION" ? "确认重新尝试本阶段" : "重试失败阶段"}
              </Button>}
              {step === "music" && silent && (
                <Button variant={musicDisabled ? "primary" : "secondary"} disabled={!canAct("keep_silent")} onClick={() => action({ kind: "keep_silent" })}>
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
