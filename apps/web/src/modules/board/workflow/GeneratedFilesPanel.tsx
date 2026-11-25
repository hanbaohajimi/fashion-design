"use client";

import { useEffect, useRef, useState } from "react";
import type { GeneratedFileFilter, ProjectGeneratedFile } from "@fashion/shared";
import { Button, Dialog, EmptyState, ImagePreview, Notice, SegmentedControl, Skeleton } from "../../../components/ui";
import { SearchField } from "../../../components/SearchField";
import { useAuth } from "../../auth/AuthProvider";
import { FileDownloadError, fileExpiryLabel } from "../../file-download";
import { DesignPathPanel } from "../generation/DesignPathPanel";
import { FittingRoomSourceActions } from "../../studio/fitting-room/FittingRoomSourceActions";
import { downloadGeneratedFile, generatedFileSize } from "./generated-files-api";
import { useGeneratedFiles } from "./use-generated-files";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import panel from "./canvas-panel.module.css";
import styles from "./generated-files.module.css";
import { useGeneratedFilePlacement } from "./use-generated-file-placement";
import type { runCanvasCommand } from "./canvas-api";
import { generatedFileIdForNode } from "./canvas-placements";

const filters = [
  { value: "all", label: "全部" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "音频" },
  { value: "document", label: "文档" },
] as const;
const kindLabels = { image: "图片", video: "视频", audio: "音频", document: "文档" };
const dateFormatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
type Props = {
  projectId: string; onClose: () => void; onLocate: (fileId: string, preferredNodeId: string | null) => boolean;
  canPlace?: boolean;
  isPlaced?: (fileId: string) => boolean;
  onPreparePlacement?: () => Promise<{ x: number; y: number }>;
  onPlaced?: (result: Awaited<ReturnType<typeof runCanvasCommand>>) => Promise<void>;
};
type PlacedFile = { fileId: string; nodeId: string };

export function GeneratedFilesPanel(props: Props) {
  const { session } = useAuth();
  return session ? <GeneratedFilesContent key={`${session.user.id}:${props.projectId}`} {...props} accountId={session.user.id} /> : null;
}

