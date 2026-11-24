"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppHeader } from "../../components/AppHeader";
import { SearchField } from "../../components/SearchField";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import pageStyles from "../../components/workspace-page.module.css";
import controls from "../../components/ui.module.css";
import { Button, EmptyState, Notice, Skeleton, SkeletonGroup } from "../../components/ui";
import { useSearchQuery } from "../../modules/projects/use-search-query";
import { addFabricToProject } from "../../modules/fabrics/add-fabric-to-project";
import { userFacingError } from "../../components/user-facing-error";
import { Suspense, useEffect, useRef, useState } from "react";

import { useFabrics } from "../../modules/fabrics/fabric-api";
import { FabricVirtualGrid } from "../../modules/fabrics/FabricVirtualGrid";
import { FabricUploadPanel } from "../../modules/fabrics/FabricCard";
import { FabricStructuredFilters } from "../../modules/fabrics/FabricStructuredFilters";
import type {
  Fabric,
  FabricListQuery,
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
      <FabricLibrary />
    </Suspense>
  );
}

function FabricLibrary() {
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FabricListQuery>({});
  const hasFilters = Object.keys(filters).length > 0;
  const params = useSearchParams();
  const projectId =
    params.get("from") === "board"
      ? params.get("boardId") || undefined
      : undefined;
  const [scope, setScope] = useState<FabricScopeFilter>("all");
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const addFlight = useRef(false);
  const nodeIds = useRef(new Map<string, string>());
  const add = async (fabric: Fabric) => {
    if (!projectId || addFlight.current) return;
    addFlight.current = true;
    setAdding(fabric.id);
    setAddError(null);
    setAdded(false);
    const nodeId = nodeIds.current.get(fabric.id) ?? crypto.randomUUID();
    nodeIds.current.set(fabric.id, nodeId);
    try {
      await addFabricToProject(projectId, fabric, nodeId);
      setAdded(true);
    } catch (cause) {
      setAddError(userFacingError(cause, "面料未能加入项目，请重试"));
    } finally {
      addFlight.current = false;
      setAdding(null);
    }
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchState = useSearchQuery(search);
  const deferredSearch = searchState.query;
  const fabrics = useFabrics({
    ...filters,
    scope,
    search: deferredSearch,
  });

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent): void => {
      const searchInput = searchInputRef.current;

      if (!searchInput) {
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
  }, [search]);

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
          actions={
            <SearchField
              aria-keyshortcuts="Control+K Meta+K"
              aria-label="搜索面料"
              className={styles.librarySearch}
              clearLabel="清空面料搜索"
              id="fabric-search"
              onChange={(event) => setSearch(event.currentTarget.value)}
              onCompositionStart={searchState.onCompositionStart}
              onCompositionEnd={searchState.onCompositionEnd}
              placeholder="搜索标签、面料名称、编号或供应商…"
              ref={searchInputRef}
              value={search}
              onClear={() => {
                setSearch("");
                searchInputRef.current?.focus();
              }}
            />
          }
        />

        <div className={styles.libraryTools}>
          {projectId ? <Link className={controls.button} href={`/${encodeURIComponent(projectId)}`}>返回设计画布</Link> : null}
          <details className={styles.uploadDisclosure}>
            <summary>上传面料</summary>
            <FabricUploadPanel onUploaded={() => fabrics.refresh()} />
          </details>
          <FabricStructuredFilters onApply={setFilters} />
        </div>
        {addError ? <Notice tone="error">{addError}</Notice> : null}
        {fabrics.error && fabrics.items.length > 0 ? (
          <Notice tone="error">
            面料刷新失败，已保留上次读取的资料。
            <button type="button" onClick={fabrics.refresh}>
              重新加载
            </button>
          </Notice>
        ) : null}
        {added && projectId ? (
          <Notice tone="success">
            面料已在当前项目中。
          </Notice>
        ) : null}
        <div className={styles.libraryBody}>
          <section className={styles.archivePanel} aria-label="面料列表">
            <div className={styles.resultMeta}>
              <nav aria-label="面料分类" className={styles.scopeTabs}>
                {FABRIC_SCOPE_OPTIONS.map((option) => (
                  <button
                    aria-pressed={scope === option.value}
                    key={option.value}
                    onClick={() => setScope(option.value)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </nav>
              <p aria-live="polite" role="status">
                {searchState.pending || fabrics.isSearching ? "正在搜索，暂显示上次结果…" : fabrics.isPreviousData
                  ? `仍显示上次结果，共 ${fabrics.total} 项`
                  : fabrics.isLoading || fabrics.error ? null : deferredSearch
                    ? `“${deferredSearch}”找到 ${fabrics.total} 项`
                    : `${fabrics.total} 项面料`}
              </p>
            </div>
            {fabrics.isLoading && !fabrics.items.length ? (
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
                <EmptyState title={deferredSearch || hasFilters ? "没有匹配的面料" : "还没有面料"} action={deferredSearch ? (
                  <Button onClick={() => {
                    setSearch("");
                    searchInputRef.current?.focus();
                  }}>清空搜索</Button>
                ) : null}>
                  {deferredSearch
                    ? `可以更换“${deferredSearch}”或调整筛选条件。`
                    : hasFilters
                      ? "在规格筛选中调整或重置条件。"
                      : "打开上传面料，添加第一份面料档案。"}
                </EmptyState>
              </div>
            ) : (
              <FabricVirtualGrid
                fabrics={fabrics.items}
                scrollMode="window"
                onAdd={projectId ? (fabric) => void add(fabric) : undefined}
                addingId={adding}
                onChanged={fabrics.refresh}
                onNearEnd={fabrics.loadMore}
              />
            )}
            {fabrics.isLoadingMore ? (
              <p className={styles.loadingMore}>正在加载更多…</p>
            ) : null}
          </section>
        </div>
      </main>
    </>
  );
}
