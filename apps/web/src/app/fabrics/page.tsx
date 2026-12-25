"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppHeader } from "../../components/AppHeader";
import { PageStatus } from "../../components/PageStatus";
import { SearchField } from "../../components/SearchField";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import toolbar from "../../components/library-toolbar.module.css";
import pageStyles from "../../components/workspace-page.module.css";
import controls from "../../components/ui.module.css";
import { Button, EmptyState, Notice, Skeleton, SkeletonGroup } from "../../components/ui";
import { useLibrarySearchInput } from "../../modules/projects/use-search-query";
import { useAuth } from "../../modules/auth/AuthProvider";
import { loginPathWithReturnTo } from "../../modules/auth/auth-return";
import { addFabricToProject } from "../../modules/fabrics/add-fabric-to-project";
import { userFacingError } from "../../components/user-facing-error";
import { Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import { useFabrics } from "../../modules/fabrics/fabric-api";
import { FabricVirtualGrid } from "../../modules/fabrics/FabricVirtualGrid";
import { FabricUploadPanel } from "../../modules/fabrics/FabricCard";
import { FabricStructuredFilters } from "../../modules/fabrics/FabricStructuredFilters";
import { FabricToolIcon } from "../../modules/fabrics/FabricToolIcon";
import { FabricComparison, MAX_COMPARED_FABRICS } from "../../modules/fabrics/FabricComparison";
import { useComparisonMotion } from "../../modules/fabrics/use-comparison-motion";
import { fabricFilterHref, readFabricFilters } from "../../modules/fabrics/fabric-filters";
import type {
  Fabric,
  FabricScope,
} from "../../modules/fabrics/fabric-types";
import styles from "../../modules/fabrics/fabrics.module.css";

type FabricScopeFilter = "all" | FabricScope;

const FABRIC_SCOPE_OPTIONS: readonly {
  readonly label: string;
  readonly value: FabricScopeFilter;
}[] = [
  { label: "全部", value: "all" },
  { label: "系统内置", value: "preset" },
  { label: "用户上传", value: "user" },
];

export default function FabricsPage() {
  return (
    <Suspense fallback={<main className={pageStyles.page}><WorkspacePageHeader title="面料库" /><Skeleton label="正在加载面料库" /></main>}>
      <FabricLibraryRoute />
    </Suspense>
  );
}

function FabricLibraryRoute() {
  const params = useSearchParams();
  const { session, loading, error, refresh } = useAuth();
  if (loading) return <main className={pageStyles.page}><WorkspacePageHeader title="面料库" /><Skeleton label="正在加载面料库" /></main>;
  if (!session && error) return <PageStatus title="暂时无法打开面料库" description={error} role="alert"
    action={<Button onClick={() => void refresh()}>重新加载</Button>} />;
  if (!session) return <PageStatus title="登录后查看面料库" returnLink={{
    label: "登录或注册", href: loginPathWithReturnTo(params.size ? `/fabrics?${params}` : "/fabrics"),
  }} />;
  const projectId = params.get("from") === "board" ? params.get("boardId") : null;
  return <FabricLibrary key={JSON.stringify([session.user.id, projectId])} projectId={projectId} />;
}

function FabricLibrary({ projectId }: { projectId: string | null }) {
  const { search: urlSearch, scope, specs: filters } = readFabricFilters(useSearchParams());
  const searchState = useLibrarySearchInput("search", urlSearch, 120);
  const { value: search, setValue: setSearch } = searchState;
  const hasFilters = Object.keys(filters).length > 0;
  const updateFilters = (update: Parameters<typeof fabricFilterHref>[1]) =>
    window.history.replaceState(null, "", fabricFilterHref(new URL(window.location.href), update));
  const [adding, setAdding] = useState<string | null>(null);
  const [addFeedback, setAddFeedback] = useState<{ id: string; error: string | null } | null>(null);
  const [compared, setCompared] = useState<Fabric[] | null>(null);
  const { list: fabricList, capture: capturePositions } = useComparisonMotion(compared !== null);
  const toggleComparison = (fabric: Fabric) => setCompared(current => {
    if (!current) return current;
    if (current.some(item => item.id === fabric.id)) return current.filter(item => item.id !== fabric.id);
    return current.length < MAX_COMPARED_FABRICS ? [...current, fabric] : current;
  });
  const addFlight = useRef(false);
  const nodeIds = useRef(new Map<string, string>());
  const add = async (fabric: Fabric) => {
    if (!projectId || addFlight.current) return;
    addFlight.current = true;
    setAdding(fabric.id);
    setAddFeedback(null);
    const nodeId = nodeIds.current.get(fabric.id) ?? crypto.randomUUID();
    nodeIds.current.set(fabric.id, nodeId);
    try {
      await addFabricToProject(projectId, fabric, nodeId);
      setAddFeedback({ id: fabric.id, error: null });
    } catch (cause) {
      setAddFeedback({ id: fabric.id, error: userFacingError(cause, "面料未能加入项目，请重试") });
    } finally {
      addFlight.current = false;
      setAdding(null);
    }
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const uploadPanel = useRef<HTMLDetailsElement>(null);
  const deferredSearch = searchState.query;
  const fabrics = useFabrics({
    ...filters,
    scope,
    search: deferredSearch,
  });
  const pageEnd = useRef<HTMLDivElement>(null);
  const loadNextPage = useEffectEvent(() => fabrics.loadMore());
  const canAutoLoad = fabrics.canLoadMore && !fabrics.error && !searchState.pending;
  useEffect(() => {
    const target = pageEnd.current;
    if (!target || !canAutoLoad || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadNextPage();
    }, { rootMargin: "0px 0px 160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [canAutoLoad, fabrics.items.length]);

  const filtered = Boolean(deferredSearch || hasFilters || scope !== "all");
  const searching = searchState.pending || fabrics.isSearching;
  const revealUpload = () => {
    const panel = uploadPanel.current;
    if (!panel) return;
    panel.open = true;
    const action = panel.querySelector<HTMLElement>("button:enabled, input:enabled:not([hidden])");
    (action ?? panel.querySelector("summary"))?.focus();
  };

  return (
    <>
      <AppHeader current="fabrics" guideReady={!fabrics.isLoading && !fabrics.error} />
      <main
        className={`${pageStyles.page} ${controls.controlSurface}`}
        data-guide-page="fabrics"
        data-guide-ready={!fabrics.isLoading && !fabrics.error ? "true" : "false"}
      >
        <WorkspacePageHeader
          title="面料库"
          showDirectoryToggle
          context={
            <>
              <span className={styles.resultMeta} role="status">
                {searching
                  ? fabrics.items.length ? "正在搜索，暂显示上次结果…" : "正在搜索…"
                  : fabrics.isPreviousData ? `仍显示上次结果，共 ${fabrics.total} 项`
                  : fabrics.isLoading || fabrics.error ? null
                  : filtered ? `找到 ${fabrics.total} 项` : `${fabrics.total} 项面料`}
              </span>
              {!compared && !searching && !fabrics.error && fabrics.items.length > 0 ? (
                <span className={styles.flipHint}>
                  <FabricToolIcon name="flip" />点选样布查看规格
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              {projectId ? (
                <Link className={controls.button} href={`/${encodeURIComponent(projectId)}`}>
                  <FabricToolIcon name="back" />
                  返回设计画布
                </Link>
              ) : null}
              <SearchField
                libraryShortcut
                aria-label="搜索面料"
                className={styles.librarySearch}
                clearLabel="清空面料搜索"
                id="fabric-search"
                maxLength={120}
                onChange={(event) => setSearch(event.currentTarget.value)}
                onCompositionStart={searchState.onCompositionStart}
                onCompositionEnd={searchState.onCompositionEnd}
                placeholder="搜索面料、标签、编号或供应商"
                ref={searchInputRef}
                value={search}
                onClear={() => {
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
              />
            </>
          }
        />

        <div className={`${toolbar.toolbar} ${styles.libraryTools}`}>
          <nav aria-label="面料分类" className={`${toolbar.tabs} ${styles.scopeTabs}`}>
            {FABRIC_SCOPE_OPTIONS.map((option) => (
              <button
                aria-pressed={scope === option.value}
                key={option.value}
                onClick={() => updateFilters({ scope: option.value })}
                type="button"
              >
                <FabricToolIcon name={option.value} />
                {option.label}
              </button>
            ))}
          </nav>
          <details ref={uploadPanel} className={styles.uploadDisclosure}>
            <summary className={toolbar.action}><FabricToolIcon name="upload" />上传面料</summary>
            <FabricUploadPanel onUploaded={() => fabrics.refresh()} />
          </details>
          <FabricStructuredFilters activeQuery={filters} onApply={specs => updateFilters({ specs })} />
          <Button className={toolbar.action} data-fabric-compare-mode aria-pressed={compared !== null}
            onClick={(event) => {
              if (event.detail > 0) capturePositions();
              setCompared(current => current ? null : []);
            }}>
            <FabricToolIcon name="compare" />
            {compared ? "退出对比" : "对比面料"}
          </Button>
        </div>
        {compared && <FabricComparison fabrics={compared} onRemove={id => setCompared(current => current?.filter(item => item.id !== id) ?? null)}
          onAdd={projectId ? add : undefined} addingId={adding} addFeedback={addFeedback} />}
        {addFeedback?.error ? <Notice tone="error" onClose={() => setAddFeedback(null)}>{addFeedback.error}</Notice> : null}
        {fabrics.error && fabrics.items.length > 0 && !fabrics.moreFailed ? (
          <Notice tone="error" action={<Button onClick={fabrics.refresh}>重新加载</Button>}>
            面料刷新失败，已保留上次读取的资料。
          </Notice>
        ) : null}
        {addFeedback && !addFeedback.error && projectId ? (
          <Notice tone="success" onClose={() => setAddFeedback(null)}>
            面料已在当前项目中。
          </Notice>
        ) : null}
        <div className={styles.libraryBody}>
          <section ref={fabricList} className={styles.archivePanel} aria-label="面料列表"
            aria-busy={fabrics.isLoading || searching || fabrics.isLoadingMore}>
            {(fabrics.isLoading || searching) && !fabrics.items.length ? (
              <div
                aria-label="正在读取面料档案"
                role="status"
              ><SkeletonGroup className={styles.librarySkeletons ?? ""}>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton
                    key={index}
                    label="正在加载面料"
                    className={styles.librarySkeleton}
                  />
                ))}
              </SkeletonGroup></div>
            ) : fabrics.error && !fabrics.items.length ? (
              <div className={pageStyles.surfaceState}>
                <EmptyState title="未能读取面料" action={
                  <Button loading={fabrics.isLoading} onClick={fabrics.refresh}>重新加载</Button>
                }>
                  <span role="alert">{userFacingError(fabrics.error, "请检查网络连接后重试。")}</span>
                </EmptyState>
              </div>
            ) : fabrics.items.length === 0 ? (
              <div className={pageStyles.surfaceState}>
                <EmptyState title={filtered ? "没有匹配的面料" : "还没有面料"} action={filtered ? (
                  <Button onClick={() => {
                    setSearch("");
                    updateFilters({ search: "", specs: {}, scope: "all" });
                    searchInputRef.current?.focus();
                  }}>查看全部面料</Button>
                ) : <Button variant="primary" onClick={revealUpload}>
                  <FabricToolIcon name="upload" />添加第一款面料
                </Button>}>
                  {deferredSearch
                    ? `可以更换“${deferredSearch}”或调整筛选条件。`
                    : hasFilters
                      ? "在规格筛选中调整或重置条件。"
                      : scope !== "all" ? "当前来源下暂无面料。" : "打开上传面料，添加第一份面料档案。"}
                </EmptyState>
              </div>
            ) : (
              <FabricVirtualGrid
                fabrics={fabrics.items}
                scrollMode="window"
                onAdd={projectId ? (fabric) => void add(fabric) : undefined}
                addingId={adding}
                onChanged={(id, next) => {
                  setCompared(current => {
                    if (!current?.some(item => item.id === id)) return current;
                    return next ? current.map(item => item.id === id ? next : item) : current.filter(item => item.id !== id);
                  });
                  fabrics.refresh();
                }}
                compared={compared}
                onCompare={toggleComparison}
              />
            )}
            {fabrics.moreFailed ? <Notice tone="error" action={<Button onClick={fabrics.retryMore} loading={fabrics.isLoadingMore}>重试加载更多</Button>}>
              下一页面料未能加载。已读取的 {fabrics.items.length} 项仍可查看。
            </Notice> : fabrics.hasMore && !fabrics.isPreviousData ? <div className={styles.loadingMore} ref={pageEnd}>
              <Button onClick={fabrics.loadMore} disabled={!fabrics.canLoadMore || searchState.pending} loading={fabrics.isLoadingMore}>
                {fabrics.isLoadingMore ? "正在加载更多…" : "加载更多面料"}
              </Button>
            </div> : null}
          </section>
        </div>
      </main>
    </>
  );
}
