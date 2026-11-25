"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { SearchField } from "../../../components/SearchField";
import { Button, EmptyState, ImagePreview, Notice, Skeleton } from "../../../components/ui";
import { userFacingError } from "../../../components/user-facing-error";
import { useSearchQuery } from "../../projects/use-search-query";
import { CollectionApiError, fetchCollectionDirectory } from "../generation/collection-api";
import styles from "./workflow-project-panels.module.css";

const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

export function CollectionDirectory({ projectId, accountId, onSelect, text, onSearch, active }: {
  projectId: string; accountId: string | undefined; onSelect: (id: string, hero: string) => void; text: string; onSearch: (text: string) => void; active: boolean;
}) {
  const search = useSearchQuery(text);
  const session = useId(), field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const client = useQueryClient();
  const key = ["collection-directory", accountId || session, projectId, search.query] as const;
  const directory = useInfiniteQuery({
    queryKey: key, initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchCollectionDirectory(projectId, { q: search.query, cursor: pageParam }, signal),
    getNextPageParam: (page, _pages, _param, params) => page.nextCursor && !params.includes(page.nextCursor) ? page.nextCursor : undefined,
    placeholderData: (previous, query) => query?.queryKey[1] === (accountId || session) && query.queryKey[2] === projectId ? previous : undefined,
    retry: false, gcTime: 0, enabled: active,
  });
  const denied = directory.error instanceof CollectionApiError && [401, 403, 404].includes(directory.error.status ?? 0);
  const items = useMemo(() => denied ? [] : [...new Map(directory.data?.pages.flatMap(page => page.items.map(item => [item.id, item] as const))).values()], [directory.data, denied]);
  const pending = search.pending || directory.isPlaceholderData;
  const retryPage = directory.isFetchNextPageError && !denied &&
    !(directory.error instanceof CollectionApiError && directory.error.code === "INVALID_COLLECTION_DIRECTORY_CURSOR");
  const focus = useRef<{ previous: number; query: string; button: HTMLElement | null } | null>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [search.query]);
  useLayoutEffect(() => {
    const origin = focus.current;
    if (!origin || origin.query !== search.query) { focus.current = null; return; }
    if (items.length <= origin.previous) return;
    focus.current = null;
    if (document.activeElement === origin.button || document.activeElement === document.body)
      list.current?.querySelectorAll("button")[origin.previous]?.focus();
  }, [items.length, search.query]);
  function more(keyboard: boolean) {
    if (pending || directory.isFetching) return;
    focus.current = keyboard ? { previous: items.length, query: search.query, button: document.activeElement as HTMLElement | null } : null;
    void directory.fetchNextPage({ cancelRefetch: false });
  }
  function clear() { onSearch(""); field.current?.focus(); }
  return <>
    <SearchField ref={field} aria-label="搜索系列" placeholder="搜索系列名称或核心款类型" maxLength={120}
      value={text} onChange={event => onSearch(event.target.value)} onClear={clear}
      onCompositionStart={search.onCompositionStart} onCompositionEnd={search.onCompositionEnd}
      onKeyDown={event => {
        if (event.key === "ArrowDown" && !pending && !event.nativeEvent.isComposing) {
          const first = list.current?.querySelector("button");
          if (first) { event.preventDefault(); first.focus(); }
        }
      }} />
    {directory.isPending && <Skeleton label="正在读取系列列表" />}
    {pending && <p role="status" className={styles.meta}>正在更新搜索结果…</p>}
    {!!items.length && <ul className={styles.list} ref={list} aria-label="项目系列" aria-busy={directory.isFetching || undefined}>
      {items.map((item, index) => <li key={item.id}><button type="button" aria-label={item.name} aria-describedby={`${session}-${item.id}`}
        aria-disabled={pending || undefined} onClick={() => { if (!pending) onSelect(item.id, item.heroAssetId); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          if (event.key === "ArrowUp" && index === 0) field.current?.focus();
          else list.current?.querySelectorAll("button")[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
        }}>
        <span className={styles.thumb}><ImagePreview src={item.previewUrl} alt="" retryable={false} revealOnLoad={false} /></span>
        <span className={styles.entry}><strong>{item.name}</strong><small className={styles.meta} id={`${session}-${item.id}`}>
          {item.garmentTypeLabel && <span>{item.garmentTypeLabel}</span>}
          {item.lookCount !== null && <span>{item.lookCount} 款</span>}
          {Number.isFinite(Date.parse(item.updatedAt)) && <time dateTime={item.updatedAt}>{date.format(new Date(item.updatedAt))}</time>}
        </small></span>
      </button></li>)}
    </ul>}
    {directory.isError && <Notice tone="error" action={<Button size="small" onClick={event => {
      if (retryPage) more(event.detail === 0); else void client.resetQueries({ queryKey: key, exact: true });
    }}>{retryPage ? "重试加载更多" : "重新读取系列"}</Button>}>
      {userFacingError(directory.error, "系列目录暂时无法读取。")}
    </Notice>}
    {!pending && directory.isSuccess && !items.length && <EmptyState title={search.query ? "没有匹配的系列" : "还没有系列"}
      action={search.query ? <Button size="small" onClick={clear}>清空搜索</Button> : undefined} />}
    {directory.hasNextPage && !directory.isFetchNextPageError && <Button disabled={pending || directory.isFetching}
      loading={directory.isFetchingNextPage} onClick={event => more(event.detail === 0)}>加载更多系列</Button>}
  </>;
}
