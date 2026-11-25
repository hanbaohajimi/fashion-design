"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { markMotion } from "../../components/motion/events";
import { useArchiveOpening } from "../../components/motion/use-archive-opening";
import { AppHeader } from "../../components/AppHeader";
import { SearchField } from "../../components/SearchField";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import pageStyles from "../../components/workspace-page.module.css";
import { Button, Notice, Skeleton, SkeletonGroup } from "../../components/ui";
import { useSlidingIndicator } from "../../components/interactions/use-sliding-indicator";
import { notifyOperation } from "../../components/operation-notice";
import controls from "../../components/ui.module.css";
import { userFacingError } from "../../components/user-facing-error";
import { navigateAfterSave } from "../navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLibrarySearchInput } from "./use-search-query";
import { useProjectArchiveUndo } from "./project-archive-undo";
import { writeProjectIntake } from "./project-intake";
import { useProjectCopy } from "./use-project-copy";

import { useAuth } from "../auth/AuthProvider";
import { CreateProjectDialog } from "./CreateProjectDialog";
import { EmptyState } from "./EmptyState";
import { PageStatus } from "../../components/PageStatus";
import { ProjectGrid } from "./ProjectGrid";
import type { Project, ProjectStatusFilter } from "./project-types";
import { ProjectApiError } from "./projects-api";
import styles from "./projects.module.css";
import {
  useCreateProject,
  useDeleteProject,
  useProjects,
  useUpdateProject,
} from "./use-projects";

function errorMessage(error: unknown): string {
  return userFacingError(error, "操作失败，请稍后重试");
}

function replaceLibraryParam(key: "status" | "new", value: string) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  window.history.replaceState(null, "", url);
}

