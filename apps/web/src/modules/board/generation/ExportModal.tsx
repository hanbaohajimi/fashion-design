"use client";

import { STANDARD_EXPORT_MAX_EDGE } from "@fashion/shared";
import { Select } from "../../../components/ui";

import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { Dialog, DialogView } from "../../../components/ui";
import controls from "../../../components/ui.module.css";

import {
  createExport,
  downloadExport,
  ExportApiError,
  fetchExportCapabilities,
  fetchExportJob,
  invalidateExport,
  listExportJobs,
  type ExportCapabilities,
  type ExportAspect,
  type ExportFormat,
  type ExportJob,
  type ExportQuality,
  type ExportSource,
} from "./export-api";
import styles from "./generation.module.css";
import { captureAnalytics } from "../../../observability/analytics";
import { BoardProjectContext } from "../board-context";
import { useSerialPolling } from "../../use-serial-polling";
import { useCoutureMotion } from "../../../components/motion/use-couture-motion";
import { useAuth } from "../../auth/AuthProvider";
import { StatusMark, type StatusMarkState } from "../../../components/StatusMark";
import { userFacingError } from "../../../components/user-facing-error";
import { EXPORT_ASPECTS as ASPECT_OPTIONS, useExportBatch } from "./use-export-batch";

const POLL_INTERVAL_MS = 1_000;
const exportDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

function formattedExportDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? exportDate.format(date) : "";
}

function versionLabel(job?: ExportJob) {
  const version = job?.lookbookVersion;
  if (!version || typeof version.collectionName !== "string" || !version.collectionName.trim() ||
    !Number.isSafeInteger(version.lookCount) || version.lookCount < 0) return null;
  return `${version.collectionName} · ${version.lookCount} 款`;
}

