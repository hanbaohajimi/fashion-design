"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { runwayRequiredAbilities } from "@fashion/shared";
import type {
  RunwayCapabilities,
  RunwayRunView,
  RunwayShowView,
  RunwayShowDirectoryItem,
  StudioSummary,
} from "@fashion/shared";
import {
  Menu,
  Button,
  EmptyState,
  Notice,
  Select,
  Skeleton,
} from "../../components/ui";
import { StudioPageHeader } from "../studio/StudioPageHeader";
import { useDraftScope } from "../../components/drafts/use-persistent-draft";
import { userFacingError } from "../../components/user-facing-error";
import { StudioApiError } from "../studio/studio-api";
import type { StudioPanelProps } from "../studio/use-studio-form";
import {
  archiveRunway,
  fetchRunwayCapabilities,
  fetchRunwayRun,
  fetchRunwayShow,
  fetchRunwayDirectory,
  startRunway,
  watchRunway,
} from "./runway-api";
import { RunwayDraftEditor } from "./RunwayDraftEditor";
import { RunwayRunPanel } from "./RunwayRunPanel";
import { RunwayInputSnapshot } from "./RunwayInputSnapshot";
import { RunwayShowDirectory } from "./RunwayShowDirectory";
import { matchesRunwayStart, runwayStartReceipts, type RunwayStartIntent } from "./runway-start-receipts";
import { RUNWAY_NEW_SHOW_WITH_MUSIC, RUNWAY_STATUS_LABELS, type RunwayReferenceKind, type RunwayReferencePicker } from "./runway-ui";
import styles from "./runway.module.css";

const PROGRESS_FALLBACK_INTERVAL_MS = 3_000;
const PROGRESS_REVIEW_CHECK_INTERVAL_MS = 15_000;
const PROGRESS_READ_TIMEOUT_MS = 20_000;

function isUnfinished(run: RunwayRunView) {
  return run.status === "QUEUED" || run.status === "RUNNING" || run.status === "WAITING_INPUT";
}

function withRun(show: RunwayShowView | undefined, next: RunwayRunView) {
  if (!show || show.id !== next.showId || show.projectId !== next.projectId) return show;
  const known = show.runs.find(item => item.id === next.id);
  if (known && known.version > next.version) return show;
  return { ...show, runs: known ? show.runs.map(item => item.id === next.id ? next : item) : [next, ...show.runs] };
}

type RunwayWorkspaceProps = StudioPanelProps & {
    readonly data: StudioSummary;
    readonly initialShowId?: string | undefined;
    readonly initialRunId?: string | undefined;
    readonly initialNew?: boolean;
    readonly onPickReference?: RunwayReferencePicker | undefined;
    readonly onPickFromCanvas?: (kind: RunwayReferenceKind, showId: string | null, runId: string | null) => Promise<void>;
    readonly requestedReference?: RunwayReferenceKind | undefined;
    readonly onReferenceRequested?: (() => void) | undefined;
    readonly embedded?: boolean;
    readonly active?: boolean;
  };

