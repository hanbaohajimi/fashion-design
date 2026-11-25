"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { SearchField } from "../../components/SearchField";
import { useDraftScope } from "../../components/drafts/use-persistent-draft";
import { Button, Dialog, DialogHeading, EmptyState, Notice, SegmentedControl, Skeleton } from "../../components/ui";
import { userFacingError } from "../../components/user-facing-error";
import { useSearchQuery } from "../projects/use-search-query";
import { StudioApiError } from "../studio/studio-api";
import { fetchRunwayDirectory } from "./runway-api";
import styles from "./runway-show-directory.module.css";

const scopes = [
  { value: "all", label: "全部" }, { value: "active", label: "未归档" }, { value: "archived", label: "已归档" },
] as const;
type ArchiveFilter = (typeof scopes)[number]["value"];
const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

interface DirectoryProps {
  projectId: string;
  selectedId: string | null;
  onSelect: (id: string, signal: AbortSignal) => Promise<boolean>;
  onClose: () => void;
}

export function RunwayShowDirectory(props: DirectoryProps) {
  const scope = useDraftScope();
  return <DirectorySession key={JSON.stringify([scope?.accountId, props.projectId])} {...props} accountId={scope?.accountId} />;
}

function DirectorySession({ projectId, accountId, selectedId, onSelect, onClose }: DirectoryProps & { accountId: string | undefined }) {
  const sessionId = useId();
  const [open, setOpen] = useState(true);
  const [value, setValue] = useState("");
  const [archived, setArchived] = useState<ArchiveFilter>("all");
  const search = useSearchQuery(value);
  const [opening, setOpening] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const flight = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const directory = useInfiniteQuery({
    queryKey: ["runway-directory", accountId ?? sessionId, projectId, archived, search.query] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchRunwayDirectory(projectId, {
      q: search.query, archived, limit: 30, ...(pageParam ? { cursor: pageParam } : {}),
    }, signal),
    getNextPageParam: (last, _pages, _lastParam, params) =>
      last.nextCursor && !params.includes(last.nextCursor) ? last.nextCursor : undefined,
    enabled: open,
    placeholderData: (previous, query) => query?.queryKey[1] === (accountId ?? sessionId) &&
      query.queryKey[2] === projectId && query.queryKey[3] === archived ? previous : undefined,
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const searching = search.pending || directory.isPlaceholderData;
  const accessLost = directory.error instanceof StudioApiError && [401, 403, 404].includes(directory.error.status);
  const rows = useMemo(() => accessLost ? [] : [...new Map((directory.data?.pages.flatMap(page => page.items) ?? [])
    .map(item => [item.id, item] as const)).values()].map(item => {
    const stamp = Date.parse(item.updatedAt);
    return { ...item, dateLabel: Number.isFinite(stamp) ? date.format(stamp) : "" };
  }), [accessLost, directory.data]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; flight.current?.abort(); };
  }, []);
  useLayoutEffect(() => { if (panel.current) panel.current.scrollTop = 0; }, [search.query, archived]);

  async function select(id: string) {
    if (flight.current || !open || searching) return;
    const request = new AbortController();
    flight.current = request; setOpening(id); setFailure(null);
    try {
      const selected = await onSelect(id, request.signal);
      if (alive.current && !request.signal.aborted && selected) setOpen(false);
    } catch (cause) {
      if (alive.current && !request.signal.aborted) setFailure({ id, message: userFacingError(cause, "作品暂时无法打开，可以重试。") });
    } finally {
      if (flight.current === request) {
        flight.current = null;
        if (alive.current) setOpening(null);
      }
    }
  }

  const listButtons = () => Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("[data-runway-directory-row]") ?? []);
  function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || flight.current) return;
    const buttons = listButtons(), current = buttons.indexOf(event.currentTarget);
    if (event.key === "ArrowUp" && current === 0) { event.preventDefault(); input.current?.focus(); return; }
    const next = event.key === "ArrowDown" ? Math.min(current + 1, buttons.length - 1)
      : event.key === "ArrowUp" ? current - 1 : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
  }
  const nextFocus = useRef<{ count: number; query: string; archived: ArchiveFilter; trigger: Element | null } | null>(null);
  const more = (keyboard: boolean) => {
    if (directory.isFetching || searching || flight.current) return;
    nextFocus.current = keyboard ? { count: rows.length, query: search.query, archived, trigger: document.activeElement } : null;
    void directory.fetchNextPage({ cancelRefetch: false });
  };
  useLayoutEffect(() => {
    const origin = nextFocus.current;
    if (!origin) return;
    if (origin.query !== search.query || origin.archived !== archived) { nextFocus.current = null; return; }
    if (rows.length > origin.count) {
      nextFocus.current = null;
      if (document.activeElement === origin.trigger || document.activeElement === document.body) listButtons()[origin.count]?.focus();
    }
  }, [rows.length, search.query, archived]);
  const close = () => { flight.current?.abort(); setOpen(false); };
  const invalidCursor = directory.isFetchNextPageError && directory.error instanceof StudioApiError && directory.error.status === 400;
  const retryNextPage = directory.isFetchNextPageError && !invalidCursor && !accessLost;
  const emptyTitle = search.query ? "没有匹配的服装秀"
    : archived === "archived" ? "没有已归档的服装秀" : archived === "active" ? "没有未归档的服装秀" : "项目中还没有服装秀";
  return <Dialog open={open} label="全部服装秀" className={styles.dialog} busy={opening !== null}
    onClose={close} onAfterClose={onClose} returnFocusSelector='[data-guide="runway-show-menu"]'>
    <DialogHeading title="全部服装秀" onClose={close} />
    <div className={styles.controls}>
      <SearchField className={styles.search} ref={input} data-autofocus aria-label="搜索服装秀名称" placeholder="搜索服装秀名称"
        maxLength={120} value={value} disabled={opening !== null} onChange={event => { setValue(event.target.value); setFailure(null); }}
        onCompositionStart={search.onCompositionStart} onCompositionEnd={search.onCompositionEnd}
        onClear={() => { setValue(""); setFailure(null); input.current?.focus(); }}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && !searching && event.key === "ArrowDown" && rows.length) {
            event.preventDefault(); listButtons()[0]?.focus();
          }
        }} />
      <SegmentedControl label="服装秀归档状态" options={scopes} value={archived} disabled={opening !== null}
        onChange={next => { setArchived(next); setFailure(null); }} />
    </div>
    <div ref={panel} className={styles.results} aria-busy={directory.isFetching || undefined}>
      {directory.isPending ? <Skeleton label="正在读取服装秀目录" className={styles.placeholder} /> : null}
      {searching && <p role="status" className={styles.status}>{rows.length
        ? "搜索结果更新中，暂时显示上次列表。" : "搜索结果更新中…"}</p>}
      {rows.length > 0 && <ul className={styles.list} aria-label="服装秀目录">
        {rows.map(row => <li key={row.id}>
          <button type="button" data-runway-directory-row className={styles.row} aria-label={row.title}
            aria-current={row.id === selectedId || undefined} aria-disabled={opening !== null || searching || undefined}
            aria-describedby={`${sessionId}-${row.id}`} onKeyDown={moveFocus} onClick={() => void select(row.id)}>
            <span className={styles.title}>{row.title}</span>
            <span id={`${sessionId}-${row.id}`} className={styles.meta}>
              {opening === row.id ? <span role="status">正在打开</span> : row.id === selectedId ? <span className={styles.current}>当前作品</span> : null}
              {row.archived && <span>已归档</span>}
              {row.dateLabel && <time dateTime={row.updatedAt} aria-label={`更新于${row.dateLabel}`}>{row.dateLabel}</time>}
            </span>
          </button>
          {failure?.id === row.id && <Notice tone="error" action={<Button size="small" onClick={() => void select(row.id)}>重试打开</Button>}>
            {failure.message}
          </Notice>}
        </li>)}
      </ul>}
      {directory.isError && <Notice tone="error" action={<Button size="small" onClick={event => {
        if (retryNextPage) more(event.detail === 0); else void directory.refetch();
      }}>{retryNextPage ? "重试加载更多" : "重新读取目录"}</Button>}>
        {userFacingError(directory.error, directory.isFetchNextPageError && !accessLost ? "更多作品暂未加载，已加载的作品仍可打开。" : "服装秀目录暂时无法读取。")}
      </Notice>}
      {!searching && !directory.isError && directory.isSuccess && !rows.length && <EmptyState title={emptyTitle}
        action={value ? <Button size="small" onClick={() => { setValue(""); input.current?.focus(); }}>清空搜索词</Button> : undefined} />}
      {directory.hasNextPage && !directory.isFetchNextPageError && <div className={styles.more}>
        <Button loading={directory.isFetchingNextPage} disabled={directory.isFetching || searching || opening !== null}
          onClick={event => more(event.detail === 0)}>{directory.isFetchingNextPage ? "正在加载更多" : "加载更多服装秀"}</Button>
      </div>}
    </div>
  </Dialog>;
}
