"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FittingIcon } from "./FittingIcon";
import styles from "./fitting-room.module.css";
import { Button, ChoiceSelect, EmptyState, Notice, Skeleton } from "../../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { ProjectApiError, fetchProject, fetchProjects } from "../../projects/projects-api";
import type { Project } from "../../projects/project-types";
import { readCreativeVisit, rememberCreativeVisit } from "../../projects/creative-memory";
import { useProjectEntry } from "../../projects/ProjectEntryProvider";
import { useGuardedRouter } from "../../use-guarded-router";
import { workspaceRoute } from "../../workspace-route";
import { FittingRoomWorkspace } from "./FittingRoomWorkspace";
import { fittingRoomHref, fittingRoomSource } from "./fitting-room-state";

async function projectOptions(signal: AbortSignal) {
  const items: Project[] = [];
  for (let pageNumber = 1; ; pageNumber++) {
    const batch = await fetchProjects(pageNumber, "", "active", signal);
    items.push(...batch.items.filter(project => !project.optimistic));
    if (!batch.hasMore) return items;
  }
}

export function FittingRoomPage() {
  const { session, loading } = useAuth();
  const router = useGuardedRouter();
  useEffect(() => { if (!loading && !session) void router.replace("/login"); }, [loading, session, router]);
  if (!session) return <main className={styles.page}><div className={styles.pageState}><Skeleton label="正在打开试衣间" /></div></main>;
  return <ProjectFittingRoom accountId={session.user.id} key={session.user.id} />;
}

function ProjectFittingRoom({ accountId }: { accountId: string }) {
  const params = useSearchParams();
  const router = useGuardedRouter();
  const creation = useProjectEntry();
  const [remembered] = useState(() => readCreativeVisit(accountId)?.projectId ?? null);
  const projects = useQuery({ queryKey: ["fitting-project-options", accountId], queryFn: ({ signal }) => projectOptions(signal) });
  const requested = params.get("projectId");
  const origin = params.get("fromProjectId");
  const fromProjectId = origin ? workspaceRoute("/" + encodeURIComponent(origin)).projectId : null;
  const id = requested ||
    (projects.data?.some(project => project.id === remembered) ? remembered : projects.data?.[0]?.id) || "";
  const valid = /^[a-zA-Z0-9-]{1,128}$/u.test(id);
  const selected = useQuery({
    queryKey: ["fitting-project", accountId, id, Boolean(requested)], enabled: valid, retry: false,
    queryFn: async () => {
      try {
        return await fetchProject(id);
      } catch (error) {
        const next = projects.data?.find(item => item.id !== id);
        if (requested || !next || !(error instanceof ProjectApiError) || ![403, 404].includes(error.status)) throw error;
        return fetchProject(next.id);
      }
    },
  });
  const project = selected.data;
  const returnProjectId = fromProjectId ?? project?.id;
  const options = (projects.data ?? []).map(item => ({ value: item.id, label: item.name }));
  if (project && !options.some(item => item.value === project.id)) options.unshift({ value: project.id, label: project.name });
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
      <div className={styles.projectChoice}><ChoiceSelect aria-label="试衣间项目" compact searchable value={project?.id ?? id} options={options}
        placeholder="选择项目" disabled={!options.length} onValueChange={value => void router.push(fittingRoomHref(value, { fromProjectId }))} /></div>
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
    {!project && (projects.isPending || valid && selected.isPending) ? <Skeleton label="正在读取项目" /> : null}
    {projects.isError ? <Notice tone="error" action={<Button onClick={() => void projects.refetch()}>重试</Button>}>项目列表读取失败。</Notice> : null}
    {!id && projects.isSuccess ? <div>
      <EmptyState title="在项目中开始试穿" action={
        <Button variant="primary" loading={creation.creating} onClick={() => void creation.create("fitting-room")}>新建项目</Button>
      } />
    </div> : null}
    </div> : null}
  </main>;
}
