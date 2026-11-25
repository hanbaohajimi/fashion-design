"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { StudioSummary } from "@fashion/shared";
import { Badge, Button, Dialog, Notice, Skeleton } from "../../../components/ui";
import { DraftScopeProvider } from "../../../components/drafts/use-persistent-draft";
import { flushWorkspaceDrafts } from "../../../components/drafts/draft-repository";
import { fetchStudio } from "../../studio/studio-api";
import { CollectionWorkbench } from "../../studio/CollectionWorkbench";
import { RunwayWorkspace } from "../../runway/RunwayWorkspace";
import type { RunwayReferenceKind, RunwayReferencePicker } from "../../runway/runway-ui";
import { StudioHeaderContext } from "../../studio/StudioPageHeader";
import { StudioAssetNames } from "../../studio/studio-object-context";
import type { CanvasProjectPanel } from "./canvas-project-functions";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import { useDraftSwitchDialog } from "../../../components/drafts/use-draft-switch-dialog";
import panel from "./canvas-panel.module.css";

export type RunwayEntry = {
  showId: string | null;
  runId: string | null;
  kind?: RunwayReferenceKind;
};

const titles: Record<CanvasProjectPanel, string> = {
  planning: "系列工作台",
  runway: "服装秀",
};

/** Opened forms stay mounted for this account/project, alongside the same canvas. */
export default function CanvasProjectWorkspace({
  accountId,
  projectId,
  projectName,
  activeTab,
  visitedTabs,
  canEdit,
  onClose,
  runwayEntry,
  pickRunwayReference,
  consumeRunwayReference,
  pickingRunwayReference,
}: {
  accountId: string;
  projectId: string;
  projectName: string;
  activeTab: CanvasProjectPanel | null;
  visitedTabs: readonly CanvasProjectPanel[];
  onClose: () => void;
  canEdit: boolean;
  runwayEntry?: RunwayEntry | null;
  pickRunwayReference: RunwayReferencePicker;
  consumeRunwayReference: () => void;
  pickingRunwayReference: boolean;
}) {
  return visitedTabs.map((tab) => (
    <ProjectPanel
      key={tab}
      accountId={accountId}
      projectId={projectId}
      projectName={projectName}
      tab={tab}
      open={activeTab === tab}
      onClose={onClose}
      canEdit={canEdit}
      runwayEntry={runwayEntry ?? null}
      pickRunwayReference={pickRunwayReference}
      consumeRunwayReference={consumeRunwayReference}
      pickingRunwayReference={tab === "runway" && pickingRunwayReference}
    />
  ));
}

function ProjectPanel({
  accountId,
  projectId,
  projectName,
  tab,
  open,
  onClose,
  canEdit,
  runwayEntry,
  pickRunwayReference,
  consumeRunwayReference,
  pickingRunwayReference,
}: {
  accountId: string;
  projectId: string;
  projectName: string;
  tab: CanvasProjectPanel;
  open: boolean;
  onClose: () => void;
  canEdit: boolean;
  runwayEntry: RunwayEntry | null;
  pickRunwayReference: RunwayReferencePicker;
  consumeRunwayReference: () => void;
  pickingRunwayReference: boolean;
}) {
  const [data, setData] = useState<StudioSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const recordChange = useDraftSwitchDialog();
  const dirty = useRef(false);
  const active = useRef(false);
  const closeFlight = useRef(false);
  const request = useRef<AbortController | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const scope = useMemo(
    () => ({
      accountId,
      projectId,
      editor: `studio:${tab}`,
    }),
    [accountId, projectId, tab],
  );
  const reload = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    return fetchStudio(projectId, controller.signal).then(
      next => {
        if (!active.current || controller.signal.aborted) return false;
        setData(next);
        setError(null);
        return true;
      },
      (cause: unknown) => {
        if (active.current && !controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "项目资料读取失败，请重试。");
        return false;
      },
    );
  }, [projectId]);
  useEffect(() => {
    active.current = true;
    void reload();
    return () => {
      active.current = false;
      request.current?.abort();
    };
  }, [reload]);
  useLayoutEffect(() => {
    if (!open) return;
    const top = scroll.current;
    const frame = requestAnimationFrame(() => {
      if (body.current) body.current.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (!open)
      body.current
        ?.querySelectorAll<HTMLMediaElement>("video,audio")
        .forEach((media) => media.pause());
  }, [open]);
  const close = async () => {
    if (closeFlight.current) return false;
    closeFlight.current = true;
    setClosing(true);
    setDraftError(null);
    scroll.current = body.current?.scrollTop ?? 0;
    body.current
      ?.querySelectorAll<HTMLMediaElement>("video,audio")
      .forEach((media) => media.pause());
    try {
      await flushWorkspaceDrafts();
      if (!active.current) return false;
      onClose();
      return true;
    } catch {
      if (active.current)
        setDraftError("草稿暂未写入本机，当前输入已保留。请重试返回画布。");
      return false;
    } finally {
      closeFlight.current = false;
      if (active.current) setClosing(false);
    }
  };
  const beforeChange = async () => {
    setDraftError(null);
    try {
      await flushWorkspaceDrafts();
    } catch {
      if (active.current)
        setDraftError("草稿暂未写入本机，当前输入已保留。请稍后重试切换资料。");
      return false;
    }
    return !dirty.current || recordChange.confirm();
  };
  const onDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const editable = canEdit && Boolean(data?.capabilities.edit);
  const props = {
    projectId,
    canEdit: editable,
    onDirty,
    onSaved: reload,
    beforeChange,
  };
  return (
    <Dialog
      open={open}
      keepMounted
      label={titles[tab]}
      className={panel.workbench}
      returnFocusSelector={pickingRunwayReference ? "[data-runway-picker]" : '[data-guide="workspace-functions"]'}
      onClose={() => void close()}
    >
      <section
        className={panel.frame}
        data-canvas-project-panel={tab}
        data-studio-motion={open ? "" : undefined}
      >
        <CanvasPanelHeader
          title={titles[tab]}
          context={projectName}
          closing={closing}
          onClose={() => void close()}
        >
          {data && !editable ? <Badge>只读</Badge> : null}
        </CanvasPanelHeader>
        <div ref={body} className={panel.body} data-canvas-project-scroll>
          {draftError ? <Notice tone="error">{draftError}</Notice> : null}
          {error ? (
            <Notice tone="error" action={<Button onClick={() => void reload()}>重新读取资料</Button>}>
              {error}
            </Notice>
          ) : null}
          {!data && !error ? <Skeleton className={panel.loading} label={`正在读取${titles[tab]}`} /> : null}
          {data ? (
            <DraftScopeProvider scope={scope}>
              <StudioHeaderContext
                value={{
                  readOnly: !data.capabilities.edit,
                  embedded: true,
                }}
              >
                <StudioAssetNames data={data}>
                  {tab === "planning" ? (
                    <CollectionWorkbench {...props} data={data} active={open && !closing} />
                  ) : (
                    <RunwayWorkspace
                      {...props}
                      data={data}
                      embedded
                      active={open && !closing}
                      initialShowId={runwayEntry?.showId ?? undefined}
                      initialRunId={runwayEntry?.runId ?? undefined}
                      initialNew={Boolean(runwayEntry && !runwayEntry.showId)}
                      requestedReference={open ? runwayEntry?.kind : undefined}
                      onReferenceRequested={consumeRunwayReference}
                      onPickReference={pickRunwayReference}
                    />
                  )}
                </StudioAssetNames>
              </StudioHeaderContext>
            </DraftScopeProvider>
          ) : null}
        </div>
      </section>
      {recordChange.dialog}
    </Dialog>
  );
}
