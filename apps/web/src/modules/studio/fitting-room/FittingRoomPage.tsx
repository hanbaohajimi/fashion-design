"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FittingIcon } from "./FittingIcon";
import styles from "./fitting-room.module.css";
import { Button, ChoiceSelect, EmptyState, Notice, Skeleton } from "../../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { ProjectApiError, fetchProject, fetchProjects, nextProjectPage } from "../../projects/projects-api";
import { readCreativeVisit, rememberCreativeVisit } from "../../projects/creative-memory";
import { useProjectEntry } from "../../projects/ProjectEntryProvider";
import { useGuardedRouter } from "../../use-guarded-router";
import { workspaceRoute } from "../../workspace-route";
import { FittingRoomWorkspace } from "./FittingRoomWorkspace";
import { fittingRoomHref, fittingRoomSource } from "./fitting-room-state";

const validProjectId = (id: string) => /^[a-zA-Z0-9-]{1,128}$/u.test(id);

export function FittingRoomPage() {
  const { session, error, refresh } = useAuth();
  if (!session && error) return <main className={styles.page}><div className={styles.pageState}>
    <Notice tone="error" action={<Button onClick={() => void refresh()}>重新验证</Button>}>{error}</Notice>
  </div></main>;
  if (!session) return <main className={styles.page}><div className={styles.pageState}><Skeleton label="正在打开试衣间" /></div></main>;
  return <ProjectFittingRoom accountId={session.user.id} key={session.user.id} />;
}

function ProjectFittingRoom({ accountId }: { accountId: string }) {
  const params = useSearchParams();
  const router = useGuardedRouter();
  const creation = useProjectEntry();
  const [remembered] = useState(() => readCreativeVisit(accountId)?.projectId ?? null);
  const [loadChoices, setLoadChoices] = useState(false);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const projects = useInfiniteQuery({
    queryKey: ["fitting-project-options", accountId],
    initialPageParam: 1 as number | string,
    queryFn: ({ pageParam, signal }) => fetchProjects(pageParam, "", "active", signal),
    getNextPageParam: (last, _pages, _lastParam, params) => {
      const next = nextProjectPage(last);
      return next !== undefined && !params.includes(next) ? next : undefined;
    },
    retry: false,
  });
  const catalog = new Map(projects.data?.pages.flatMap(page => page.items)
    .filter(item => !item.optimistic && !unavailable.includes(item.id) && validProjectId(item.id))
    .map(item => [item.id, item] as const));
  const requested = params.get("projectId");
  const origin = params.get("fromProjectId");
  const fromProjectId = origin ? workspaceRoute("/" + encodeURIComponent(origin)).projectId : null;
  const recent = remembered && validProjectId(remembered) && !unavailable.includes(remembered) ? remembered : null;
  const id = requested || recent || catalog.keys().next().value || "";
  const valid = validProjectId(id);
  const selected = useQuery({
    queryKey: ["fitting-project", accountId, id], enabled: valid, retry: false,
    queryFn: ({ signal }) => fetchProject(id, signal),
  });
  const accessLost = selected.error instanceof ProjectApiError && [403, 404].includes(selected.error.status);
  if (!requested && id && (accessLost || selected.data?.archived) && !unavailable.includes(id)) {
    setUnavailable([...unavailable, id]);
  }
  const project = accessLost || (!requested && selected.data?.archived) ? undefined : selected.data;
  const returnProjectId = fromProjectId ?? project?.id;
  if (project) catalog.set(project.id, project);
  const options = [...catalog.values()].map(item => ({ value: item.id, label: item.name }));
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = projects;
  // Keep the full catalog searchable when the selector is used. A delayed page
  // should never block opening an explicit, remembered or first available project.
  useEffect(() => {
    if ((loadChoices || !id) && hasNextPage && !isFetching && !isFetchNextPageError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [loadChoices, id, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  useEffect(() => {
    if (project) rememberCreativeVisit(accountId, project.id, "/" + encodeURIComponent(project.id));
  }, [accountId, project]);

  function closeSource() {
    if (!project) return;
    const location = new URL(window.location.href);
    if (location.pathname !== "/fitting-room" || location.searchParams.toString() !== params.toString()) return;
    window.history.replaceState(null, "", fittingRoomHref(project.id, { fromProjectId }));
  }

  return <main className={styles.page}>
    <header className={styles.header}>
      <h1 className={styles.screenReaderTitle}>试衣间</h1>
      <div className={styles.projectChoice}
        onFocusCapture={event => setLoadChoices(event.target instanceof HTMLInputElement)}
        onBlurCapture={() => setLoadChoices(false)}>
        <FittingIcon name="project" size={17} />
        <ChoiceSelect aria-label="试衣间项目" compact searchable value={catalog.has(id) ? id : ""} options={options}
          placeholder="选择项目" disabled={!options.length} onValueChange={value => void router.push(fittingRoomHref(value, { fromProjectId }))} />
      </div>
      <button type="button" className={styles.backButton} onClick={() => void router.push(returnProjectId ? "/" + encodeURIComponent(returnProjectId) : "/")}>
        <FittingIcon name="back" size={15} />{returnProjectId ? "返回画布" : "返回首页"}
      </button>
    </header>
    {project ? <FittingRoomWorkspace accountId={accountId} projectId={project.id}
      canEdit={!project.archived} initialSource={fittingRoomSource(params)} initialUsage={params.get("use") === "model" ? "model" : "garment"}
      onCloseSource={closeSource} /> : null}
    {!project || projects.isError ? <div className={styles.pageState}>
    {selected.isError ? <Notice tone="error" action={<Button onClick={() => void selected.refetch()}>重试</Button>}>无法打开所选项目。</Notice> : null}
    {id && !valid ? <Notice tone="error">项目地址无效，请选择一个可访问的项目。</Notice> : null}
    {!project && (valid ? selected.isPending : !id && (projects.isPending || hasNextPage && !isFetchNextPageError)) ? <Skeleton label="正在读取项目" /> : null}
    {projects.isError ? <Notice tone="error" action={<Button onClick={() => void (isFetchNextPageError ? fetchNextPage({ cancelRefetch: false }) : projects.refetch())}>重试项目列表</Button>}>
      {isFetchNextPageError ? "其余项目暂时无法读取，已载入的项目仍可选择。" : "项目列表读取失败。"}
    </Notice> : null}
    {!id && projects.isSuccess && !hasNextPage ? <div>
      <EmptyState title="在项目中开始试穿" action={
        <Button variant="primary" loading={creation.creating} onClick={() => void creation.create("fitting-room")}>新建项目</Button>
      } />
    </div> : null}
    </div> : null}
  </main>;
}