export function RunwayWorkspace(props: RunwayWorkspaceProps) {
  const accountId = useDraftScope()?.accountId;
  return <RunwayProject key={JSON.stringify([accountId, props.projectId])} {...props} accountId={accountId} />;
}
function RunwayProject(props: RunwayWorkspaceProps & { accountId: string | undefined }) {
  const [capabilities, setCapabilities] = useState<RunwayCapabilities | null>(
    null,
  );
  const active = props.active ?? true;
  const [shows, setShows] = useState<RunwayShowDirectoryItem[]>([]);
  const [selected, setSelected] = useState<RunwayShowView | undefined>();
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const routeKey = JSON.stringify([props.initialShowId, props.initialRunId, props.initialNew]);
  const suspended = useRef<{ routeKey: string; showId?: string; runId?: string; draftOpen: boolean } | null>(null);
  const [run, setRun] = useState<RunwayRunView | null>(null);
  const [openRequestedDraft] = useState(Boolean(props.requestedReference));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selectionChanged, setSelectionChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draftOpen, setDraftOpen] = useState(!props.initialRunId);
  const [draftDirty, setDraftDirty] = useState(false);
  const [imageDirty, setImageDirty] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [connectionVersion, reconnect] = useState(0);
  const [receipts] = useState(() => runwayStartReceipts(props.accountId, props.projectId));
  const [pendingStart, setPendingStart] = useState<RunwayStartIntent | null>(null);
  const refreshFlights = useRef(new Map<string, { again: boolean; signal?: AbortSignal }>());
  const subscription = useRef<{ runId: string; lastEventId: string } | null>(null);
  const selectionEpoch = useRef(0);
  const actionFlight = useRef(false);
  const startedRunId = useRef<string | null>(null);
  const runHeading = useRef<HTMLHeadingElement>(null);
  const archiveRequest = useRef<{ signature: string; key: string } | null>(null);
  const mounted = useRef(true);
  const onDirty = props.onDirty;
  useEffect(() => {
    onDirty(draftDirty || imageDirty);
    return () => onDirty(false);
  }, [draftDirty, imageDirty, onDirty]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const selectedId = selected?.id;
  const runId = run?.id;
  const runStatus = run?.status;
  useLayoutEffect(() => {
    if (active && !draftOpen && runId && startedRunId.current === runId && runHeading.current) {
      startedRunId.current = null;
      runHeading.current.focus();
    }
  }, [active, draftOpen, runId]);
  const editable =
    props.canEdit &&
    Boolean(capabilities?.canEdit) &&
    Boolean(capabilities?.enabled);
  const updateUrl = useCallback(
    (showId: string | null, runId: string | null) => {
      if (!mounted.current || props.embedded) return;
      const url = new URL(window.location.href);
      url.searchParams.set("tab", "runway");
      if (showId) url.searchParams.set("showId", showId);
      else url.searchParams.delete("showId");
      if (runId) url.searchParams.set("runId", runId);
      else url.searchParams.delete("runId");
      url.searchParams.delete("assetId");
      window.history.replaceState(window.history.state, "", url);
    },
    [props.embedded],
  );
  const receiveRun = useCallback(
    (next: RunwayRunView) => {
      if (!mounted.current) return;
      if (next.projectId !== props.projectId || next.showId !== selectedId) {
        setError("制作记录与当前作品不一致，请重新读取。");
        setSelectionChanged(true);
        return;
      }
      setRun((current) =>
        current?.id === next.id && current.version > next.version
          ? current
          : next,
      );
      setSelected(show => withRun(show, next));
      updateUrl(next.showId, next.id);
    },
    [props.projectId, selectedId, updateUrl],
  );
  const openShow = useCallback((show?: RunwayShowView, requested?: RunwayRunView, openDraft = false) => {
    const intent = show && receipts.read(show.id);
    const recovered = intent && show?.runs.find(item => matchesRunwayStart(item, intent));
    if (show && recovered && intent) receipts.clear(show.id, intent);
    setPendingStart(recovered ? null : intent ?? null);
    const live = show?.runs.filter(item => item.modelSnapshot.mode === "live");
    const runToOpen = requested ?? recovered ?? live?.find(isUnfinished) ?? live?.[0] ?? show?.runs[0];
    setSelected(show);
    setRun(runToOpen ?? null);
    setError(null);
    setProgressError(null);
    setSelectionChanged(false);
    setDraftOpen(openDraft || !runToOpen);
    return runToOpen;
  }, [receipts]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const nextCapabilities = await fetchRunwayCapabilities(
          props.projectId,
          signal,
        );
        signal.throwIfAborted();
        setCapabilities(nextCapabilities);
        if (nextCapabilities.enabled) {
          const resume = suspended.current?.routeKey === routeKey ? suspended.current : null;
          const showId = resume ? resume.showId : props.initialShowId;
          const requestedId = resume ? resume.runId : props.initialRunId;
          const openingNew = resume ? !resume.showId : props.initialNew;
          const recent = fetchRunwayDirectory(props.projectId, { limit: 6 }, signal);
          let defaultShowId: string | undefined;
          if (showId || requestedId || openingNew) {
            // A bookmarked work can open independently of the menu's shortcuts.
            void recent.then(page => { if (!signal.aborted) setShows(page.items); }, () => undefined);
          } else {
            const page = await recent;
            signal.throwIfAborted();
            setShows(page.items);
            defaultShowId = page.items.find(item => !item.archived)?.id;
            if (!defaultShowId && page.nextCursor) {
              const activeShows = await fetchRunwayDirectory(props.projectId, { archived: "active", limit: 1 }, signal);
              signal.throwIfAborted();
              defaultShowId = activeShows.items[0]?.id;
            }
          }
          let requestedRun =
            requestedId && !showId
              ? await fetchRunwayRun(
                  props.projectId,
                  requestedId,
                  signal,
                )
              : undefined;
          if (requestedRun && (requestedRun.projectId !== props.projectId || requestedRun.id !== requestedId))
            throw new Error("该制作记录不属于当前项目");
          const wantedShowId =
            showId ??
            requestedRun?.showId ??
            defaultShowId;
          if (wantedShowId) {
            const current = await fetchRunwayShow(
              props.projectId,
              wantedShowId,
              signal,
            );
            if (signal?.aborted) return;
            if (
              current.id !== wantedShowId ||
              current.projectId !== props.projectId
            )
              throw new Error("服装秀记录不属于当前项目");
            if (requestedId)
              requestedRun ??=
                current.runs.find((item) => item.id === requestedId) ??
                (await fetchRunwayRun(
                  props.projectId,
                  requestedId,
                  signal,
                ));
            if (
              requestedRun &&
              (requestedRun.id !== requestedId || requestedRun.showId !== current.id ||
                requestedRun.projectId !== props.projectId)
            )
              throw new Error(
                "请选择当前服装秀的制作记录。",
              );
            signal.throwIfAborted();
            const includedId = requestedRun?.id;
            const detail =
              requestedRun && !current.runs.some((item) => item.id === includedId)
                ? { ...current, runs: [...current.runs, requestedRun] }
                : current;
            openShow(detail, requestedRun, resume?.draftOpen ?? openRequestedDraft);
          } else {
            openShow();
          }
          suspended.current = null;
        }
        setLoadError(null);
      } catch (cause) {
        if (!signal.aborted) setLoadError(userFacingError(cause, "服装秀资料暂时无法读取，请重试。"));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [
      props.projectId,
      props.initialShowId,
      props.initialRunId,
      props.initialNew,
      openRequestedDraft,
      openShow,
      routeKey,
    ],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => { setLoading(true); void load(controller.signal); }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load, loadAttempt]);
  const applyCapabilities = useEffectEvent((next: RunwayCapabilities) => {
    if (next.enabled && !capabilities?.enabled) {
      setLoadAttempt(attempt => attempt + 1);
    } else {
      if (!next.enabled && capabilities?.enabled) {
        suspended.current = { routeKey, ...(selected ? { showId: selected.id } : {}), ...(runId ? { runId } : {}), draftOpen };
      }
      setCapabilities(next);
    }
  });
  useEffect(() => {
    if (!active || loading || loadError) return;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.hidden) return;
      const current = new AbortController();
      controller = current;
      try {
        const next = await fetchRunwayCapabilities(props.projectId, current.signal);
        if (!current.signal.aborted) applyCapabilities(next);
      } catch { /* The last verified capabilities remain on screen. */ }
      finally { if (!current.signal.aborted) timer = setTimeout(check, 15000); }
    };
    const visibility = () => {
      clearTimeout(timer); controller?.abort();
      if (!document.hidden) void check();
    };
    if (!document.hidden) timer = setTimeout(check, 15000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearTimeout(timer); controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [props.projectId, active, loading, loadError]);
  const refreshRun = useCallback(async (signal?: AbortSignal) => {
    if (!runId || signal?.aborted) return;
    const previous = refreshFlights.current.get(runId);
    if (previous && !previous.signal?.aborted) {
      previous.again = true;
      return;
    }
    const flight = { again: false, ...(signal ? { signal } : {}) };
    refreshFlights.current.set(runId, flight);
    const epoch = selectionEpoch.current;
    try {
      do {
        flight.again = false;
        const deadline = AbortSignal.timeout(PROGRESS_READ_TIMEOUT_MS);
        const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
        try {
          const next = await fetchRunwayRun(props.projectId, runId, requestSignal);
          if (!mounted.current || signal?.aborted) return;
          deadline.throwIfAborted();
          if (next.id !== runId || next.projectId !== props.projectId)
            throw new Error("该制作记录不属于当前项目");
          if (selectionEpoch.current === epoch) setProgressError(null);
          setRun((current) =>
            current?.id === next.id &&
            current.showId === next.showId &&
            current.version <= next.version
              ? next
              : current,
          );
          setSelected(show => withRun(show, next));
        } catch (cause) {
          if (!mounted.current || signal?.aborted || selectionEpoch.current !== epoch) return;
          // An event received during the failed request still needs its own refresh.
          if (!flight.again) {
            const message = cause instanceof Error ? cause.message : "进度暂时无法读取。";
            setProgressError(deadline.aborted ? "进度读取超时。" : message);
          }
        }
      } while (
        flight.again &&
        mounted.current &&
        !signal?.aborted &&
        selectionEpoch.current === epoch
      );
    } finally {
      if (refreshFlights.current.get(runId) === flight) refreshFlights.current.delete(runId);
    }
  }, [props.projectId, runId]);
  const watching = Boolean(capabilities?.enabled && runStatus && ["QUEUED", "RUNNING", "WAITING_INPUT"].includes(runStatus));
  const progressCheckDelay = useEffectEvent(() =>
    runStatus === "WAITING_INPUT" ? PROGRESS_REVIEW_CHECK_INTERVAL_MS : PROGRESS_FALLBACK_INTERVAL_MS,
  );
  useEffect(() => {
    if (!active || !runId || !watching) return;
    let controller: AbortController | undefined;
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    const disconnect = () => {
      clearTimeout(checkTimer);
      controller?.abort();
    };
    const connect = () => {
      disconnect();
      if (document.hidden) return;
      const resuming = subscription.current?.runId === runId;
      if (!resuming || !subscription.current) subscription.current = { runId, lastEventId: "" };
      controller = new AbortController();
      const { signal } = controller;
      let lastReadAt = Date.now();
      const scheduleCheck = () => {
        clearTimeout(checkTimer);
        checkTimer = setTimeout(() => {
          if (signal.aborted) return;
          if (Date.now() - lastReadAt >= progressCheckDelay() && !refreshFlights.current.has(runId)) {
            syncProgress();
          } else {
            scheduleCheck();
          }
        }, PROGRESS_FALLBACK_INTERVAL_MS);
      };
      const syncProgress = () => {
        if (signal.aborted) return;
        lastReadAt = Date.now();
        scheduleCheck();
        void refreshRun(signal);
      };
      if (resuming) syncProgress();
      else scheduleCheck();
      void watchRunway(props.projectId, runId, signal, syncProgress, () => {
        if (!signal.aborted) setProgressError("进度连接中断，正在重新连接。");
      }, subscription.current);
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    return () => {
      disconnect();
      document.removeEventListener("visibilitychange", connect);
    };
  }, [props.projectId, runId, watching, refreshRun, active, connectionVersion]);
  const selectShow = async (id?: string, signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted || !(await props.beforeChange()) || signal?.aborted || !mounted.current) return false;
    const epoch = ++selectionEpoch.current;
    setBusy(Boolean(id));
    try {
      const detail = id
        ? await fetchRunwayShow(props.projectId, id, signal)
        : undefined;
      if (!mounted.current || signal?.aborted || epoch !== selectionEpoch.current) return false;
      if (
        detail &&
        (detail.id !== id || detail.projectId !== props.projectId)
      )
        throw new Error("服装秀记录不属于当前项目");
      props.onDirty(false);
      setDraftDirty(false);
      setImageDirty(false);
      setProgressError(null);
      if (detail) rememberShow(detail);
      const latest = openShow(detail);
      if (loadError) setDirectoryOpen(false);
      setLoadError(null);
      setError(null);
      setSelectionChanged(false);
      updateUrl(detail?.id ?? null, latest?.id ?? null);
      return true;
    } catch (cause) {
      if (!mounted.current || signal?.aborted || epoch !== selectionEpoch.current) return false;
      if (signal) throw cause;
      setError(userFacingError(cause, "无法切换服装秀，请重试。"));
      return false;
    } finally {
      if (mounted.current && epoch === selectionEpoch.current) setBusy(false);
    }
  };
  function rememberShow({ id, title, archived, updatedAt }: RunwayShowDirectoryItem) {
    setShows(current => [{ id, title, archived, updatedAt }, ...current.filter(item => item.id !== id)].slice(0, 6));
  }
  const onSavedShow = (show: RunwayShowView) => {
    rememberShow(show);
    setSelected(show);
    setPendingStart(receipts.read(show.id));
    setError(null);
    updateUrl(show.id, run?.id ?? null);
  };
  const start = async () => {
    if (!selected || actionFlight.current) return;
    const epoch = selectionEpoch.current;
    if (!(await props.beforeChange()) || actionFlight.current || !mounted.current || epoch !== selectionEpoch.current) return;
    actionFlight.current = true;
    setDraftDirty(false);
    setImageDirty(false);
    setBusy(true);
    setError(null);
    const intent = receipts.begin(selected.id, selected.version);
    setPendingStart(intent);
    try {
      const next = await startRunway(
        props.projectId,
        { id: selected.id, version: intent.expectedVersion },
        intent.requestKey,
      );
      if (next.showId !== selected.id || next.projectId !== props.projectId ||
          (next.modelSnapshot.startRequest !== undefined && !matchesRunwayStart(next, intent))) {
        throw new Error("制作回执与当前请求不一致，请重新核对。");
      }
      receipts.clear(selected.id, intent);
      if (!mounted.current || epoch !== selectionEpoch.current) return;
      setPendingStart(null);
      startedRunId.current = next.id;
      receiveRun(next);
      setDraftOpen(false);
    } catch (cause) {
      if (!mounted.current || epoch !== selectionEpoch.current) return;
      if (cause instanceof StudioApiError && [400, 403, 404, 409, 422].includes(cause.status)) {
        receipts.clear(selected.id, intent);
        setPendingStart(null);
        setSelectionChanged(cause.status === 409);
      }
      setError(userFacingError(cause, "开始制作的回执尚未收到，请确认原请求。"));
    } finally {
      actionFlight.current = false;
      if (mounted.current && epoch === selectionEpoch.current) setBusy(false);
    }
  };
  const directory = directoryOpen && capabilities?.enabled && <RunwayShowDirectory projectId={props.projectId}
    selectedId={loadError ? null : selectedId ?? null} onSelect={selectShow} onClose={() => setDirectoryOpen(false)} />;
  if (loading)
    return (
      <div className={styles.shell}>
        <Skeleton className={styles.loading} />
      </div>
    );
  if (loadError || !capabilities)
    return (
      <div className={styles.shell}>
        <Notice tone="error" action={
          <div className={styles.toolbar}>
            <Button onClick={() => { setLoading(true); setLoadAttempt(value => value + 1); }}>重新加载</Button>
            {capabilities?.enabled && <Button data-guide="runway-show-menu" aria-haspopup="dialog" onClick={() => setDirectoryOpen(true)}>打开作品目录</Button>}
          </div>
        }>{loadError ?? "服装秀暂时无法打开"}</Notice>
        {directory}
      </div>
    );
  if (!capabilities.enabled)
    return (
      <div className={styles.shell}>
        <div className={styles.availability}>
          <EmptyState title="服装秀尚未启用" />
        </div>
      </div>
    );
  const title = selected?.title ?? (editable ? "新建服装秀" : "服装秀");
  const showDraft = !run || draftOpen;
  const unfinished = selected?.runs.find(isUnfinished);
  const recentShows = shows.filter(item => item.id !== selectedId).slice(0, 4);
  const canArchive = editable && selected && (selected.archived || !unfinished);
  const canEditDraft = editable && selected && run && !selected.archived &&
    (run.modelSnapshot.mode !== "live" || ["SUCCEEDED", "CANCELED", "FAILED", "NEEDS_ATTENTION"].includes(run.status));
  const canProduce = capabilities.mode === "live" && capabilities.workerOnline;
  const missingAbility = runwayRequiredAbilities("start", selected?.draft.withMusic ?? RUNWAY_NEW_SHOW_WITH_MUSIC)
    .find(ability => capabilities.capabilities[ability] !== true);
  const startReady = canProduce && !missingAbility;
  const switchRun = async (id: string) => {
    const next = selected?.runs.find((item) => item.id === id);
    if (!next || !(await props.beforeChange())) return;
    selectionEpoch.current += 1;
    setDraftDirty(false);
    setImageDirty(false);
    setDraftOpen(false);
    setProgressError(null);
    receiveRun(next);
  };
  const archive = async () => {
    const epoch = selectionEpoch.current;
    if (!selected || !(await props.beforeChange()) || !mounted.current || epoch !== selectionEpoch.current || actionFlight.current) return;
    actionFlight.current = true;
    setBusy(true);
    const signature = JSON.stringify([selected.id, selected.version, !selected.archived]);
    if (archiveRequest.current?.signature !== signature) archiveRequest.current = { signature, key: crypto.randomUUID() };
    try {
      const saved = await archiveRunway(props.projectId, selected, archiveRequest.current.key);
      if (!mounted.current || epoch !== selectionEpoch.current) return;
      archiveRequest.current = null;
      setSelectionChanged(false);
      onSavedShow(saved);
    } catch (cause) {
      if (mounted.current && epoch === selectionEpoch.current) {
        setSelectionChanged(cause instanceof StudioApiError && cause.status === 409);
        setError(userFacingError(cause, "归档状态暂未确认，请重试。"));
      }
    } finally {
      actionFlight.current = false;
      if (mounted.current && epoch === selectionEpoch.current) setBusy(false);
    }
  };
  const generationNotice = editable &&
    (showDraft || (run && ["RUNNING", "QUEUED", "WAITING_INPUT", "FAILED", "NEEDS_ATTENTION"].includes(run.status))) &&
    (!canProduce || (showDraft && !startReady)) && (
      <Notice tone="warning">
        {capabilities.mode !== "live" ? showDraft ? "真实生成尚未启用，可以先保存需求。" : "真实生成尚未启用，仍可查看已有成果。"
          : !capabilities.workerOnline ? "制作服务暂时离线，请稍后再试。"
            : missingAbility === "music" ? "配乐服务暂不可用，可以先保存需求。"
            : "当前需求所需的生成服务暂不可用，可以先保存需求。"}
      </Notice>
    );
  return (
    <div className={styles.shell}>
      <StudioPageHeader title={title}
        status={showDraft && generationNotice ? <div className={styles.draftNotice}>{generationNotice}</div> : null}
        titleControl={recentShows.length > 0 || canArchive ? (
        <Menu label="服装秀菜单" align="start" disabled={busy} className={styles.showMenu}
          trigger={<h2>{title}<span aria-hidden="true" className={styles.caret} /></h2>}>
          {recentShows.map(item => <Button key={item.id} onClick={() => void selectShow(item.id)}>
            {item.title}{item.archived ? "（已归档）" : ""}
          </Button>)}
          {canArchive && <Button onClick={() => void archive()}>{selected.archived ? "恢复服装秀" : "归档服装秀"}</Button>}
        </Menu>) : undefined}
        actions={<>
          {(shows.length > 0 || selected || props.initialNew) &&
            <Button size="small" data-guide="runway-show-menu" aria-haspopup="dialog" disabled={busy} onClick={() => setDirectoryOpen(true)}>全部服装秀</Button>}
          {editable && selected && <Button size="small" disabled={busy} onClick={() => void selectShow()}>新建服装秀</Button>}
          {run && showDraft && <Button size="small" disabled={busy}
            onClick={async () => { if (await props.beforeChange()) setDraftOpen(false); }}>返回本次制作</Button>}
        </>}
      />
      {directory}
      {!showDraft && generationNotice}
      {error && <Notice tone="error" onClose={() => setError(null)} action={selectionChanged && selected &&
        <Button onClick={() => void selectShow(selected.id)}>读取最新作品</Button>}>{error}</Notice>}
      {pendingStart && busy && <Notice tone="info">正在确认制作请求…</Notice>}
      {pendingStart && !busy && <Notice tone="warning" action={editable && selected && !selected.archived &&
        <Button onClick={() => void start()}>确认原制作请求</Button>}>
        第 {pendingStart.expectedVersion} 版需求的制作回执待确认。若上次未受理，确认后将按该版需求开始制作。
      </Notice>}
      {progressError && run && !showDraft && <Notice tone="warning" action={<Button onClick={() => {
        if (watching) reconnect(value => value + 1);
        else void refreshRun();
      }}>重试连接</Button>}>{progressError}</Notice>}
      {selected?.archived && <Notice tone="info">该服装秀已归档。</Notice>}
      {!editable && !selected ? <EmptyState title="还没有服装秀作品" /> : showDraft ? (
        <RunwayDraftEditor key={`${selected?.id ?? "new"}:${selected?.version ?? 0}`} {...props} onDirty={setDraftDirty}
          canEdit={editable && !selected?.archived} busy={busy}
          production={{ ready: startReady, pending: Boolean(pendingStart),
            blockedByRun: run?.modelSnapshot.mode === "live" && (run.status === "RUNNING" || run.status === "QUEUED"),
            onStart: () => void start() }}
          existing={selected} onPickReference={props.onPickReference ?? (props.onPickFromCanvas
            ? (kind) => props.onPickFromCanvas?.(kind, selected?.id ?? null, run?.id ?? null) : undefined)}
          requestedReference={props.requestedReference} onReferenceRequested={props.onReferenceRequested} onSavedShow={onSavedShow} />
      ) : run && (
        <RunwayRunPanel key={run.id} projectId={props.projectId} run={run} capabilities={capabilities} headingRef={runHeading}
          canEdit={editable && !selected?.archived && !busy} onRun={receiveRun} onDirty={setImageDirty} onRefresh={() => void refreshRun()}
          actions={<>
            {unfinished && unfinished.id !== runId && <Button size="small" disabled={busy}
              onClick={() => void switchRun(unfinished.id)}>查看未结束的制作</Button>}
            {canEditDraft && <Button size="small" variant="ghost" disabled={busy}
              onClick={async () => { if (await props.beforeChange()) setDraftOpen(true); }}>编辑下一轮需求</Button>}
          </>}
          historyContent={<>
            {selected && selected.runs.length > 1 && <label className={styles.historySelect}>选择制作记录
              <Select searchable value={run.id} disabled={busy} onChange={(event) => void switchRun(event.target.value)}>
                {selected.runs.map((item, index) => <option key={item.id} value={item.id}>
                  第 {selected.runs.length - index} 次　{RUNWAY_STATUS_LABELS[item.status]}　{new Date(item.createdAt).toLocaleString("zh-CN")}
                  {item.modelSnapshot.mode === "mock" ? "（历史模拟）" : ""}
                </option>)}
              </Select>
            </label>}
            <RunwayInputSnapshot run={run} data={props.data} />
          </>} />
      )}
    </div>
  );
}