function GeneratedFilesContent({ projectId, accountId, onClose, onLocate, canPlace = false, isPlaced, onPreparePlacement, onPlaced }: Props & { accountId: string }) {
  const [kind, setKind] = useState<GeneratedFileFilter>("all");
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [selected, setSelected] = useState<ProjectGeneratedFile | null>(null);
  const [pathOpen, setPathOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<{ id: string; message: string } | null>(null);
  const [goneExports, setGoneExports] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [placementPreparing, setPlacementPreparing] = useState(false);
  const [placementError, setPlacementError] = useState<string | null>(null);
  const [lastPlaced, setLastPlaced] = useState<PlacedFile | null>(null);
  const [placedFiles, setPlacedFiles] = useState<ReadonlyMap<string, PlacedFile>>(new Map());
  const active = useRef(true);
  const placingFile = useRef<string | null>(null);
  const placement = useGeneratedFilePlacement(projectId, async result => {
    if (!onPlaced) throw new Error("当前白板尚未就绪，请返回后重试。");
    await onPlaced(result);
    if (!active.current) return;
    const fileId = generatedFileIdForNode(result.graph.nodes.find(node => node.id === result.nodeId));
    const original = placingFile.current;
    if (fileId && original) {
      // Restoring an archived asset creates a different file. Keep that exact receipt.
      const target = { fileId, nodeId: result.nodeId };
      setLastPlaced(target);
      setPlacedFiles(previous => new Map(previous).set(original, target));
    }
    setNotice("已放入白板，可关闭列表继续编辑。");
  });
  const flight = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const query = useGeneratedFiles(accountId, projectId, kind, q);
  useEffect(() => { const timer = setTimeout(() => setQuery(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [kind, q]);
  useEffect(() => {
    active.current = true;
    const cancel = () => { flight.current?.abort(); };
    window.addEventListener("fashion:session-changed", cancel);
    return () => { active.current = false; cancel(); window.removeEventListener("fashion:session-changed", cancel); };
  }, []);
  useEffect(() => { if (selected) previewHeading.current?.focus({ preventScroll: true }); }, [selected]);
  const files = [...new Map((query.data?.pages.flatMap(page => page.items) ?? []).map(file => [file.id, file])).values()];
  const nextExpiry = Math.min(...[...files, ...(selected ? [selected] : [])].flatMap(file => file.expiresAt && Date.parse(file.expiresAt) > now ? [Date.parse(file.expiresAt)] : []));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now()) + 20));
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  const expiry = (file: ProjectGeneratedFile) => fileExpiryLabel(file, now, goneExports);
  const place = async (file?: ProjectGeneratedFile) => {
    const pending = placement.pending?.command;
    const original = file?.id ?? (pending?.type === "place_generated_media" ? `runway:${pending.mediaId}` : pending ? `asset:${pending.assetId}` : null);
    if (placingFile.current || !original || !canPlace || !placement.ready) return;
    placingFile.current = original; setPlacementPreparing(true); setPlacementError(null);
    try {
      const position = await onPreparePlacement?.();
      if (!active.current) return;
      const mediaPosition = file?.domain === "runway" && position && window.innerWidth < 768
        ? { x: position.x - 155, y: position.y + 110 }
        : position;
      await placement.execute(file ? { assetId: file.resourceId, title: file.title, archived: file.archived, domain: file.domain === "runway" ? "runway" : "asset", ...(mediaPosition ? { position: mediaPosition } : {}) } : undefined);
    } catch (cause) { if (active.current) setPlacementError(cause instanceof Error ? cause.message : "放入白板尚未完成，请重试。"); }
    finally { placingFile.current = null; if (active.current) setPlacementPreparing(false); }
  };
  const download = async (file: ProjectGeneratedFile) => {
    if (flight.current) return;
    const controller = new AbortController(); flight.current = controller; setBusy(file.id); setDownloadError(null); setNotice("");
    try {
      await downloadGeneratedFile(projectId, file, controller);
      if (active.current && !controller.signal.aborted) setNotice("已交给浏览器下载，可在浏览器中查看进度。");
    } catch (cause) {
      if (active.current && !controller.signal.aborted) {
        if (file.domain === "export" && cause instanceof FileDownloadError && cause.status === 410) {
          setGoneExports(current => new Set(current).add(file.id));
        }
        setDownloadError({ id: file.id, message: cause instanceof Error ? cause.message : "下载暂未开始，请重试。" });
      }
    } finally { if (flight.current === controller) { flight.current = null; if (active.current) setBusy(null); } }
  };
  const close = () => { flight.current?.abort(); onClose(); };
  const back = () => {
    const id = selected?.id; setSelected(null); setPathOpen(false);
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-file-preview="${CSS.escape(id ?? "")}"]`)?.focus({ preventScroll: true }));
  };
  const locate = (fileId: string, nodeId: string | null) => {
    if (onLocate(fileId, nodeId)) close();
    else setNotice("当前画布中已没有这个结果的可见摆放，仍可在这里查看生成记录。");
  };
  const actions = (file: ProjectGeneratedFile) => {
    const placed = placedFiles.get(file.id);
    const visible = isPlaced?.(file.id);
    return <div className={styles.actions}>
    <button type="button" disabled={Boolean(busy || expiry(file)) || file.status === "unavailable"} onClick={() => void download(file)} aria-label={`下载 ${file.title}`}>
      <WorkspaceIcon name="download" />{busy === file.id ? "准备下载…" : expiry(file) ? `文件${expiry(file)}` : file.status === "unavailable" ? "暂不可下载" : "下载"}
    </button>
    {!placed && (file.nodeId || visible) ? <button type="button" onClick={() => locate(file.id, file.nodeId)}>定位到画布</button> : null}
    {placed ? <button type="button" onClick={() => locate(placed.fileId, placed.nodeId)}>查看已放入的{file.domain === "runway" ? "媒体" : "版本"}</button> : canPlace && ((file.domain === "asset" && file.kind === "image") || (file.domain === "runway" && ["video", "audio"].includes(file.kind))) && !visible ? <button type="button" disabled={!placement.ready || placementPreparing || placement.busy || Boolean(placement.pending) || file.status !== "ready"} onClick={() => void place(file)}>{file.domain === "asset" && file.archived ? "以新版本放入画布" : "放入画布"}</button> : null}
    {file.sourceHref ? <a href={file.sourceHref} onClick={close}>{expiry(file) ? "回到来源重新导出" : "查看来源"}</a> : null}
  </div>;
  };
  return <Dialog label="生成文件" onClose={() => selected ? back() : close()} returnFocusSelector='[data-guide="workspace-functions"]' className={panel.picker}>
    <div className={styles.shell} data-generated-files>
      <CanvasPanelHeader title="生成文件" closeLabel="关闭生成文件" onClose={close} />
      {placement.pending || placement.error || placementError || placementPreparing || lastPlaced ? <section className={styles.placement} aria-label="文件放置状态">
        {placement.pending ? <><span>{placement.pending.title} 的放置尚待确认</span>{canPlace ? <button type="button" disabled={placement.busy || placementPreparing} onClick={() => void place()}>{placement.busy || placementPreparing ? "正在放入画布…" : "继续确认放置"}</button> : <span>当前只能查看，请恢复编辑权限后继续。</span>}</> : placementPreparing ? <span role="status">正在准备白板…</span> : null}
        {placement.error || placementError ? <p role="alert">{placement.error ?? placementError}</p> : null}
        {!placement.ready && placement.error ? <button type="button" onClick={() => void placement.reload()}>重新读取放置记录</button> : null}
        {lastPlaced && !placement.pending ? <><span role="status">已放入白板</span><button type="button" onClick={() => { if (lastPlaced.fileId.startsWith("runway:")) close(); else locate(lastPlaced.fileId, lastPlaced.nodeId); }}>{lastPlaced.fileId.startsWith("runway:") ? "返回白板" : "查看已放入的图片"}</button></> : null}
      </section> : null}
      <div hidden={Boolean(selected)} className={styles.listView} inert={Boolean(selected)}>
        <div className={styles.controls}>
          <SearchField className={styles.search} value={search} maxLength={120}
            onChange={event => setSearch(event.target.value)} placeholder="名称、操作或文件编号" aria-label="查找生成文件" />
          <Button loading={query.isFetching} onClick={() => void query.refetch()}>刷新文件</Button>
        </div>
        <div className={styles.filters}>
          <SegmentedControl label="生成文件类型" options={filters} value={kind} onChange={setKind} />
        </div>
        <div ref={list} className={styles.list} aria-label="生成文件列表" aria-busy={query.isFetching}>
          {query.isPending ? <Skeleton label="正在读取生成文件" className={styles.loading} /> : null}
          {query.isError ? (
            <Notice tone="error" action={
              <Button loading={query.isFetching} onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>
                重试读取文件
              </Button>
            }>{query.error.message}</Notice>
          ) : null}
          {!query.isPending && !query.isError && !files.length ? (
            <EmptyState title={q ? "没有找到匹配的生成文件" : kind === "all" ? "项目还没有生成文件" : `暂无${kindLabels[kind]}文件`}>
              {!q && kind === "all" ? "画布 PNG 下载到本机。" : null}
            </EmptyState>
          ) : null}
          {files.map(file => <article key={file.id} className={styles.row} data-generated-file-id={file.id}>
            <button type="button" className={styles.previewButton} data-file-preview={file.id} aria-label={`预览 ${file.title}`} onClick={() => { setSelected(file); setPathOpen(false); }}>
              {file.previewUrl ? <ImagePreview src={file.previewUrl} alt="" retryable={false} revealOnLoad={false} /> : <span className={styles.fileKind}>{kindLabels[file.kind]}</span>}
            </button>
            <div className={styles.fileInfo}><button type="button" className={styles.title} onClick={() => { setSelected(file); setPathOpen(false); }}>{file.title}</button>
              <div className={styles.metadata}><span>{file.operation}</span><time dateTime={file.createdAt}>{dateFormatter.format(new Date(file.createdAt))}</time>{file.archived ? <span>已归档</span> : null}</div>
              <div className={styles.metadata}>{file.width && file.height ? <span>{file.width} × {file.height}</span> : null}{generatedFileSize(file.sizeBytes) ? <span>{generatedFileSize(file.sizeBytes)}</span> : null}{file.durationMs ? <span>{Math.round(file.durationMs / 1000)} 秒</span> : null}</div>
              {actions(file)}
              {file.domain === "export" && !file.sourceHref ? <p className={styles.rowError}>原来源已不可用，导出记录仍保留。</p> : null}
              {downloadError?.id === file.id ? <p role="alert" className={styles.rowError}>{downloadError.message}</p> : null}
            </div>
          </article>)}
          {query.hasNextPage && !query.isFetchNextPageError ? <button type="button" className={styles.more} disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "正在读取…" : "加载更多文件"}</button> : null}
        </div>
        <div className={styles.footer} role="status">{notice}</div>
      </div>
      {selected ? <div className={styles.detail}>
        <Button variant="ghost" onClick={back}><WorkspaceIcon name="back" />返回文件列表</Button>
        <h3 ref={previewHeading} tabIndex={-1}>{selected.title}</h3>
        <div className={styles.detailLayout}>
          <div className={styles.previewStage}>
            {selected.status !== "ready" || expiry(selected) ? (
              <p>{expiry(selected) ? `文件${expiry(selected)}，${selected.sourceHref ? "生成记录仍保留。请回到来源重新导出。" : "原来源已不可用，导出记录仍保留。"}` : "文件暂不可用，生成记录仍保留。"}</p>
            ) : selected.kind === "image" ? (
              <div className={styles.largePreview}><ImagePreview src={selected.contentUrl ?? undefined} alt={selected.title} revealOnLoad={false} /></div>
            ) : selected.kind === "video" || selected.kind === "audio" ? (
              <GeneratedMedia key={selected.id} file={selected} />
            ) : (
              <p>文档可下载后查看。</p>
            )}
          </div>
          <div className={styles.previewInfo}>
            <div className={styles.metadata}><span>{selected.operation}</span><time dateTime={selected.createdAt}>{dateFormatter.format(new Date(selected.createdAt))}</time>{selected.archived ? <span>已归档</span> : null}</div>
            {actions(selected)}
            {canPlace && selected.kind === "image" && selected.status === "ready" && !selected.archived &&
              (selected.domain === "asset" || selected.domain === "runway" && ["模特图", "服装图"].includes(selected.operation))
              ? <FittingRoomSourceActions projectId={projectId} canEdit
                source={{ kind: selected.domain, id: selected.resourceId }}
                garment={selected.domain === "asset" || selected.operation === "服装图"}
                model={selected.domain === "asset" || selected.operation === "模特图"} />
              : null}
            {downloadError?.id === selected.id ? <p role="alert" className={styles.rowError}>{downloadError.message}</p> : null}
            <p className={styles.previewStatus} role="status">{notice}</p>
            {selected.domain === "asset" ? (
              <Button variant="ghost" aria-expanded={pathOpen} onClick={() => setPathOpen(value => !value)}>
                {pathOpen ? "收起设计路径" : "查看设计路径"}
              </Button>
            ) : null}
          </div>
        </div>
        {selected.domain === "asset" && pathOpen ? <DesignPathPanel assetId={selected.resourceId} embedded /> : null}
      </div> : null}
    </div>
  </Dialog>;
}

function GeneratedMedia({ file }: { file: ProjectGeneratedFile }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  if (failed) return <div role="alert" className={styles.error}>媒体预览暂不可用。<button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>重试媒体预览</button></div>;
  const props = { controls: true, preload: "metadata", src: file.contentUrl ?? undefined, "aria-label": file.title, onError: () => setFailed(true) };
  return file.kind === "video" ? <video key={attempt} className={styles.media} {...props} /> : <audio key={attempt} {...props} />;
}
