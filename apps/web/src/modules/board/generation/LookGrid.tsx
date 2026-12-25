"use client";

import { useEffect, useRef, useState } from "react";
import {
  Button,
  EmptyState,
  Field,
  ImagePreview,
  Input,
  Notice,
  Select,
} from "../../../components/ui";

import { createCollectionLook } from "./collection-api";
import { WorkspaceIcon } from "../workflow/WorkspaceIcon";
import { LookSimilarityRetry } from "./LookSimilarityRetry";
import type {
  CollectionLook,
  CollectionLookSummary,
  GarmentType,
  StandardGarmentType,
} from "./collection-types";
import { GARMENT_TYPE_OPTIONS } from "./collection-types";
import { fetchGenerationTask } from "./generation-api";
import { useSerialPolling } from "../../use-serial-polling";
import styles from "./collection-workbench.module.css";
import { captureAnalytics } from "../../../observability/analytics";
import { useAuth } from "../../auth/AuthProvider";
import { privateRequestSignal } from "../../auth/private-fetch";

const READ_TIMEOUT_MS = 20_000;
const READ_INTERVAL_MS = 2_000;
const TASK_UNAVAILABLE = "扩展款任务已受理，暂时无法同步结果。可以刷新原任务。";
const LOOK_NOT_SYNCED = "扩展款已生成，系列列表尚未同步。请刷新生成结果。";
const DEFAULT_GARMENT_TYPE: GarmentType = { code: "top", label: "上装" };

interface LookRequest { requestId: string; taskId?: string }
interface SavedLookRequest { key: string; request: LookRequest }

function restoreRequest(key: string): LookRequest | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<LookRequest> | null;
    if (typeof value?.requestId === "string" && value.requestId.trim() &&
      (value.taskId === undefined || (typeof value.taskId === "string" && value.taskId.trim()))) {
      return { requestId: value.requestId, ...(value.taskId ? { taskId: value.taskId } : {}) };
    }
  } catch { /* The current mount retains its retry key when storage is unavailable. */ }
  return null;
}

function restoreSelection(prefix: string, recentKey: string) {
  try {
    const last = sessionStorage.getItem(recentKey);
    const keys = [last, ...Object.keys(sessionStorage).reverse()];
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      let selection: unknown;
      try { selection = JSON.parse(key); } catch { continue; }
      if (!Array.isArray(selection) || selection.length !== 5) continue;
      const [, , , code, label] = selection as unknown[];
      if (typeof label !== "string" || !GARMENT_TYPE_OPTIONS.some(option => option.code === code)) continue;
      const garment = resolveGarmentType(code as StandardGarmentType, label);
      const request = restoreRequest(key);
      if (garment && request && garment.label === label) return { garment, key, request };
    }
  } catch { /* Invalid or unavailable storage leaves the normal default selection. */ }
  return null;
}

