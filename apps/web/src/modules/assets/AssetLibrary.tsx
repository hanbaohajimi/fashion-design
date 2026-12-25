"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useSearchParams } from "next/navigation";
import { FileDownloadError, fileExpiryLabel } from "../file-download";
import dynamic from "next/dynamic";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import type {
  GeneratedFileKind,
  LibraryAsset,
  LibraryAssetPage,
} from "@fashion/shared";
import { AppHeader } from "../../components/AppHeader";
import { PageStatus } from "../../components/PageStatus";
import { SearchField } from "../../components/SearchField";
import { PicturePreview } from "../../components/interactions/picture-preview";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import toolbar from "../../components/library-toolbar.module.css";
import pageStyles from "../../components/workspace-page.module.css";
import {
  Button,
  ChoiceSelect,
  Dialog,
  IconButton,
  Notice,
  Skeleton,
} from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { loginPathWithReturnTo } from "../auth/auth-return";
import { useLibrarySearchInput } from "../projects/use-search-query";
import { WorkspaceToolIcon } from "../projects/WorkspaceToolIcon";
import { useGuardedRouter } from "../use-guarded-router";
import { BoardProjectContext } from "../board/board-context";
import type { ExportSource } from "../board/generation/export-api";
import {
  assetFilterParams,
  downloadLibraryAsset,
  fetchLibraryAssets,
  rateLibraryAsset,
  readAssetFilters,
  type AssetFilters,
} from "./asset-library-api";
import styles from "./assets.module.css";
import { TooltipButton } from "../../components/WarmTooltip";

const AssetExport = dynamic(() => import("../board/generation/ExportModal").then(module => module.ExportModal));

const kinds = [
  { value: "all", label: "全部" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "音频" },
  { value: "document", label: "文档" },
] as const;
const sources = [
  { value: "all", label: "全部来源" },
  { value: "generated", label: "生成结果" },
  { value: "uploaded", label: "上传参考" },
  { value: "exported", label: "交付文件" },
] as const;
const sorts = [
  { value: "newest", label: "最新优先" },
  { value: "oldest", label: "最早优先" },
  { value: "rating-desc", label: "评级从高到低" },
  { value: "rating-asc", label: "评级从低到高" },
] as const;
function Star({ filled = true }: { filled?: boolean }) {
  return (
    <svg
      className={filled ? styles.star : styles.emptyStar}
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.6}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m12 2 3 6.5 7 .9-5.1 5 1.3 7.1-6.2-3.4-6.2 3.4 1.3-7.1L2 9.4l7-.9Z" />
    </svg>
  );
}
const stars = [1, 2, 3, 4, 5].map((value) => ({
  value: String(value),
  label: `${value} 星`,
  decoration: <Star />,
}));
const ratingFilters = [
  { value: "all", label: "所有评级" },
  { value: "unrated", label: "未评级" },
  ...stars,
];
const ratingOptions = [{ value: "unrated", label: "未评级" }, ...stars];
const detailRatingOptions = ratingOptions.map((option, rating) => ({
  ...option,
  decoration: (
    <span className={styles.starScale} aria-hidden="true">
      {stars.map((star) => (
        <Star key={star.value} filled={Number(star.value) <= rating} />
      ))}
    </span>
  ),
}));
type AssetFeedback = { id: string; message: string; error?: boolean };

