"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { StudioSummary } from "@fashion/shared";
import { Badge, Button, EmptyState, Notice, Skeleton, SkeletonGroup } from "../../components/ui";
import { AppHeader } from "../../components/AppHeader";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import pageStyles from "../../components/workspace-page.module.css";
import { RevisionSaved } from "../../components/motion/RevisionSaved";
import { DraftScopeProvider } from "../../components/drafts/use-persistent-draft";
import { flushWorkspaceDrafts } from "../../components/drafts/draft-repository";
import { useAuth } from "../auth/AuthProvider";
import { fetchProject } from "../projects/projects-api";
import { useGuardedRouter } from "../use-guarded-router";
import { CollectionWorkbench } from "./CollectionWorkbench";
import { RunwayWorkspace } from "../runway/RunwayWorkspace";
import type { RunwayReferenceKind } from "../runway/runway-ui";
import { StudioHeaderContext } from "./StudioPageHeader";
import { StudioAssetNames } from "./studio-object-context";
import { fetchStudio } from "./studio-api";
import { isStudioTab, STUDIO_TABS, type StudioTab } from "./studio-navigation";
import { errorMessage, useStudioLeaveGuard } from "./studio-ui";
import styles from "./studio.module.css";

interface StudioWorkspaceProps {
  readonly projectId: string;
  readonly initialTab: StudioTab;
}

export function StudioWorkspace(props: StudioWorkspaceProps) {
  const { session } = useAuth();
  return <StudioWorkspaceContent key={`${props.projectId}:${session?.user.id ?? "anonymous"}`} {...props} />;
}

function StudioWorkspaceContent({ projectId, initialTab }: StudioWorkspaceProps) {
  const router = useGuardedRouter();
  const canvasRouter = useRouter();
  const { session } = useAuth();
  const query = useSearchParams();
  const requestedTab = query.get("tab") ?? undefined;
  const tab = isStudioTab(requestedTab) ? requestedTab : initialTab;
  const showId = query.get("showId") ?? undefined;
  const runId = query.get("runId") ?? undefined;

  const [data, setData] = useState<StudioSummary | null>(null);
  const [name, setName] = useState("设计项目");
  const [archived, setArchived] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [panelVersion, setPanelVersion] = useState(0);
  const request = useRef<AbortController | null>(null);
  const guard = useStudioLeaveGuard(dirty);

  const load = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    return Promise.all([fetchStudio(projectId, controller.signal), fetchProject(projectId)]).then(([studio, project]) => {
      if (controller.signal.aborted) return false;
      setData(studio);
      setName(project.name);
      setArchived(project.archived);
      setError(null);
      return true;
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
      return false;
    }).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);
  const reload = () => {
    setRefreshing(true);
    return load();
  };

  const refreshPanel = async () => {
    if (!(await guard.confirmLeave())) return;
    setDirty(false);
    if (await reload()) setPanelVersion(current => current + 1);
  };

  const canEdit = Boolean(data?.capabilities.edit) && !archived;
  const tabTitle = STUDIO_TABS.find(item => item.value === tab)?.label ?? "工作台";
  const editorProps = {
    projectId,
    canEdit,
    onDirty: setDirty,
    onSaved: reload,
    beforeChange: guard.confirmLeave,
  };
  const pickRunwayReference = async (kind: RunwayReferenceKind, show: string | null, run: string | null) => {
    await flushWorkspaceDrafts();
    const params = new URLSearchParams({ runwayPick: kind });
    if (show) params.set("showId", show);
    if (run) params.set("runId", run);
    canvasRouter.push(`/${encodeURIComponent(projectId)}?${params}`);
  };
  return (
    <StudioHeaderContext value={{ readOnly: Boolean(data) && !canEdit }}>
      <AppHeader current="studio" guideReady={!refreshing && Boolean(data) && !error} />
      <main data-studio-motion data-studio-page={tab} data-guide-page="studio"
        data-guide-ready={!refreshing && Boolean(data) && !error ? "true" : "false"} className={pageStyles.page}>
        <WorkspacePageHeader title={tabTitle} showDirectoryToggle
          context={<>
            <span className={styles.projectMenuName} title={name}>{name}</span>
            {data && !error && tab !== "runway" ? <Button variant="ghost" size="small" loading={refreshing} onClick={() => void refreshPanel()}>刷新资料</Button> : null}
            {data && !canEdit && tab !== "runway" ? <Badge>只读</Badge> : null}
          </>}
          actions={<Button data-guide="studio-navigation"
            onClick={() => void router.push(`/${encodeURIComponent(projectId)}`)}>返回画布</Button>}
        />
        <div>
          {error && data ? <Notice tone="error" action={<Button loading={refreshing} onClick={() => void refreshPanel()}>重新加载</Button>}>{error}</Notice> : null}
          {data ? (
            <StudioAssetNames data={data}>
              <div className={styles.body} key={`${tab}:${showId ?? ""}:${runId ?? ""}:${panelVersion}`}>
                {tab === "planning" ? (
                  <CollectionWorkbench {...editorProps} data={data} initialTab="planning" />
                ) : (
                  <DraftScopeProvider scope={{ accountId: session?.user.id ?? "", projectId, editor: "studio:runway" }}>
                    <RunwayWorkspace {...editorProps} data={data} initialShowId={showId}
                      initialRunId={runId} onPickFromCanvas={pickRunwayReference} />
                  </DraftScopeProvider>
                )}
              </div>
            </StudioAssetNames>
          ) : refreshing ? (
            <SkeletonGroup className={styles.section}>
              <Skeleton className={styles.skeleton} label="正在加载工作室资料" />
            </SkeletonGroup>
          ) : (
            <div className={pageStyles.surfaceState}>
              <EmptyState title="工作室暂时无法打开"
                action={<Button onClick={() => void reload()}>重新加载</Button>}>
                {error ? <span role="alert">{error}</span> : "检查网络和项目访问权限后重试。"}
              </EmptyState>
            </div>
          )}
        </div>
        {guard.dialog}
        <RevisionSaved />
      </main>
    </StudioHeaderContext>
  );
}