export function LookGrid({
  active = true,
  beforeGenerate,
  collectionId,
  consistency,
  sourceGarmentType,
  onRefresh,
  onAnalysisReceived,
  canEdit = true,
  onSubmitted,
  projectId,
}: {
  readonly active?: boolean;
  readonly beforeGenerate: () => Promise<void>;
  readonly collectionId: string;
  readonly consistency: CollectionLookSummary;
  readonly sourceGarmentType: GarmentType | null;
  readonly onRefresh: (signal?: AbortSignal, reportError?: boolean) => Promise<CollectionLookSummary>;
  readonly onAnalysisReceived?: ((look: CollectionLook) => void) | undefined;
  readonly canEdit?: boolean;
  readonly onSubmitted?: (() => void | Promise<void>) | undefined;
  readonly projectId?: string;
}) {
  const { session } = useAuth();
  const owner = session?.user.id;
  const scope = JSON.stringify(["collection-look", owner, collectionId]);
  const recentKey = `${scope}:recent`;
  const [restored] = useState(() => restoreSelection(scope.slice(0, -1) + ",", recentKey));
  const initialType = restored?.garment ?? sourceGarmentType ?? DEFAULT_GARMENT_TYPE;
  const [garmentCode, setGarmentCode] = useState<StandardGarmentType>(
    initialType.code,
  );
  const [customLabel, setCustomLabel] = useState(
    initialType.code === "custom" ? initialType.label : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const succeededWatch = useRef<string | null>(null);
  const requests = useRef(new Map<string, LookRequest>());
  const [saved, setSaved] = useState<SavedLookRequest | null>(restored);
  const [error, setError] = useState<string | null>(null);

  const garmentType = resolveGarmentType(garmentCode, customLabel);
  const extensionLooks = consistency.looks.filter(look => !look.isHero);
  const storageKey = JSON.stringify(["collection-look", owner, collectionId, garmentType?.code, garmentType?.label]);
  const pending = saved?.key === storageKey ? saved.request : null;
  const watchKey = JSON.stringify([storageKey, pending?.taskId]);

  useEffect(() => {
    const request = requests.current.get(storageKey) ?? restoreRequest(storageKey);
    setSaved(request ? { key: storageKey, request } : null);
    setError(null);
  }, [storageKey]);
  useEffect(() => () => {
    flight.current?.abort();
    flight.current = null;
  }, [scope]);
  const remember = (request: LookRequest | null) => {
    if (request) requests.current.set(storageKey, request);
    else requests.current.delete(storageKey);
    try {
      if (request) {
        sessionStorage.setItem(storageKey, JSON.stringify(request));
        sessionStorage.setItem(recentKey, storageKey);
      } else {
        sessionStorage.removeItem(storageKey);
        if (sessionStorage.getItem(recentKey) === storageKey) sessionStorage.removeItem(recentKey);
      }
    } catch { /* In-memory recovery still works. */ }
    setSaved(request ? { key: storageKey, request } : null);
  };

  const observation = useSerialPolling(watchKey, active && Boolean(pending?.taskId), READ_INTERVAL_MS, async (ownerSignal) => {
    if (!pending?.taskId) return;
    const lifetime = privateRequestSignal(ownerSignal);
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(READ_TIMEOUT_MS)]);
    if (succeededWatch.current !== watchKey) {
      let result;
      try {
        result = await fetchGenerationTask(pending.taskId, signal);
        signal.throwIfAborted();
        if (result.id !== pending.taskId || (projectId && result.request?.projectId && result.request.projectId !== projectId)) {
          throw new Error("生成任务回执不一致");
        }
      } catch {
        lifetime.throwIfAborted();
        throw new Error(TASK_UNAVAILABLE);
      }
      switch (result.status) {
        case "queued":
        case "running":
          return;
        case "canceled":
        case "failed":
        case "moderation_failed":
          remember(null);
          setError(result.error?.message ?? (result.status === "canceled" ? "扩展款生成已取消" : "扩展款生成失败"));
          return;
        case "succeeded":
          succeededWatch.current = watchKey;
          break;
        default:
          throw new Error(TASK_UNAVAILABLE);
      }
    }
    let looks;
    try {
      looks = (await onRefresh(signal, false)).looks;
      signal.throwIfAborted();
    } catch {
      lifetime.throwIfAborted();
      throw new Error(LOOK_NOT_SYNCED);
    }
    if (!looks.some((look) => look.slotKey === `manual-${pending.requestId}`)) throw new Error(LOOK_NOT_SYNCED);
    remember(null);
    captureAnalytics("collection_look_generated", {
      ...(garmentType ? { garment_type: garmentType.code } : {}),
      variation_axis: "garmentType",
    });
  });

  const tracking = active && Boolean(pending?.taskId) && !observation.error;
  const busy = submitting || tracking;

  const generate = async (): Promise<void> => {
    if (!active || flight.current || !garmentType) return;
    if (pending?.taskId) {
      observation.retry();
      return;
    }
    if (!canEdit) return;
    const controller = new AbortController();
    flight.current = controller;
    const signal = privateRequestSignal(controller.signal);
    const request: LookRequest = requests.current.get(storageKey) ?? restoreRequest(storageKey) ?? { requestId: crypto.randomUUID() };
    const slotKey = `manual-${request.requestId}`;
    if (request.taskId) {
      flight.current = null;
      setSaved({ key: storageKey, request });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await beforeGenerate();
      signal.throwIfAborted();
      remember(request);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
      const taskId = await createCollectionLook(collectionId, "garmentType", undefined, garmentType, slotKey, request.requestId, deadline);
      deadline.throwIfAborted();
      remember({ ...request, taskId });
      if (onSubmitted) void Promise.resolve().then(onSubmitted).catch(() => undefined);
    } catch (reason) {
      if (!signal.aborted) {
        const submissionError = reason instanceof TypeError ? "网络连接中断，请恢复连接后重试提交。"
          : reason instanceof Error ? reason.message : "扩展款提交失败，请重试";
        setError(reason instanceof DOMException && reason.name === "TimeoutError" ? "扩展款提交结果待确认，请重试原请求。" : submissionError);
      }
    } finally {
      controller.abort();
      if (flight.current === controller) {
        flight.current = null;
        setSubmitting(false);
      }
    }
  };

  return (
    <section className={styles.lookLab} aria-label="扩展款">
      <div className={styles.lookGenerator}>
        <Field label="服装类型">
          <Select
            disabled={busy}
            onChange={(event) =>
              setGarmentCode(event.target.value as StandardGarmentType)
            }
            value={garmentCode}
          >
            {GARMENT_TYPE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>

        {garmentCode === "custom" ? (
          <Field label="自定义类型">
            <Input
              disabled={busy}
              maxLength={64}
              onChange={(event) => setCustomLabel(event.target.value)}
              placeholder="输入服装类型"
              value={customLabel}
            />
          </Field>
        ) : null}

        <Button
          variant="primary"
          loading={busy}
          disabled={busy || !active || (!pending?.taskId && (!garmentType || !canEdit))}
          onClick={() => void generate()}
          type="button"
        >
          {!busy && !pending && <WorkspaceIcon name="enhance" />}
          {submitting ? "提交中" : tracking ? "生成中"
            : pending?.taskId ? "刷新生成结果" : pending ? "重试提交" : "生成"}
        </Button>
      </div>

      {error || observation.error ? <Notice tone="error">{error ?? observation.error}</Notice> : null}

      {extensionLooks.some(look => look.similarityScore !== null) && (
        <p className={styles.lookScoreHint}>每款显示最近一次分析中与其他已比对款式的最低参考相似度，范围为 −1 至 1。</p>
      )}
      <div className={styles.lookGrid}>
        {extensionLooks.length === 0 ? (
          <EmptyState
            illustration={<LookSketch />}
            title={pending?.taskId ? "扩展款任务已提交" : "还没有扩展款"}
          >
            {pending?.taskId ? "完成后，款式会显示在这里。"
              : canEdit ? "选择服装类型后点击“生成”，沿当前系列继续设计。"
                : "当前系列为只读。生成的扩展款会显示在这里。"}
          </EmptyState>
        ) : null}
        {extensionLooks.map((look) => (
            <article key={look.assetId}>
              <figure>
                <div className={styles.lookImage}>
                  <ImagePreview
                    alt={look.garmentType?.label ?? "生成的服装"}
                    src={look.thumbnailUrl ?? look.url}
                    onRetry={onRefresh}
                  />
                </div>
                <figcaption>
                  {look.garmentType?.label ?? "服装"}
                  <span className={styles.lookAnalysis} role="status">{lookAnalysisLabel(look)}</span>
                  {look.analysisStatus !== "ready" && look.similarityScore !== null && (
                    <span className={styles.lookAnalysis}>上次最低参考相似度 {formatSimilarity(look.similarityScore)}</span>
                  )}
                  {canEdit && onAnalysisReceived && look.analysisStatus === "failed" &&
                    look.analysisUpdatedAt && Number.isFinite(Date.parse(look.analysisUpdatedAt)) && (
                      <LookSimilarityRetry collectionId={collectionId}
                        assetId={look.assetId} expectedUpdatedAt={look.analysisUpdatedAt}
                        onRefresh={onRefresh} onReceived={onAnalysisReceived} />
                    )}
                </figcaption>
              </figure>
            </article>
          ))}
      </div>
    </section>
  );
}