function FileIcon({ kind, size = 30 }: { kind: GeneratedFileKind; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={size < 24 ? 1.6 : 1.3}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {kind === "video" ? (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="m10 8 6 4-6 4Z" />
        </>
      ) : kind === "audio" ? (
        <>
          <path d="M9 17V5l11-2v12M9 8l11-2" />
          <ellipse cx="6" cy="18" rx="3" ry="2" />
          <ellipse cx="17" cy="16" rx="3" ry="2" />
        </>
      ) : kind === "document" ? (
        <>
          <path d="M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6M9 16h6" />
        </>
      ) : (
        <>
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <circle cx="8" cy="8" r="1.5" />
          <path d="m3 18 6-6 4 4 3-3 5 5" />
        </>
      )}
    </svg>
  );
}
function AssetThumbnail({ asset }: { asset: LibraryAsset }) {
  const [failed, setFailed] = useState(false);
  return asset.previewUrl && !failed ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={asset.previewUrl}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  ) : (
    <span className={styles.filePlaceholder}>
      <FileIcon kind={asset.kind} />
      {failed && asset.status === "ready" ? <span>预览暂不可用</span> : null}
    </span>
  );
}
function AssetRating({
  asset,
  busy,
  onRate,
  showScale = false,
}: {
  asset: LibraryAsset;
  busy: boolean;
  onRate: (asset: LibraryAsset, rating: number | null) => void;
  showScale?: boolean;
}) {
  return (
    <span className={styles.rating} data-asset-rating={asset.id}>
      <ChoiceSelect
        aria-label={`评级 ${asset.title}`}
        compact
        motionVariant="glide"
        value={asset.rating === null ? "unrated" : String(asset.rating)}
        options={showScale ? detailRatingOptions : ratingOptions}
        pending={busy}
        onValueChange={(value) =>
          onRate(asset, value === "unrated" ? null : Number(value))
        }
      />
    </span>
  );
}
export function AssetLibrary() {
  const { session, loading, error, refresh } = useAuth();
  if (loading)
    return (
      <main className={`${pageStyles.page} ${styles.page}`}>
        <WorkspacePageHeader title="资产库" />
        <Skeleton label="正在加载资产库" />
      </main>
    );
  if (!session && error)
    return <PageStatus title="暂时无法打开资产库" description={error} role="alert"
      action={<Button onClick={() => void refresh()}>重新加载</Button>} />;
  if (!session)
    return <PageStatus title="登录后查看资产库" returnLink={{ label: "登录或注册", href: loginPathWithReturnTo("/assets") }} />;
  return (
    <AssetLibraryContent key={session.user.id} accountId={session.user.id} />
  );
}
function AssetLibraryContent({ accountId }: { accountId: string }) {
  const params = useSearchParams();
  const filters = readAssetFilters(params);
  const search = useLibrarySearchInput("q", filters.q, 120);
  const requestFilters = { ...filters, q: search.query };
  const client = useQueryClient();
  const router = useGuardedRouter();
  const [previewAsset, setSelected] = useState<LibraryAsset | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [exporting, setExporting] = useState<{ open: boolean; projectId: string; source: ExportSource } | null>(null);
  const [detailView, setDetailView] = useState<{ source: HTMLElement; keyboard: boolean } | null>(null);
  const [previewIndex, setPreviewIndex] = useState(0);
  const pageTurn = useRef<symbol | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [goneExports, setGoneExports] = useState<ReadonlySet<string>>(new Set());
  const [feedback, setFeedback] = useState<AssetFeedback[]>([]);
  const reportFeedback = (message: AssetFeedback) => {
    setFeedback((current) => [message, ...current.filter((item) => item.id !== message.id)]);
  };
  const [now, setNow] = useState(() => Date.now());
  const flights = useRef(new Map<string, AbortController>());
  const alive = useRef(true);
  const ratingFocus = useRef<{
    trigger: HTMLButtonElement;
    id: string;
    index: number;
  } | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["asset-library", accountId, requestFilters] as const,
    queryFn: ({ pageParam, signal }) =>
      fetchLibraryAssets(requestFilters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: (previous, previousQuery) => {
      if (!previousQuery || previousQuery.queryKey[1] !== accountId) return undefined;
      const prior = previousQuery.queryKey[2];
      return prior.kind === filters.kind && prior.rating === filters.rating &&
        prior.source === filters.source && prior.sort === filters.sort ? previous : undefined;
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const searching = search.pending || query.isPlaceholderData;
  useEffect(() => {
    alive.current = true;
    const activeFlights = flights.current;
    return () => {
      alive.current = false;
      activeFlights.forEach((flight) => flight.abort());
      activeFlights.clear();
    };
  }, []);
  const files = useMemo(() => [
    ...new Map(
      (query.data?.pages.flatMap((page) => page.items) ?? []).map((file) => [
        file.id,
        file,
      ]),
    ).values(),
  ], [query.data]);
  const counts = query.data?.pages[0]?.counts;
  const selectedIndex = files.findIndex((asset) => asset.id === previewAsset?.id);
  const selected = files[selectedIndex] ?? previewAsset;
  const exportProject = selected?.domain === "asset" && selected.kind === "image" && !selected.archived &&
    selected.status === "ready" && selected.contentUrl ? selected.projects[0] : undefined;
  const visibleFeedback = selected ? feedback.find((item) => item.id === selected.id) : feedback[0];
  const error = visibleFeedback?.error ? visibleFeedback.message : "";
  const notice = visibleFeedback && !visibleFeedback.error ? visibleFeedback.message : "";
  // If rating removes a piece from this filter, its old neighbour takes its slot.
  const nextIndex = selectedIndex < 0 ? Math.min(previewIndex, files.length) : selectedIndex + 1;
  const previousIndex = selectedIndex < 0 ? nextIndex - 1 : selectedIndex - 1;
  const showAsset = (asset: LibraryAsset, index: number) => {
    setDetailView(null);
    setPreviewIndex(index);
    setFeedback([]);
    setSelected(asset);
    setPreviewOpen(true);
  };
  const closePreview = () => {
    pageTurn.current = null;
    flights.current.get("download")?.abort();
    setPreviewOpen(false);
    setExporting(null);
    setDetailView(null);
    setFeedback([]);
  };
  const turnPreview = async (direction: -1 | 1) => {
    if (!selected || !previewOpen || exporting) return;
    const index = direction === 1 ? nextIndex : previousIndex;
    const asset = files[index];
    if (asset) {
      pageTurn.current = null;
      flights.current.get("download")?.abort();
      showAsset(asset, index);
      return;
    }
    if (direction < 0 || !query.hasNextPage || searching || pageTurn.current || query.isFetching) return;
    const turn = Symbol();
    pageTurn.current = turn;
    setFeedback((current) => current.filter((item) => item.id !== selected.id));
    const result = await query.fetchNextPage();
    if (!alive.current || pageTurn.current !== turn) return;
    pageTurn.current = null;
    if (result.isError) {
      reportFeedback({ id: selected.id, message: "下一页读取失败，请再试一次。", error: true });
      return;
    }
    const seen = new Set(files.map((file) => file.id));
    const next = result.data?.pages.at(-1)?.items.find((file) => !seen.has(file.id));
    if (next) {
      flights.current.get("download")?.abort();
      showAsset(next, files.length);
    }
  };
  const handlePreviewKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
    if (target.closest('input, textarea, select, audio, video, [contenteditable="true"], [aria-haspopup], [role="listbox"]')) return;
    event.preventDefault();
    void turnPreview(event.key === "ArrowLeft" ? -1 : 1);
  };
  useEffect(() => {
    const pending = ratingFocus.current;
    if (!pending || busy.has(pending.id)) return;
    const frame = requestAnimationFrame(() => {
      ratingFocus.current = null;
      if (document.activeElement !== document.body) return;
      if (pending.trigger.isConnected && !pending.trigger.disabled)
        pending.trigger.focus({ preventScroll: true });
      else {
        const previews = document.querySelectorAll<HTMLButtonElement>(
          "[data-asset-preview]",
        );
        const next =
          previews[Math.min(Math.max(0, pending.index), previews.length - 1)];
        (
          next ??
          document.querySelector<HTMLInputElement>('[aria-label="搜索资产"]')
        )?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [busy, query.data]);
  const nextExpiry = Math.min(
    ...[...files, ...(selected ? [selected] : [])].flatMap((file) =>
      file.expiresAt && Date.parse(file.expiresAt) > now
        ? [Date.parse(file.expiresAt)]
        : [],
    ),
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now()) + 20),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  const expiry = (asset: LibraryAsset) => fileExpiryLabel(asset, now, goneExports);
  const changeFilter = (patch: Partial<AssetFilters>) => {
    if (patch.q !== undefined) search.setValue(patch.q);
    const current = readAssetFilters(new URL(window.location.href).searchParams);
    const next = assetFilterParams({ ...current, ...patch }).toString();
    // Let Next update useSearchParams; passing its internal history flags skips that update.
    window.history.replaceState(null, "", `/assets${next ? `?${next}` : ""}`);
  };
  const patchRating = (id: string, rating: number | null) => {
    client.setQueriesData<InfiniteData<LibraryAssetPage>>(
      { queryKey: ["asset-library", accountId] },
      (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  item.id === id ? { ...item, rating } : item,
                ),
              })),
            }
          : data,
    );
    setSelected((current) =>
      current?.id === id ? { ...current, rating } : current,
    );
  };
  const rate = async (asset: LibraryAsset, rating: number | null) => {
    if (flights.current.has(asset.id)) return;
    if (selected?.id === asset.id && selectedIndex >= 0) setPreviewIndex(selectedIndex);
    for (const root of document.querySelectorAll<HTMLElement>(
      `[data-asset-rating="${CSS.escape(asset.id)}"]`,
    )) {
      const trigger = root.querySelector<HTMLButtonElement>("button");
      const listId = trigger?.getAttribute("aria-controls");
      if (
        trigger &&
        (root.contains(document.activeElement) ||
          (listId &&
            document.getElementById(listId)?.contains(document.activeElement)))
      ) {
        ratingFocus.current = {
          trigger,
          id: asset.id,
          index: files.findIndex((file) => file.id === asset.id),
        };
      }
    }
    const controller = new AbortController();
    flights.current.set(asset.id, controller);
    setBusy(new Set(flights.current.keys()));
    setFeedback((current) => current.filter((item) => item.id !== asset.id));
    await client.cancelQueries({ queryKey: ["asset-library", accountId] });
    if (!alive.current) return;
    patchRating(asset.id, rating);
    try {
      await rateLibraryAsset(asset, rating, controller.signal);
      if (!alive.current) return;
      reportFeedback({ id: asset.id, message: rating === null ? "已清除个人评级" : `已保存 ${rating} 星评级` });
    } catch (cause) {
      if (!alive.current) return;
      patchRating(asset.id, asset.rating);
      reportFeedback({ id: asset.id, message: cause instanceof Error ? cause.message : "评级保存失败，请重试。", error: true });
    } finally {
      flights.current.delete(asset.id);
      // A refetch while another rating is in flight can overwrite its optimistic value.
      if (alive.current && ![...flights.current.keys()].some((id) => id !== "download")) {
        await client.invalidateQueries({ queryKey: ["asset-library", accountId] });
      }
      if (alive.current) setBusy(new Set(flights.current.keys()));
    }
  };
  const download = async (asset: LibraryAsset) => {
    if (flights.current.has("download")) return;
    const controller = new AbortController();
    flights.current.set("download", controller);
    setDownloadBusy(true);
    setFeedback((current) => current.filter((item) => item.id !== asset.id));
    try {
      await downloadLibraryAsset(asset, controller.signal);
      if (!alive.current || controller.signal.aborted) return;
      reportFeedback({ id: asset.id, message: "已交给浏览器下载。" });
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        if (asset.domain === "export" && cause instanceof FileDownloadError && cause.status === 410) {
          setGoneExports(current => new Set(current).add(asset.id));
        }
        reportFeedback({ id: asset.id, message: cause instanceof Error ? cause.message : "下载失败，请重试。", error: true });
      }
    } finally {
      flights.current.delete("download");
      if (alive.current) setDownloadBusy(false);
    }
  };
  const filtered =
    filters.kind !== "all" ||
    filters.source !== "all" ||
    filters.rating !== "all" ||
    Boolean(filters.q);
  return (
    <main
      className={`${pageStyles.page} ${styles.page}`}
      data-guide-page="assets"
      data-guide-ready={query.isSuccess ? "true" : "false"}
    >
      <AppHeader current="assets" guideReady={query.isSuccess} />
      <div>
        <WorkspacePageHeader title="资产库" showDirectoryToggle
          context={<span role="status">{searching && query.data ? "正在搜索，暂显示上次结果…" : ""}</span>}
          actions={
            <SearchField
              className={styles.search}
              aria-label="搜索资产"
              placeholder="搜索资产或项目名称"
              value={search.value}
              maxLength={120}
              onChange={(event) => search.setValue(event.target.value)}
              onCompositionStart={search.onCompositionStart}
              onCompositionEnd={search.onCompositionEnd}
            />
        } />
        <div className={toolbar.toolbar} data-guide="assets-filters">
          <div className={`${toolbar.tabs} ${styles.typeTabs}`} role="group" aria-label="资产类型">
            {kinds.map((kind) => (
              <button
                type="button"
                key={kind.value}
                aria-pressed={filters.kind === kind.value}
                onClick={() => changeFilter({ kind: kind.value })}
              >
                {kind.value === "all" ? (
                  <WorkspaceToolIcon name="projects" size={17} />
                ) : (
                  <FileIcon kind={kind.value} size={17} />
                )}
                <span>{kind.label}</span>
                <span className={toolbar.count}>
                  {counts?.[kind.value] ?? "—"}
                </span>
              </button>
            ))}
          </div>
          <div className={`${toolbar.actions} ${styles.filters}`}>
            <ChoiceSelect
              aria-label="资产来源"
              className={filters.source !== "all" ? styles.activeFilter : undefined}
              compact
              motionVariant="glide"
              options={sources}
              value={filters.source}
              onValueChange={(source) =>
                changeFilter({ source: source as AssetFilters["source"] })
              }
            />
            <span data-guide="assets-rating">
              <ChoiceSelect
                aria-label="评级筛选"
                className={filters.rating !== "all" ? styles.activeFilter : undefined}
                compact
                motionVariant="glide"
                options={ratingFilters}
                value={filters.rating}
                onValueChange={(rating) => changeFilter({ rating })}
              />
            </span>
            <ChoiceSelect
              aria-label="资产排序"
              className={filters.sort !== "newest" ? styles.activeFilter : undefined}
              compact
              motionVariant="glide"
              options={sorts}
              value={filters.sort}
              onValueChange={(sort) =>
                changeFilter({ sort: sort as AssetFilters["sort"] })
              }
            />
          </div>
        </div>
        {error && !selected ? (
          <Notice tone="error">
            {error}
            <Button onClick={() => setFeedback([])}>关闭</Button>
          </Notice>
        ) : null}
        {query.isError ? (
          <Notice tone="error">
            {query.isFetchNextPageError
              ? "下一页读取失败，已加载的资产仍保留。"
              : "资产读取失败，请重试。"}
            <Button
              onClick={() =>
                void (query.isFetchNextPageError
                  ? query.fetchNextPage()
                  : query.refetch())
              }
            >
              重新加载
            </Button>
          </Notice>
        ) : null}
        <div
          className={styles.grid}
          aria-label="资产列表"
          aria-busy={query.isFetching || searching}
        >
          {query.isPending
            ? Array.from({ length: 8 }, (_, index) => (
                <Skeleton
                  key={index}
                  className={styles.skeleton}
                  label="正在加载资产"
                />
              ))
            : files.map((asset, index) => (
                <article
                  key={asset.id}
                  className={styles.card}
                  data-asset-id={asset.id}
                >
                  <button
                    className={styles.openAsset}
                    type="button"
                    data-asset-preview={asset.id}
                    aria-label={`预览 ${asset.title}`}
                    onClick={() => showAsset(asset, index)}
                  >
                    <span className={styles.preview}>
                      <AssetThumbnail key={`${asset.id}:${asset.previewUrl}`} asset={asset} />
                      {asset.kind !== "image" && <span className={styles.typeBadge}>
                        {kinds.find((kind) => kind.value === asset.kind)?.label}
                      </span>}
                      {expiry(asset) || asset.status === "unavailable" ? (
                        <span className={styles.expiredBadge}>{expiry(asset) ?? "暂不可用"}</span>
                      ) : null}
                      <span className={styles.expandIcon} aria-hidden="true">
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M14 4h6v6m0-6-6 6M4 14v6h6m-6 0 6-6" />
                        </svg>
                      </span>
                    </span>
                    <span className={styles.cardHeading}>
                      <span className={styles.cardTitle}>{asset.title}</span>
                      <time dateTime={asset.createdAt}>
                        {new Date(asset.createdAt).toLocaleDateString("zh-CN")}
                      </time>
                    </span>
                  </button>
                  <div className={styles.cardInfo}>
                    <p
                      title={asset.projects
                        .map((project) => project.name)
                        .join("、")}
                    >
                      {asset.projects[0]?.name}
                      {asset.projects.length > 1
                        ? ` 等 ${asset.projects.length} 个项目`
                        : ""}
                      {asset.archived ? "（已归档）" : ""}
                    </p>
                    <AssetRating
                      asset={asset}
                      busy={busy.has(asset.id)}
                      onRate={(item, rating) => void rate(item, rating)}
                    />
                  </div>
                </article>
              ))}
        </div>
        {!query.isPending && !query.isError && !searching && !files.length ? (
          <section className={styles.empty}>
            <span className={styles.emptyIcon}>
              {filters.kind === "all" ? <WorkspaceToolIcon name="assets" size={30} /> : <FileIcon kind={filters.kind} />}
            </span>
            <h2>{filtered ? "没有符合条件的资产" : "还没有设计资产"}</h2>
            {filtered ? (
              <Button
                onClick={() =>
                  changeFilter({
                    kind: "all",
                    source: "all",
                    rating: "all",
                    q: "",
                  })
                }
              >
                清除筛选
              </Button>
            ) : (
              <Button onClick={() => void router.push("/")}>
                回到首页开始创作
              </Button>
            )}
          </section>
        ) : null}
        {query.hasNextPage && !searching ? (
          <div className={styles.more}>
            <Button
              loading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              加载更多资产
            </Button>
          </div>
        ) : null}
        <p role="status" className={styles.status}>
          {!selected ? notice : ""}
        </p>
      </div>
      {selected ? (
        <Dialog
          open={previewOpen}
          label={`资产预览 · ${selected.title}`}
          className={styles.dialog}
          returnFocusSelector={selectedIndex >= 0 ? `[data-asset-preview="${CSS.escape(selected.id)}"]` : '[aria-label="搜索资产"]'}
          onClose={closePreview}
          onAfterClose={() => setSelected(null)}
        >
          <header className={styles.previewHeader} onKeyDown={handlePreviewKey}>
            <h2 aria-live="polite">{selected.title}</h2>
            <div className={styles.previewControls}>
              <div role="group" aria-label="浏览筛选结果" className={styles.previewPager}>
                <IconButton label="上一件资产" variant="ghost" aria-keyshortcuts="ArrowLeft"
                  aria-disabled={previousIndex < 0} onClick={() => void turnPreview(-1)}>
                  <PreviewArrow direction="previous" />
                </IconButton>
                <span role="status">{query.isFetchingNextPage ? "加载中…" : selectedIndex >= 0
                  ? `${selectedIndex + 1} / ${counts?.[filters.kind] ?? files.length}` : "已移出列表"}</span>
                <IconButton label="下一件资产" variant="ghost" aria-keyshortcuts="ArrowRight"
                  aria-disabled={!files[nextIndex] && (!query.hasNextPage || query.isFetching || searching)}
                  onClick={() => void turnPreview(1)}>
                  <PreviewArrow direction="next" />
                </IconButton>
              </div>
              <Button data-autofocus onClick={closePreview}>关闭预览</Button>
            </div>
          </header>
          <div className={styles.previewLayout} onKeyDown={handlePreviewKey}>
            <div className={styles.previewStage}>
              {expiry(selected) || selected.status !== "ready" ? (
                <div className={styles.empty}>
                  <FileIcon kind={selected.kind} />
                  <p>
                    {expiry(selected) ? `文件${expiry(selected)}。` : "文件暂不可用。"}
                  </p>
                </div>
              ) : (
                <AssetContent key={selected.id} asset={selected} onInspect={(source, keyboard) => {
                  pageTurn.current = null;
                  setDetailView({ source, keyboard });
                }} />
              )}
            </div>
            <aside className={styles.details}>
              <div className={styles.detailRating}>
                <h3>个人评级</h3>
                <AssetRating
                  asset={selected}
                  showScale
                  busy={busy.has(selected.id)}
                  onRate={(item, rating) => void rate(item, rating)}
                />
              </div>
              <dl>
                <div>
                  <dt>来源</dt>
                  <dd>
                    {
                      sources.find((source) => source.value === selected.source)
                        ?.label
                    }
                  </dd>
                </div>
                <div>
                  <dt>创建时间</dt>
                  <dd>
                    {new Date(selected.createdAt).toLocaleString("zh-CN")}
                  </dd>
                </div>
                {selected.width && selected.height ? (
                  <div>
                    <dt>尺寸</dt>
                    <dd>
                      {selected.width} × {selected.height}
                    </dd>
                  </div>
                ) : null}
                {selected.sizeBytes !== null ? (
                  <div>
                    <dt>文件大小</dt>
                    <dd>{(selected.sizeBytes / 1024 / 1024).toFixed(2)} MB</dd>
                  </div>
                ) : null}
                {selected.durationMs !== null ? (
                  <div>
                    <dt>时长</dt>
                    <dd>{Math.round(selected.durationMs / 1000)} 秒</dd>
                  </div>
                ) : null}
              </dl>
              {selected.projects.length > 0 && <div>
                <h3>关联项目</h3>
                {selected.projects.map((project) => (
                  <button
                    className={styles.projectLink}
                    key={project.id}
                    onClick={() => void router.push(`/${project.id}`)}
                  >
                    <WorkspaceToolIcon name="projects" size={16} />
                    <span>{project.name}{project.archived ? "（已归档）" : ""}</span>
                  </button>
                ))}
              </div>}
              <div className={styles.detailActions}>
                {error ? <Notice tone="error">{error}</Notice> : null}
                <p role="status" className={styles.status}>{notice}</p>
                <Button
                  variant="primary"
                  disabled={
                    downloadBusy ||
                    Boolean(expiry(selected)) ||
                    selected.status !== "ready"
                  }
                  loading={downloadBusy}
                  onClick={() => void download(selected)}
                >
                  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
                  </svg>
                  下载原文件
                </Button>
                {exportProject && selected.contentUrl && !expiry(selected) && <Button
                  aria-haspopup="dialog"
                  id="asset-preview-export"
                  onClick={() => {
                    if (exporting || !selected.contentUrl) return;
                    pageTurn.current = null;
                    setExporting({ open: true, projectId: exportProject.id, source: {
                      type: "asset", assetId: selected.resourceId, name: selected.title, previewUrl: selected.contentUrl,
                    } });
                  }}>按规格导出</Button>}
                {selected.sourceHref ? (
                  <Button
                    onClick={() => {
                      if (selected.sourceHref)
                        void router.push(selected.sourceHref);
                    }}
                  >
                    {expiry(selected) ? "回到来源重新导出" : "查看来源"}
                  </Button>
                ) : (
                  <p>来源已不可用。</p>
                )}
              </div>
            </aside>
          </div>
        </Dialog>
      ) : null}
      {exporting && <BoardProjectContext.Provider value={exporting.projectId}>
        <AssetExport open={exporting.open} source={exporting.source} returnFocusSelector="#asset-preview-export"
          onClose={() => setExporting(current => current && { ...current, open: false })}
          onAfterClose={() => setExporting(null)} />
      </BoardProjectContext.Provider>}
      {detailView && selected?.contentUrl && !expiry(selected) && (
        <PicturePreview
          pictures={[{ id: selected.id, name: selected.title, src: selected.contentUrl }]}
          sourceElement={detailView.source}
          keyboardOpened={detailView.keyboard}
          onClose={() => setDetailView(null)}
        />
      )}
    </main>
  );
}
function PreviewArrow({ direction }: { direction: "previous" | "next" }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d={direction === "previous" ? "m10 3-5 5 5 5" : "m6 3 5 5-5 5"} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}
function AssetContent({ asset, onInspect }: {
  asset: LibraryAsset;
  onInspect: (source: HTMLElement, keyboard: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  if (failed)
    return (
      <div className={styles.empty} role="alert">
        <p>预览暂时无法读取。</p>
        <Button
          onClick={() => {
            setAttempt((value) => value + 1);
            setFailed(false);
          }}
        >
          重试预览
        </Button>
      </div>
    );
  const src = asset.contentUrl
    ? `${asset.contentUrl}${attempt ? `?retry=${attempt}` : ""}`
    : undefined;
  if (asset.kind === "image") {
    return (
      <TooltipButton type="button" className={styles.inspectImage} aria-label={`放大查看 ${asset.title}`}
        title="放大查看" onClick={(event) => onInspect(event.currentTarget, event.detail === 0)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={attempt} src={src} alt={asset.title} onError={() => setFailed(true)} />
      </TooltipButton>
    );
  }
  if (asset.kind === "video")
    return (
      <video
        key={attempt}
        controls
        preload="metadata"
        src={src}
        aria-label={asset.title}
        onError={() => setFailed(true)}
      />
    );
  if (asset.kind === "audio")
    return (
      <div className={styles.audioPreview}>
        <FileIcon kind="audio" />
        <audio
          key={attempt}
          controls
          preload="metadata"
          src={src}
          aria-label={asset.title}
          onError={() => setFailed(true)}
        />
      </div>
    );
  return (
    <div className={styles.empty}>
      <FileIcon kind="document" />
      <p>下载文档后查看完整内容。</p>
    </div>
  );
}