function historyLabel(job: ExportJob, sourceType: ExportSource["type"]) {
  const description = sourceType === "collection" ? versionLabel(job) ?? job.fileName ?? "系列 PDF"
    : `${job.format.toUpperCase()} ${ASPECT_OPTIONS.find(option => option.value === job.aspect)?.label ?? ""}`.trim();
  return [description, formattedExportDate(job.createdAt)].filter(Boolean).join(" · ");
}
interface ExportModalProps {
  readonly open?: boolean;
  readonly onAfterClose?: () => void;
  readonly returnFocusSelector?: string;
  readonly embedded?: boolean;
  readonly onBack?: () => void;
  readonly onClose: () => void;
  readonly beforeCreate?: () => Promise<void>;
  readonly source: ExportSource;
}
interface SingleIntent { key: string; format: ExportFormat; quality: ExportQuality; aspect: ExportAspect }
function readIntent(storageKey: string): SingleIntent | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as SingleIntent | null;
    return saved && typeof saved.key === "string" && saved.key &&
      ["pdf", "jpg", "webp", "png"].includes(saved.format) && ["standard", "high"].includes(saved.quality) &&
      ASPECT_OPTIONS.some(option => option.value === saved.aspect) ? saved : null;
  } catch { return null; }
}
export function ExportModal(props: ExportModalProps) {
  const { session } = useAuth();
  const projectId = useContext(BoardProjectContext);
  const source = props.source;
  const scope = JSON.stringify([session?.user.id, projectId, source.type, source.type === "asset" ? source.assetId : source.collectionId]);
  return <ExportPanel key={scope} {...props} scope={scope} />;
}
function ExportPanel({ onClose, onAfterClose, returnFocusSelector, open = true, source, embedded = false, onBack, beforeCreate, scope }: ExportModalProps & { scope: string }) {
  const [capabilities, setCapabilities] = useState<ExportCapabilities | null>(
    null,
  );
  const batchSession = useExportBatch(scope, source);
  const { batch } = batchSession;
  const intentKey = `fashion:export-intent:${scope}`;
  const [pendingSingle, setPendingSingle] = useState(() => readIntent(intentKey));
  const [format, setFormat] = useState<ExportFormat>(
    batch?.format ?? pendingSingle?.format ?? (source.type === "collection" ? "pdf" : "png"),
  );
  const [quality, setQuality] = useState<ExportQuality>(batch?.quality ?? pendingSingle?.quality ?? "standard");
  const [aspect, setAspect] = useState<ExportAspect>(pendingSingle?.aspect ?? "original");
  const [job, setJob] = useState<ExportJob | null>(null);
  const downloadAnchor = useRef<HTMLDivElement>(null);
  const requestedJob = useRef<string | null>(null);
  const play = useCoutureMotion();
  useEffect(() => {
    if (job?.id === requestedJob.current && job?.status === "succeeded") {
      play("seal", { anchor: downloadAnchor.current, eventKey: `export:${job.id}` });
    }
  }, [job, play]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [recent, setRecent] = useState<ExportJob[]>([]);
  const projectId = useContext(BoardProjectContext);
  const [historyLoading, setHistoryLoading] = useState(Boolean(projectId));
  const sourceType = source.type;
  const sourceId = source.type === "asset" ? source.assetId : source.collectionId;
  // Only the request identity is local; task discovery and ownership remain server-side.
  const legacyRequestKey = `export-request:${sourceType}:${sourceId}:${format}:${quality}:${aspect}:none`;
  const freshRequest = useRef(false);
  const capturedJobs = useRef(new Set<string>());
  const isProcessing = job?.status === "queued" || job?.status === "running";

  const userSelected = useRef(Boolean(batch || pendingSingle));
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        setHistoryLoading(true);
        setHistoryError("");
        const { items } = await listExportJobs(projectId, sourceType, sourceId, signal);
        signal.throwIfAborted();
        setRecent(items);
        // Series can be edited after delivery. Keep completed PDFs in history and
        // resume an ongoing render, even if a newer delivery has already finished.
        const latest = sourceType === "collection"
          ? items.find(item => item.status === "queued" || item.status === "running")
          : items[0];
        if (latest && !userSelected.current) {
          const detail = await fetchExportJob(latest.id, signal);
          signal.throwIfAborted();
          if (!userSelected.current) {
            setJob(detail); setFormat(detail.format); setQuality(detail.quality); setAspect(detail.aspect ?? "original");
          }
        }
      } catch (cause) {
        if (!signal.aborted) setHistoryError(userFacingError(cause, "导出历史读取失败，请重试。"));
      } finally {
        if (!signal.aborted) setHistoryLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [projectId, sourceType, sourceId, historyAttempt]);

  const batchBusy = Boolean(batch?.items.some(item => item.sending));
  const historyRequest = useRef<AbortController | null>(null);
  const [historySelection, setHistorySelection] = useState<string | null>(null);
  useEffect(() => () => historyRequest.current?.abort(), []);
  const selectHistory = async (id: string) => {
    userSelected.current = true;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistorySelection(id);
    setError(null);
    try {
      const next = await fetchExportJob(id, controller.signal);
      controller.signal.throwIfAborted();
      setJob(next); setFormat(next.format); setQuality(next.quality); setAspect(next.aspect ?? "original");
    } catch (reason) {
      if (!controller.signal.aborted) {
        setJob(null);
        setError(userFacingError(reason, "导出记录读取失败，请重试。"));
      }
    } finally {
      if (historyRequest.current === controller) { historyRequest.current = null; setHistorySelection(null); }
    }
  };

  const loadCapabilities = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      setCapabilities(await fetchExportCapabilities());
    } catch (reason) {
      setError(userFacingError(reason, "导出权限读取失败，请重试。"));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    void fetchExportCapabilities().then(
      (result) => {
        if (!disposed) setCapabilities(result);
      },
      (reason: unknown) => {
        if (!disposed) {
          setError(userFacingError(reason, "导出权限读取失败，请重试。"));
        }
      },
    );
    return () => {
      disposed = true;
    };
  }, []);

  const statusSync = useSerialPolling(job?.id ?? "", isProcessing && !historySelection, POLL_INTERVAL_MS, async signal => {
    if (!job) return;
    const next = await fetchExportJob(job.id, signal);
    signal.throwIfAborted();
    setJob(current => current?.id === next.id ? next : current);
  });

  useEffect(() => {
    if (job?.status !== "succeeded" || job.id !== requestedJob.current || capturedJobs.current.has(job.id)) {
      return;
    }
    capturedJobs.current.add(job.id);
    captureAnalytics("export_completed", {
      format,
      aspect,
      quality,
      source_type: source.type,
    });
  }, [aspect, format, job, quality, source.type]);


  const post = useRef<AbortController | null>(null);
  useEffect(() => () => post.current?.abort(), []);
  function clearIntent() {
    setPendingSingle(null);
    try { sessionStorage.removeItem(intentKey); } catch { /* The in-memory copy is cleared. */ }
  }
  const submit = async (): Promise<void> => {
    if (post.current) return;
    const controller = new AbortController();
    post.current = controller;
    userSelected.current = true;
    setSubmitting(true);
    setError(null);
    let sent = false;
    try {
      if (!pendingSingle) await beforeCreate?.();
      controller.signal.throwIfAborted();
      let intent = pendingSingle;
      if (!intent) {
        let storedKey: string | null = null;
        try { if (!freshRequest.current) storedKey = sessionStorage.getItem(legacyRequestKey); } catch { /* storage may be disabled */ }
        intent = { key: storedKey ?? crypto.randomUUID(), format, quality, aspect };
        setPendingSingle(intent);
        freshRequest.current = false;
        try {
          sessionStorage.setItem(intentKey, JSON.stringify(intent));
          sessionStorage.removeItem(legacyRequestKey);
        } catch { /* The mounted panel still retains the request. */ }
      }
      sent = true;
      const next = await createExport(source, intent.format, intent.quality, intent.aspect, intent.key, controller.signal);
      controller.signal.throwIfAborted();
      clearIntent();
      requestedJob.current = next.id;
      setJob(next);
      setRecent((current) => [next, ...current.filter((item) => item.id !== next.id)]);
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof ExportApiError && reason.status && [400, 401, 403, 404, 409, 422].includes(reason.status)) {
          clearIntent();
          freshRequest.current = true;
        }
        setError(userFacingError(reason, sent ? "未收到导出提交回执，请重试确认。" : "系列资料尚待保存，请重试。"));
      }
    } finally {
      post.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  };

  // Expiry changes what can be delivered even if nothing else on the page rerenders.
  const expires = [job, ...(batch?.items.map(item => item.job) ?? [])].flatMap(item =>
    item?.status === "succeeded" && item.expiresAt ? [Date.parse(item.expiresAt)] : []).filter(Number.isFinite);
  const nextExpiry = expires.length ? Math.min(...expires) : null;
  const expire = (id: string, reason: ExportJob["error"] = null) => {
    setJob(current => current?.id === id ? invalidateExport(current, reason) : current);
    batchSession.expire(id, reason);
  };
  const expireDue = useEffectEvent(() => {
    for (const item of [job, ...(batch?.items.map(row => row.job) ?? [])]) {
      if (item?.status === "succeeded" && item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) expire(item.id);
    }
  });
  useEffect(() => {
    if (nextExpiry === null) return;
    const timer = window.setTimeout(expireDue, Math.max(0, nextExpiry - Date.now()) + 1);
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  const resetRequest = () => {
    clearIntent();
    freshRequest.current = true;
    userSelected.current = true;
    setJob(null);
    if (batch) {
      const confirmed = batch.items.flatMap(item => item.job ? [item.job] : []);
      setRecent(current => {
        const jobs = new Map(current.map(item => [item.id, item]));
        for (const item of confirmed) jobs.set(item.id, item);
        return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
      });
    }
    batchSession.clear();
    setError(null);
  };

  const settingsLocked = Boolean(job || batch || submitting || pendingSingle || historySelection);
  const selectedVersion = sourceType === "collection" && job && !historySelection
    ? versionLabel(job) ?? versionLabel(recent.find(item => item.id === job.id)) : null;
  const acceptedAt = job ? formattedExportDate(job.createdAt) : "";
  const awaitingHistory = !pendingSingle && historyLoading;
  let submitLabel = "开始导出";
  if (pendingSingle) submitLabel = "确认原导出";
  else if (sourceType === "collection" && historyError) submitLabel = "仍导出当前系列";
  else if (sourceType === "collection" && recent.length) submitLabel = "导出当前系列";
  const content = (
    <>
        <header>
          <div>
            <strong>
              {source.type === "collection" ? "系列 Lookbook" : "单图导出"}
            </strong>
          </div>
          {onBack ? <button onClick={onBack} type="button">返回工作区</button> : null}
          <button
            aria-label="关闭导出窗口"
            onClick={onClose}
            type="button"
          >
            关闭
          </button>
        </header>

        <div className={styles.exportLayout}>
          <figure>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              alt={source.type === "collection" ? "当前系列封面" : "导出 Look 预览"}
              src={source.previewUrl}
            />
            <figcaption>
              {source.type === "collection"
                ? (job || historySelection ? `当前系列 · ${source.name}` : source.name)
                : source.name || (aspect === "original" && !batch ? "原图比例" : "裁切前的原图")}
            </figcaption>
          </figure>

          <div className={styles.exportControls}>
            {!capabilities && !error ? (
              <div className={styles.exportLoading} role="status">
                <i />
                <span>正在读取导出规格…</span>
              </div>
            ) : capabilities ? (
              <>
                {source.type === "asset" && (batch || job) ? (
                  <dl className={styles.deliverySpecs} aria-label="交付规格">
                    <div><dt>导出格式</dt><dd>{format.toUpperCase()}</dd></div>
                    <div><dt>图像尺寸</dt><dd>{quality === "high" ? "原图高清" : "标准"}</dd></div>
                    <div><dt>画面比例</dt><dd>{batch ? "四种比例" : ASPECT_OPTIONS.find(option => option.value === aspect)?.label}</dd></div>
                  </dl>
                ) : <>
                <section>
                  <span>导出格式</span>
                  {source.type === "collection" ? <strong>PDF</strong> : (
                    <div className={styles.exportOptions}>
                    {(["png", "jpg", "webp", "pdf"] as const).map((option) => (
                      <button
                        aria-pressed={format === option}
                        disabled={settingsLocked}
                        key={option}
                        onClick={() => { userSelected.current = true; setFormat(option); }}
                        type="button"
                      >
                        {option.toUpperCase()}
                      </button>
                    ))}
                    </div>
                  )}
                </section>

                {source.type === "asset" ? (
                  <section>
                    <span>画面比例</span>
                    <div className={styles.exportOptions}>
                      {ASPECT_OPTIONS.map((option) => (
                        <button
                          aria-pressed={aspect === option.value}
                          disabled={settingsLocked}
                          key={option.value}
                          onClick={() => { userSelected.current = true; setAspect(option.value); }}
                          type="button"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <p className={styles.exportNote}>
                      固定比例会按画面内容裁切。选择原图比例可保留完整边界。
                    </p>
                  </section>
                ) : null}

                {source.type === "asset" ? (
                  <section>
                    <span>图像尺寸</span>
                    <div className={styles.exportOptions}>
                      <button
                        aria-pressed={quality === "standard"}
                        disabled={settingsLocked}
                        onClick={() => { userSelected.current = true; setQuality("standard"); }}
                        type="button"
                      >
                        标准
                      </button>
                      <button
                        aria-pressed={quality === "high"}
                        disabled={settingsLocked}
                        onClick={() => { userSelected.current = true; setQuality("high"); }}
                        type="button"
                      >
                        原图高清
                      </button>
                    </div>
                    <p className={styles.exportNote}>
                      {format === "pdf"
                        ? "PDF 适合打印和资料交付，使用当前比例与清晰度生成单页。"
                        : `标准导出的最长边不超过 ${STANDARD_EXPORT_MAX_EDGE} px。原图高清使用原图的最长边。`}
                    </p>
                  </section>
                ) : job && !historySelection ? (
                  <section aria-label="样册版本">
                    {selectedVersion ? <><span>受理版本</span><strong className={styles.lookbookVersion}>{selectedVersion}</strong></>
                      : <p className={styles.exportNote}>这条导出记录未提供版本摘要。</p>}
                    {acceptedAt && <p className={styles.exportNote}>
                      受理于 <time dateTime={job.createdAt}>{acceptedAt}</time>
                    </p>}
                  </section>
                ) : !historySelection ? (
                  <p className={styles.exportNote}>
                    PDF 收录已保存的系列名称、色板和款式图。
                  </p>
                ) : null}

                {source.type === "asset" && !settingsLocked ? (
                  <button
                    className={styles.exportBatchAction}
                    disabled={submitting || historyLoading}
                    onClick={() => { userSelected.current = true; batchSession.start(format, quality); }}
                    type="button"
                  >
                    批量导出四种比例
                  </button>
                ) : null}
                </>}

                <div className={styles.exportRetention}>
                  <span>临时交付</span>
                  <strong>{capabilities.downloadLinkHours} 小时</strong>
                  <p>文件到期自动清理；链接过期后可重新请求导出。</p>
                </div>
              </>
            ) : null}

            {error ? (
              <div className={styles.exportError} role="alert">
                <strong>导出暂时未完成</strong>
                <p>{error}</p>
                {!capabilities ? (
                  <button onClick={() => void loadCapabilities()} type="button">
                    重新读取
                  </button>
                ) : null}
              </div>
            ) : null}

            {batch ? <BatchProgress manager={batchSession} /> : job && !historySelection ? <ExportProgress job={job} /> : null}
            {isProcessing && <p>关闭窗口后任务会继续，可重新打开查看结果。</p>}
            {batchSession.awaitingConfirmation && <p>已受理的任务会在后台继续，可重新打开确认各项进度。</p>}
            {submitting && beforeCreate && !pendingSingle && <p role="status">正在确认系列资料，保存后提交导出。</p>}
            {historyError ? <p role="alert">{historyError}
              {sourceType === "collection" && !pendingSingle && !job && " 已有导出任务可能仍在后台处理。"}
              <button onClick={() => setHistoryAttempt(value => value + 1)} type="button">重试读取导出历史</button></p> : null}
            {pendingSingle && !submitting && <p role="status">上次导出尚未确认，可以沿用原参数和请求编号继续。</p>}
            {recent.length > (job ? 1 : 0) && !batch && !pendingSingle ? <label>最近导出<Select aria-label="最近导出" disabled={submitting}
              value={historySelection ?? job?.id ?? ""} onChange={(event) => void selectHistory(event.target.value)}>
              {!job && <option value="" disabled>选择导出记录</option>}
              {recent.map((item) => <option key={item.id} value={item.id}>{historyLabel(item, sourceType)}</option>)}
            </Select></label> : null}
            {isProcessing && statusSync.error ? <p role="status">进度暂时无法读取，任务将继续在后台处理。
              <button onClick={statusSync.retry} type="button">重试状态查询</button></p> : null}

            {!batch ? <div ref={downloadAnchor} className={styles.exportActions}>
              {historySelection ? <span role="status">正在读取导出记录…</span>
              : job?.status === "succeeded" ? (
                <ExportDownload key={job.id} job={job} onExpire={reason => expire(job.id, reason)} />
              ) : job && (job.retryAllowed || job.status === "expired" || job.status === "failed") ? (
                <button
                  onClick={() => {
                    resetRequest();
                    void submit();
                  }}
                  type="button"
                >
                  重新导出
                </button>
              ) : (
                <button
                  disabled={!capabilities || submitting || isProcessing || awaitingHistory}
                  onClick={() => void submit()}
                  type="button"
                >
                  {submitting
                    ? "正在排队…"
                    : isProcessing
                      ? "后台生成中…"
                      : submitLabel}
                </button>
              )}
            </div> : null}
            {sourceType === "collection" && !historySelection && (job?.status === "failed" || job?.status === "expired") &&
              <p className={styles.exportNote}>重新导出将使用当前系列已保存的资料。</p>}
            {batch && !batchSession.awaitingConfirmation ?
              <button disabled={batchBusy} onClick={resetRequest} type="button">新建导出</button> : null}
            {(pendingSingle || job && !isProcessing) && !historySelection ? <button disabled={submitting} onClick={resetRequest} type="button">新建导出</button> : null}
          </div>
        </div>
    </>
  );
  return embedded
    ? <div className={styles.exportEmbedded}><DialogView className={`${styles.exportModal} ${controls.controlSurface}`}>{content}</DialogView></div>
    : <Dialog open={open} label="导出成果" className={`${styles.exportModal} ${controls.controlSurface}`}
        returnFocusSelector={returnFocusSelector} onClose={onClose} onAfterClose={onAfterClose}>{content}</Dialog>;
}

const EXPORT_STATUS = {
    expired: "链接已过期",
    failed: "生成失败",
    queued: "等待处理",
    running: "正在生成文件",
    succeeded: "文件已就绪",
};
const EXPORT_MARK: Record<ExportJob["status"], StatusMarkState> = {
  queued: "pending", running: "running", succeeded: "done", failed: "failed", expired: "unconfirmed",
};
function exportStatus(job: ExportJob) {
  return job.status === "expired" && job.error?.code === "EXPORT_FILE_UNAVAILABLE" ? "交付文件已失效" : EXPORT_STATUS[job.status];
}
function BatchProgress({ manager }: { manager: ReturnType<typeof useExportBatch> }) {
  const batch = manager.batch;
  if (!batch) return null;
  const finished = batch.items.filter(({ job }) => job && ["succeeded", "failed", "expired"].includes(job.status));
  return <section className={styles.batchProgress} aria-label="批量导出进度" role="status">
    <header><strong>批量导出</strong><span>{finished.length} / {batch.items.length} 项已结束</span></header>
    <ul>{batch.items.map(item => {
      const job = item.job;
      let label = item.id ? "读取进度中" : "提交待确认";
      let mark: StatusMarkState = item.id ? "pending" : "unconfirmed";
      if (item.sending) { label = "正在提交"; mark = "running"; }
      else if (item.error) { label = item.id ? "进度待核实" : "提交待确认"; mark = "unconfirmed"; }
      else if (job) { label = exportStatus(job); mark = EXPORT_MARK[job.status]; }
      const detail = item.error || job?.error?.message;
      return <li key={item.aspect}>
        <span>{ASPECT_OPTIONS.find(option => option.value === item.aspect)?.label}</span>
        <strong><StatusMark decorative status={mark} />{label}</strong>
        {job?.status === "succeeded" ? (
          <ExportDownload key={job.id} job={job} onExpire={reason => manager.expire(job.id, reason)} />
        ) : item.id && item.error ? (
          <button type="button" onClick={manager.refresh}>刷新进度</button>
        ) : !item.id || job?.status === "failed" || job?.status === "expired" ? (
          <button disabled={item.sending} type="button" onClick={() => manager.retry(item.aspect)}>重试</button>
        ) : null}
        {detail && <small>{detail}</small>}
      </li>;
    })}</ul>
  </section>;
}
function ExportProgress({ job }: { readonly job: ExportJob }) {
  const status = exportStatus(job);
  return (
    <div
      className={styles.exportProgress}
      data-status={job.status}
      role="status"
    >
      <StatusMark decorative status={EXPORT_MARK[job.status]} />
      <div>
        <span>{status}</span>
        {job.status === "succeeded" && job.fileName && <strong>{job.fileName}</strong>}
        {job.status === "succeeded" && job.sizeBytes != null && <small>{formatBytes(job.sizeBytes)}</small>}
        {job.status === "failed" && job.error?.message && <strong>{job.error.message}</strong>}
        {job.status === "succeeded" && job.expiresAt ? (
          <small>
            有效至{" "}
            {new Intl.DateTimeFormat("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date(job.expiresAt))}
          </small>
        ) : null}
      </div>
    </div>
  );
}

function ExportDownload({ job, onExpire }: { job: ExportJob; onExpire: (reason: ExportJob["error"]) => void }) {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  const start = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setFeedback(""); setFailed(false);
    try {
      await downloadExport(job, controller.signal);
      controller.signal.throwIfAborted();
      setFeedback("已交给浏览器下载");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ExportApiError && ["EXPORT_EXPIRED", "EXPORT_FILE_UNAVAILABLE"].includes(cause.code)) {
        onExpire({ code: cause.code, message: cause.message });
      } else { setFailed(true); setFeedback(userFacingError(cause, "下载暂未开始，请重试。")); }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <div className={styles.exportDownload}>
    <button type="button" aria-disabled={busy} aria-busy={busy} onClick={() => void start()}>
      {busy ? "正在准备下载…" : failed ? "重试下载" : `下载 ${job.format.toUpperCase()}`}
    </button>
    {feedback && <small role={failed ? "alert" : "status"}>{feedback}</small>}
  </div>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / (1_024 * 1_024)).toFixed(1)} MB`;
}