function LookSketch() {
  return (
    <svg width="120" height="80" viewBox="0 0 120 80" fill="none" aria-hidden="true"
      stroke="var(--color-study-outline)" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round">
      <g transform="rotate(-13 34 44)">
        <rect x="12" y="16" width="44" height="54" rx="4" fill="var(--color-action-subtle)" />
        <path d="M32 26v34M22 32l5 5-4 16M19 57h15" strokeDasharray="3 3" />
      </g>
      <g transform="rotate(13 86 44)">
        <rect x="64" y="16" width="44" height="54" rx="4" fill="var(--color-welcome-lavender)" />
        <path d="M86 26v34M95 32l-4 5 6 16M89 57h12" strokeDasharray="3 3" />
      </g>
      <rect x="34" y="5" width="52" height="66" rx="4" fill="var(--color-paper)" />
      <path d="m54 20 2-3h8l2 3 8 4 5 24-5 1-4-14 1 20H49l1-20-4 14-5-1 5-24z"
        fill="var(--color-welcome-mist)" stroke="var(--color-action)" />
      <path d="m56 17 4 15 4-15m-10 3-1 6 3 1-2 3 6 7 6-7-2-3 3-1-1-6M60 32v23m-7-12 3-2m8 0 3 2" />
      <path d="M51 63h18" />
    </svg>
  );
}

function lookAnalysisLabel(look: CollectionLook): string {
  switch (look.analysisStatus) {
    case "pending": return "参考相似度待分析";
    case "running": return "正在计算参考相似度";
    case "failed": return "参考相似度分析失败，款图已保留";
    case "ready": return look.similarityScore === null
      ? "暂无可比较的参考相似度"
      : `最低参考相似度 ${formatSimilarity(look.similarityScore)}`;
  }
}

function formatSimilarity(score: number): string {
  return score.toFixed(2).replace("-", "−");
}

export function resolveGarmentType(
  code: StandardGarmentType,
  customLabel: string,
): GarmentType | null {
  if (code === "custom") {
    const label = customLabel.trim();
    return label ? { code, label } : null;
  }
  return GARMENT_TYPE_OPTIONS.find((option) => option.code === code) ?? null;
}