export function ProjectLibrary() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const openCreateFromNavigation = searchParams.get("new") === "1";
  const {
    error: authError,
    loading: authLoading,
    refresh: refreshAuth,
    session,
  } = useAuth();
  const urlSearch = (searchParams.get("q") ?? "").slice(0, 80);
  const projectStatus: ProjectStatusFilter = searchParams.get("status") === "archived" ? "archived" : "active";
  const [createOpen, setCreateOpen] = useState(false);
  const createDialogOpen = createOpen || openCreateFromNavigation;
  const navigatingToProject = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { copyProject, duplicatingProjectIds } = useProjectCopy(session?.user.id, setNotice);
  const removalFocus = useRef<{ id: string; next: HTMLElement | null } | null>(
    null,
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pageButton = useRef<HTMLButtonElement>(null);
  const keyboardPage = useRef<{ scope: string; trigger: HTMLElement; seen: Set<string> } | null>(null);
  const searchState = useLibrarySearchInput("q", urlSearch, 80);
  const { value: search, setValue: setSearch } = searchState;
  const deferredSearch = searchState.query;
  const indicator = useSlidingIndicator(projectStatus, true);
  const projectsQuery = useProjects(
    deferredSearch,
    projectStatus,
    Boolean(session),
  );
  const createMutation = useCreateProject();
  const updateMutation = useUpdateProject();
  const recordArchive = useProjectArchiveUndo((project) => updateMutation.mutateAsync({
    id: project.id, input: { archived: false }, source: project,
  }));
  const deleteMutation = useDeleteProject();
  const displayedData = projectsQuery.data ?? projectsQuery.previousList?.data;
  const projects = useMemo(() => {
    const unique = new Map<string, Project>();
    for (const page of displayedData?.pages ?? []) {
      for (const project of page.items) {
        if (!unique.has(project.id)) unique.set(project.id, project);
      }
    }
    return [...unique.values()];
  }, [displayedData]);
  const total = displayedData?.pages[0]?.total;
  const searching = searchState.pending || projectsQuery.isPlaceholderData;
  const previousList = projectsQuery.previousList;
  const resultKey = JSON.stringify([projectStatus, previousList?.search ?? deferredSearch]);
  const nextPageFailed = projectsQuery.isFetchNextPageError;
  const invalidPage = nextPageFailed && projectsQuery.error instanceof ProjectApiError && projectsQuery.error.status === 400;
  let countLabel = "";
  if (searching && displayedData) countLabel = "正在搜索，暂显示上次结果…";
  else if (previousList) countLabel = previousList.search ? `上次搜索“${previousList.search}”的结果` : "上次载入的项目";
  else if (total !== undefined) countLabel = `${total} 个${projectStatus === "archived" ? "归档项目" : "项目"}`;
  const motionRoot = useRef<HTMLElement>(null);
  const loadPage = (trigger: HTMLButtonElement, keyboard: boolean) => {
    keyboardPage.current = keyboard
      ? { scope: resultKey, trigger, seen: new Set(projects.map((item) => item.id)) }
      : null;
    void (invalidPage ? projectsQuery.refetch() : projectsQuery.fetchNextPage());
  };
  useEffect(() => {
    const pending = keyboardPage.current;
    if (!pending || projectsQuery.isFetching) return;
    keyboardPage.current = null;
    if (pending.scope !== resultKey ||
        (document.activeElement !== document.body && document.activeElement !== pending.trigger)) return;
    const added = projects.find((item) => !pending.seen.has(item.id));
    const link = added && motionRoot.current?.querySelector<HTMLAnchorElement>(
      `[data-project-id="${CSS.escape(added.id)}"] a[href]`,
    );
    (link || pageButton.current || searchInputRef.current)?.focus();
  }, [projects, resultKey, projectsQuery.isFetching]);
  useArchiveOpening(
    motionRoot,
    Boolean(session) && !authLoading && projectsQuery.isSuccess,
    false,
  );
  useEffect(() => {
    const pending = removalFocus.current;
    if (!pending || projects.some((item) => item.id === pending.id)) return;
    removalFocus.current = null;
    if (document.activeElement !== document.body) return;
    if (pending.next?.isConnected) pending.next.focus();
    else searchInputRef.current?.focus();
  }, [projects]);

  const prepareRemovalFocus = (project: Project) => {
    const cards = Array.from(
      motionRoot.current?.querySelectorAll<HTMLElement>("[data-project-id]") ??
        [],
    );
    const index = cards.findIndex(
      (card) => card.dataset.projectId === project.id,
    );
    const card = cards[index];
    if (!card) return;
    const active = document.activeElement;
    // 菜单挂在卡片外时，通过触发器的 aria-controls 保留焦点归属。
    const ownsFocus = card.contains(active) || Array.from(
      card.querySelectorAll<HTMLElement>("[aria-controls]"),
    ).some((trigger) => trigger.getAttribute("aria-controls")?.split(/\s+/).some(
      (id) => document.getElementById(id)?.contains(active),
    ));
    if (!ownsFocus) return;
    const next = cards[index + 1] ?? cards[index - 1];
    removalFocus.current = {
      id: project.id,
      next: next?.querySelector<HTMLElement>("summary,a[href]") ?? null,
    };
  };

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent): void => {
      const searchInput = searchInputRef.current;

      if (!searchInput || event.isComposing || event.defaultPrevented || document.querySelector("dialog:modal")) {
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }

      if (event.key === "Escape" && document.activeElement === searchInput) {
        if (search) {
          setSearch("");
        } else {
          searchInput.blur();
        }
      }
    };

    window.addEventListener("keydown", handleSearchShortcut);
    return () => window.removeEventListener("keydown", handleSearchShortcut);
  }, [search, setSearch]);

  const runCreate = async (
    name: string,
    idempotencyKey: string,
    prompt?: string,
  ): Promise<void> => {
    setNotice(null);
    const created = await createMutation.mutateAsync({
      idempotencyKey,
      name,
    });
    let intakeError: Error | undefined;
    navigatingToProject.current = await navigateAfterSave(() => {
      if (prompt) {
        try {
          writeProjectIntake(window.sessionStorage, created.id, prompt);
        } catch {
          intakeError = new Error("项目已创建。第一条消息暂存失败，请重试，或清空消息后进入画布。");
          throw intakeError;
        }
      }
      markMotion(`project:${created.id}`, "signature");
      router.push(`/${created.id}`);
    });
    if (intakeError) throw intakeError;
    if (!navigatingToProject.current) {
      throw new Error("项目已创建。请处理尚未保存的修改后重试进入。");
    }
  };

  const runRename = async (project: Project, name: string): Promise<void> => {
    setNotice(null);

    try {
      await updateMutation.mutateAsync({
        id: project.id,
        input: { name },
        source: project,
      });
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  };

  const runArchive = async (project: Project): Promise<void> => {
    setNotice(null);
    prepareRemovalFocus(project);

    try {
      const archived = await updateMutation.mutateAsync({
        id: project.id,
        input: { archived: true },
        source: project,
      });
      recordArchive(archived);
    } catch (error) {
      setNotice(errorMessage(error));
    }
  };

  const runRestore = async (project: Project): Promise<void> => {
    setNotice(null);
    prepareRemovalFocus(project);

    try {
      await updateMutation.mutateAsync({
        id: project.id,
        input: { archived: false },
        source: project,
      });
      notifyOperation({ id: `restore:${project.id}`, title: "项目已恢复" });
    } catch (error) {
      setNotice(errorMessage(error));
    }
  };

  const runDelete = async (project: Project): Promise<void> => {
    setNotice(null);
    prepareRemovalFocus(project);

    try {
      await deleteMutation.mutateAsync(project.id);
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  };

  const closeCreate = (): void => {
    setCreateOpen(false);
    if (openCreateFromNavigation && !navigatingToProject.current) {
      void navigateAfterSave(() => replaceLibraryParam("new", ""));
    }
    navigatingToProject.current = false;
  };

  if (authError && !session) {
    return <PageStatus title="暂时无法打开项目库" description={authError} role="alert"
      action={<Button onClick={() => void refreshAuth()}>重新加载</Button>} />;
  }

  if (authLoading || !session) {
    return (
      <main className={`${pageStyles.page} ${styles.library}`}>
        <WorkspacePageHeader title="项目" />
        <SkeletonGroup className={styles.skeletonGrid ?? ""}>
          {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className={styles.projectSkeleton} label="正在打开项目库" />)}
        </SkeletonGroup>
      </main>
    );
  }

  return (
    <main
      ref={motionRoot}
      className={`${pageStyles.page} ${styles.library} ${controls.controlSurface}`}
      data-guide-page="projects"
      data-guide-ready={projectsQuery.isSuccess ? "true" : "false"}
    >
      <AppHeader current="projects" guideReady={projectsQuery.isSuccess} />

      <WorkspacePageHeader title="项目" showDirectoryToggle />

      <section className={styles.toolbar} aria-label="项目工具栏">
        <div ref={indicator} style={{ position: "relative" }} className={styles.statusFilters} aria-label="项目状态">
          <button
            aria-pressed={projectStatus === "active"}
            data-indicator-value="active"
            className={
              projectStatus === "active"
                ? styles.statusFilterActive
                : styles.statusFilter
            }
            onClick={() => replaceLibraryParam("status", "")}
            type="button"
          >
            进行中
          </button>
          <button
            aria-pressed={projectStatus === "archived"}
            data-indicator-value="archived"
            className={
              projectStatus === "archived"
                ? styles.statusFilterActive
                : styles.statusFilter
            }
            onClick={() => replaceLibraryParam("status", "archived")}
            type="button"
          >
            已归档
          </button>
        </div>
        <div className={styles.projectSearch} data-guide={projects.length ? "projects-search" : undefined}>
          <SearchField
            aria-label="搜索项目"
            aria-keyshortcuts="Control+K Meta+K"
            maxLength={80}
            onChange={(event) => setSearch(event.target.value)}
            onCompositionStart={searchState.onCompositionStart}
            onCompositionEnd={searchState.onCompositionEnd}
            placeholder="搜索项目名称"
            ref={searchInputRef}
            value={search}
          />
        </div>
        <span aria-live="polite" className={styles.projectCount} role="status">
          {countLabel}
        </span>
        <Button
          data-guide="projects-create"
          interaction="ripple"
          variant="primary"
          onClick={() => setCreateOpen(true)}
        >
          <span aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </span>
          新建项目
        </Button>
      </section>


      {notice ? (
        <Notice tone="error">
          {notice}
          <button onClick={() => setNotice(null)} type="button">
            关闭
          </button>
        </Notice>
      ) : null}

      {projectsQuery.isError && displayedData && !nextPageFailed ? (
        <Notice tone="error">
          项目列表刷新失败，仍显示上次载入的资料。
          <Button size="small" loading={projectsQuery.isFetching} onClick={() => void projectsQuery.refetch()}>
            重新加载
          </Button>
        </Notice>
      ) : null}
      {projectsQuery.isPending ? (
        <section aria-label="正在加载项目"><SkeletonGroup className={styles.skeletonGrid ?? ""}>
          {Array.from({ length: 6 }, (_, index) => (
            <div className={styles.projectSkeleton} key={index}>
              <Skeleton
                label="正在加载项目作品"
                className={styles.projectCover}
              />
              <div className={styles.cardBody}>
                <Skeleton label="正在加载项目名称" />
                <Skeleton label="正在加载项目资料" />
              </div>
            </div>
          ))}
        </SkeletonGroup></section>
      ) : projectsQuery.isError && !displayedData ? (
        <section className={styles.errorState} role="alert">
          <p>{errorMessage(projectsQuery.error)}</p>
          <Button
            className={styles.secondaryButton}
            loading={projectsQuery.isFetching}
            onClick={() => void projectsQuery.refetch()}
            type="button"
          >
            重新加载
          </Button>
        </section>
      ) : (
        <>
          <ProjectGrid
            resultKey={projectsQuery.isPlaceholderData ? null : resultKey}
            duplicatingProjectIds={duplicatingProjectIds}
            onArchive={runArchive}
            onDelete={runDelete}
            onDuplicate={(project) => copyProject(project.id)}
            onRename={runRename}
            onRestore={runRestore}
            projects={projects}
            busy={searchState.pending || projectsQuery.isFetching}
          />
          {projects.length === 0 && !searching && !projectsQuery.isError ? <EmptyState
            archived={projectStatus === "archived"}
            onClearSearch={() => { setSearch(""); searchInputRef.current?.focus(); }}
            searching={Boolean(deferredSearch)}
          /> : null}
          {nextPageFailed ? (
            <Notice tone="error" action={
              <Button ref={pageButton} loading={projectsQuery.isFetching} onClick={(event) => loadPage(event.currentTarget, event.detail === 0)}>
                {invalidPage ? "刷新项目列表" : "重试加载下一页"}
              </Button>
            }>
              {invalidPage ? "分页位置已失效，请刷新项目列表。" : "下一页读取失败，已加载的项目仍可打开。"}
            </Notice>
          ) : projectsQuery.hasNextPage && !searching ? (
            <div className={styles.loadMore}>
              <button
                className={styles.secondaryButton}
                disabled={projectsQuery.isFetching}
                ref={pageButton}
                onClick={(event) => loadPage(event.currentTarget, event.detail === 0)}
                type="button"
              >
                {projectsQuery.isFetchingNextPage
                  ? "正在加载…"
                  : "加载更多项目"}
              </button>
            </div>
          ) : null}
        </>
      )}

      <CreateProjectDialog
        onClose={closeCreate}
        onCreate={runCreate}
        open={createDialogOpen}
      />
    </main>
  );
}
