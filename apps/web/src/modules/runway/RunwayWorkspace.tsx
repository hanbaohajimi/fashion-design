"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { runwayRequiredAbilities } from "@fashion/shared";
import type {
  RunwayCapabilities,
  RunwayRunView,
  RunwayShowView,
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
import type { StudioPanelProps } from "../studio/use-studio-form";
import {
  archiveRunway,
  fetchRunwayCapabilities,
  fetchRunwayRun,
  fetchRunwayShow,
  fetchRunwayShows,
  startRunway,
  watchRunway,
} from "./runway-api";
import { RunwayDraftEditor } from "./RunwayDraftEditor";
import { RunwayRunPanel } from "./RunwayRunPanel";
import { RunwayInputSnapshot } from "./RunwayInputSnapshot";
import { RUNWAY_STATUS_LABELS, type RunwayReferenceKind, type RunwayReferencePicker } from "./runway-ui";
import styles from "./runway.module.css";

export function RunwayWorkspace(
  props: StudioPanelProps & {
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
  },
) {
  const [capabilities, setCapabilities] = useState<RunwayCapabilities | null>(
    null,
  );
  const active = props.active ?? true;
  const [shows, setShows] = useState<RunwayShowView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    props.initialShowId ?? null,
  );
  const [run, setRun] = useState<RunwayRunView | null>(null);
  const [openRequestedDraft] = useState(Boolean(props.requestedReference));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftOpen, setDraftOpen] = useState(!props.initialRunId);
  const [draftDirty, setDraftDirty] = useState(false);
  const [imageDirty, setImageDirty] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [connectionVersion, reconnect] = useState(0);
  const packet = useRef<{ signature: string; key: string } | null>(null);
  const refreshFlights = useRef(new Map<string, boolean>());
  const selectionEpoch = useRef(0);
  const actionFlight = useRef(false);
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
  const selected = shows.find((show) => show.id === selectedId);
  const runId = run?.id;
  const runStatus = run?.status;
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
      setRun((current) =>
        current?.id === next.id && current.version > next.version
          ? current
          : next,
      );
      setSelectedId(next.showId);
      setShows((current) =>
        current.map((show) =>
          show.id === next.showId
            ? {
                ...show,
                runs: show.runs.some((item) => item.id === next.id)
                  ? show.runs.map((item) =>
                      item.id === next.id && item.version <= next.version
                        ? next
                        : item,
                    )
                  : [next, ...show.runs],
              }
            : show,
        ),
      );
      updateUrl(next.showId, next.id);
    },
    [updateUrl],
  );
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const nextCapabilities = await fetchRunwayCapabilities(
          props.projectId,
          signal,
        );
        if (signal?.aborted) return;
        setCapabilities(nextCapabilities);
        if (nextCapabilities.enabled) {
          const nextShows = await fetchRunwayShows(props.projectId, signal);
          if (signal?.aborted) return;
          setShows(nextShows);
          let requestedRun =
            props.initialRunId && !props.initialShowId
              ? await fetchRunwayRun(
                  props.projectId,
                  props.initialRunId,
                  signal,
                )
              : undefined;
          if (requestedRun && requestedRun.projectId !== props.projectId)
            throw new Error("该制作记录不属于当前项目");
          const wantedShowId =
            props.initialShowId ??
            requestedRun?.showId ??
            (props.initialNew
              ? undefined
              : nextShows.find((item) => !item.archived)?.id);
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
            setSelectedId(current.id);
            if (props.initialRunId)
              requestedRun ??=
                current.runs.find((item) => item.id === props.initialRunId) ??
                (await fetchRunwayRun(
                  props.projectId,
                  props.initialRunId,
                  signal,
                ));
            if (
              requestedRun &&
              (requestedRun.showId !== current.id ||
                requestedRun.projectId !== props.projectId)
            )
              throw new Error(
                "请选择当前服装秀的制作记录。",
              );
            const chosenRun = requestedRun ?? current.runs.find((item) => item.modelSnapshot.mode === "live") ?? current.runs[0];
            const detail =
              chosenRun &&
              !current.runs.some((item) => item.id === chosenRun.id)
                ? { ...current, runs: [...current.runs, chosenRun] }
                : current;
            setShows([
              detail,
              ...nextShows.filter((item) => item.id !== detail.id),
            ]);
            if (chosenRun) {
              setRun(chosenRun);
              setDraftOpen(openRequestedDraft);
            }
          }
        }
      } catch (cause) {
        if (!signal?.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : "服装秀暂时无法读取，请重试",
          );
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
    ],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void load(controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void fetchRunwayCapabilities(props.projectId, controller.signal).then(
        setCapabilities,
        () => undefined,
      );
    }, 15000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [props.projectId, active]);
  const refreshRun = useCallback(async () => {
    if (!runId) return;
    if (refreshFlights.current.has(runId)) {
      refreshFlights.current.set(runId, true);
      return;
    }
    refreshFlights.current.set(runId, false);
    const epoch = selectionEpoch.current;
    try {
      do {
        refreshFlights.current.set(runId, false);
        const next = await fetchRunwayRun(props.projectId, runId);
        if (!mounted.current) return;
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
        setShows((current) =>
          current.map((show) =>
            show.id === next.showId
              ? {
                  ...show,
                  runs: show.runs.map((item) =>
                    item.id === next.id && item.version <= next.version
                      ? next
                      : item,
                  ),
                }
              : show,
          ),
        );
      } while (
        refreshFlights.current.get(runId) &&
        mounted.current &&
        selectionEpoch.current === epoch
      );
    } catch (cause) {
      if (mounted.current && selectionEpoch.current === epoch)
        setProgressError(cause instanceof Error ? cause.message : "进度暂时无法读取。");
    } finally {
      refreshFlights.current.delete(runId);
    }
  }, [props.projectId, runId]);
  useEffect(() => {
    if (
      !active || !runId ||
      !runStatus ||
      !["QUEUED", "RUNNING", "WAITING_INPUT"].includes(runStatus)
    )
      return;
    const controller = new AbortController();
    void watchRunway(
      props.projectId,
      runId,
      controller.signal,
      () => void refreshRun(),
      () => { if (!controller.signal.aborted) setProgressError("进度连接中断，正在重新连接。"); },
    );
    return () => controller.abort();
  }, [props.projectId, runId, runStatus, refreshRun, active, connectionVersion]);
  const selectShow = async (show?: RunwayShowView) => {
    if (!(await props.beforeChange())) return;
    const epoch = ++selectionEpoch.current;
    setBusy(Boolean(show));
    try {
      const detail = show
        ? await fetchRunwayShow(props.projectId, show.id)
        : undefined;
      if (!mounted.current || epoch !== selectionEpoch.current) return;
      if (
        detail &&
        (detail.id !== show?.id || detail.projectId !== props.projectId)
      )
        throw new Error("服装秀记录不属于当前项目");
      props.onDirty(false);
      setDraftDirty(false);
      setImageDirty(false);
      setProgressError(null);
      if (detail)
        setShows((current) => [
          detail,
          ...current.filter((item) => item.id !== detail.id),
        ]);
      setSelectedId(detail?.id ?? null);
      const latest = detail?.runs.find((item) => item.modelSnapshot.mode === "live") ?? detail?.runs[0];
      setRun(latest ?? null);
      setDraftOpen(!latest);
      setError(null);
      updateUrl(detail?.id ?? null, latest?.id ?? null);
    } catch (cause) {
      if (epoch === selectionEpoch.current)
        setError(
          cause instanceof Error ? cause.message : "无法切换服装秀，请重试",
        );
    } finally {
      if (epoch === selectionEpoch.current) setBusy(false);
    }
  };
  const onSavedShow = (show: RunwayShowView) => {
    setShows((current) => [
      show,
      ...current.filter((item) => item.id !== show.id),
    ]);
    setSelectedId(show.id);
    setError(null);
    updateUrl(show.id, run?.id ?? null);
  };
  const start = async () => {
    if (!selected || !(await props.beforeChange()) || actionFlight.current)
      return;
    actionFlight.current = true;
    const epoch = selectionEpoch.current;
    setDraftDirty(false);
    setImageDirty(false);
    setBusy(true);
    setError(null);
    const signature = `${selected.id}:${selected.version}`;
    if (packet.current?.signature !== signature)
      packet.current = { signature, key: crypto.randomUUID() };
    try {
      const next = await startRunway(
        props.projectId,
        selected,
        packet.current.key,
      );
      if (!mounted.current || epoch !== selectionEpoch.current) return;
      receiveRun(next);
      setDraftOpen(false);
      packet.current = null;
    } catch (cause) {
      if (epoch === selectionEpoch.current)
        setError(
          cause instanceof Error ? cause.message : "开始制作失败，请重试",
        );
    } finally {
      actionFlight.current = false;
      setBusy(false);
    }
  };
  if (loading)
    return (
      <div className={styles.shell}>
        <Skeleton className={styles.loading} />
      </div>
    );
  if (!capabilities)
    return (
      <div className={styles.shell}>
        <Notice tone="error" action={<Button
          onClick={() => {
            setLoading(true);
            setError(null);
            void load();
          }}
        >
          重新加载
        </Button>}>{error ?? "服装秀暂时无法打开"}</Notice>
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
  const canProduce = capabilities.mode === "live" && capabilities.workerOnline;
  const startReady = canProduce && runwayRequiredAbilities("start", selected?.draft.withMusic ?? false)
    .every((ability) => capabilities.capabilities[ability] === true);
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
    if (!selected || !(await props.beforeChange())) return;
    setBusy(true);
    try {
      onSavedShow(await archiveRunway(props.projectId, selected, crypto.randomUUID()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "归档失败，请重试");
    } finally { setBusy(false); }
  };
  return (
    <div className={styles.shell}>
      <StudioPageHeader title={title} titleControl={shows.length > 0 && (editable || shows.length > 1) ? (
        <Menu label="服装秀菜单" align="start" disabled={busy} className={styles.showMenu}
          trigger={<h2>{title}<span aria-hidden="true" className={styles.caret} /></h2>}>
          {editable && selected && <Button onClick={() => void selectShow()}>新建服装秀</Button>}
          {shows.filter((item) => item.id !== selectedId).map((item) => <Button key={item.id} onClick={() => void selectShow(item)}>
            {item.title}{item.archived ? "（已归档）" : ""}
          </Button>)}
          {editable && selected && run && !showDraft && !selected.archived &&
            (run.modelSnapshot.mode !== "live" || ["SUCCEEDED", "CANCELED", "FAILED", "NEEDS_ATTENTION"].includes(run.status)) &&
            <Button onClick={async () => { if (await props.beforeChange()) setDraftOpen(true); }}>编辑制作需求</Button>}
          {editable && selected && (selected.archived || !run || !["QUEUED", "RUNNING", "WAITING_INPUT"].includes(run.status)) && <Button onClick={() => void archive()}>{selected.archived ? "恢复服装秀" : "归档服装秀"}</Button>}
        </Menu>) : undefined}
        actions={run && showDraft ? <Button onClick={async () => { if (await props.beforeChange()) setDraftOpen(false); }}>返回本次制作</Button> : undefined}
      />
      {editable && (showDraft || (run && ["RUNNING", "QUEUED", "WAITING_INPUT", "FAILED", "NEEDS_ATTENTION"].includes(run.status))) &&
        (!canProduce || (showDraft && !startReady)) && <Notice tone="warning">
          {capabilities.mode !== "live" ? "真实生成尚未启用，可以先保存需求。"
            : !capabilities.workerOnline ? "制作服务暂时离线，请稍后再试。"
              : "当前需求所需的生成服务暂不可用，可以先保存需求。"}
        </Notice>}
      {error && <Notice tone="error" onClose={() => setError(null)}>{error}</Notice>}
      {progressError && run && !showDraft && <Notice tone="warning" action={<Button onClick={() => {
        void refreshRun(); reconnect((value) => value + 1);
      }}>重试连接</Button>}>{progressError}</Notice>}
      {selected?.archived && <Notice tone="info">该服装秀已归档。</Notice>}
      {!editable && !selected ? <EmptyState title="还没有服装秀作品" /> : showDraft ? <>
        <RunwayDraftEditor key={`${selected?.id ?? "new"}:${selected?.version ?? 0}`} {...props} onDirty={setDraftDirty}
          canEdit={editable && !selected?.archived && !busy} musicAvailable={canProduce && capabilities.capabilities.music === true}
          existing={selected} onPickReference={props.onPickReference ?? (props.onPickFromCanvas
            ? (kind) => props.onPickFromCanvas?.(kind, selected?.id ?? null, run?.id ?? null) : undefined)}
          requestedReference={props.requestedReference} onReferenceRequested={props.onReferenceRequested} onSavedShow={onSavedShow} />
        {editable && selected && !selected.archived && !draftDirty && <div className={styles.productionActions}>
          <Button variant="primary" loading={busy} disabled={!startReady || (run?.modelSnapshot.mode === "live" && (run.status === "RUNNING" || run.status === "QUEUED"))}
            onClick={() => void start()}>开始制作服装秀</Button>
        </div>}
      </> : run && (
        <RunwayRunPanel key={run.id} projectId={props.projectId} run={run} capabilities={capabilities}
          canEdit={editable && !selected?.archived && !busy} onRun={receiveRun} onDirty={setImageDirty} onRefresh={() => void refreshRun()}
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
