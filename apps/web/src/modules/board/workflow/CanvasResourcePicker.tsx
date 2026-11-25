"use client";
/* eslint-disable @next/next/no-img-element -- Authorized project resource previews. */
import { useEffect, useRef, useState } from "react";
import {
  canvasMediaPayloadSchema,
  type CanvasCreation,
  type ProjectGeneratedFile,
} from "@fashion/shared";
import {
  Button,
  EmptyState,
  Notice,
  Skeleton,
  UploadInput,
} from "../../../components/ui";
import { SearchField } from "../../../components/SearchField";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import { WorkflowDialog } from "./WorkflowDialog";
import { useGeneratedFiles } from "./use-generated-files";
import { useSearchQuery } from "../../projects/use-search-query";
import { useAuth } from "../../auth/AuthProvider";
import { nodeImageUrl } from "./workflow-graph";
import type { WorkflowGraph, WorkflowNode } from "./workflow-api";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { CanvasUploadProgress } from "./CanvasUploadProgress";
import { useCanvasUploadBatch, type CanvasUploadAttempt, type CanvasUploadCache } from "./use-canvas-upload-batch";
import styles from "./node-entry.module.css";
import panel from "./canvas-panel.module.css";

export type CanvasResourceChoice =
  { node: WorkflowNode } | { file: ProjectGeneratedFile };
export function CanvasResourcePicker({
  projectId,
  graph,
  kind,
  initialTab,
  onClose,
  onChoose,
  onUpload,
  uploadTarget = "canvas",
  uploadCache,
  creations,
  pending,
  importing = false,
  onRetry,
}: {
  projectId: string;
  graph: WorkflowGraph;
  kind: "all" | "video";
  initialTab: "upload" | "existing";
  onClose: () => void;
  onChoose: (choice: CanvasResourceChoice) => Promise<void>;
  onUpload: (attempt: CanvasUploadAttempt) => Promise<unknown>;
  uploadTarget?: string;
  uploadCache?: CanvasUploadCache;
  creations: readonly CanvasCreation[];
  pending: boolean;
  importing?: boolean;
  onRetry: () => Promise<unknown>;
}) {
  const [tab, setTab] = useState(initialTab);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "image" | "video" | "text">(
    kind === "video" ? "video" : "all",
  );
  const { session } = useAuth();
  const searchState = useSearchQuery(search);
  const fileKind = tab === "existing" && filter !== "text" ? filter : null;
  const list = useGeneratedFiles(session?.user.id, projectId, fileKind, search.trim(), !searchState.pending);
  const files = list.data?.pages.flatMap(page => page.items) ?? [];
  const loading = Boolean(fileKind && (searchState.pending || list.isPending || list.isFetching));
  const [actionError, setError] = useState("");
  const error = actionError || list.error?.message;
  const [choosing, setBusy] = useState(false);
  const batch = useCanvasUploadBatch(session ? JSON.stringify(["canvas-upload", session.user.id, projectId, "picker", uploadTarget]) : null,
    uploadCache, async attempt => { await onUpload(attempt); }, onClose);
  const busy = choosing || Boolean(batch.active);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const active = useRef(true),
    lock = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const creationById = new Map(creations.map(creation => [creation.id, creation]));
  const candidates = graph.nodes.filter((node) => {
    if (
      node.kind !== "asset" ||
      node.type === "legacy" ||
      ["pending", "running", "failed", "proposed"].includes(node.status)
    )
      return false;
    const creationId = node.payload.canvasCreationId;
    const owner = typeof creationId === "string" ? creationById.get(creationId) : undefined;
    if (owner && owner.currentResultNodeId !== node.id) return false;
    const media = canvasMediaPayloadSchema.safeParse(node.payload);
    const type =
      media.success && media.data.mediaKind === "video"
        ? "video"
        : nodeImageUrl(node)
          ? "image"
          : typeof node.payload.text === "string" && node.payload.text.trim()
            ? "text"
            : "other";
    return (
      type !== "other" &&
      (kind !== "video" || type === "video") &&
      (filter === "all" || type === filter) &&
      node.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())
    );
  });
  const rows = [
    ...new Map(
      candidates.map((node) => [
        String(node.payload.assetId ?? node.payload.mediaId ?? node.id),
        node,
      ]),
    ).values(),
  ];
  const placedIds = new Set(rows.flatMap(node => [node.payload.assetId, node.payload.mediaId]));
  const generated = [...new Map(files.map(file => [file.id, file])).values()].filter(
    (file) =>
      ["image", "video"].includes(file.kind) &&
      (kind !== "video" || file.kind === "video") &&
      (filter === "all" || file.kind === filter) &&
      !placedIds.has(file.resourceId),
  );
  const choose = async (choice: CanvasResourceChoice) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await onChoose(choice);
      if (active.current) onClose();
    } catch (cause) {
      if (active.current)
        setError(
          cause instanceof Error ? cause.message : "资源导入未确认，请重试",
        );
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  };
  const title = kind === "video" ? "添加视频" : "添加资源";
  const retryImport = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await onRetry();
      if (active.current && !batch.rows.length) onClose();
    } catch (cause) {
      if (active.current)
        setError(cause instanceof Error ? cause.message : "仍未确认");
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  };
  const upload = (files: readonly File[]) => {
    if (!lock.current && !pending) { setError(""); batch.select(files); }
  };
  return (
    <WorkflowDialog label={title} onClose={onClose} className={panel.picker}>
      <section className={panel.frame}>
        <CanvasPanelHeader
          title={title}
          closeLabel="关闭资源选择"
          onClose={onClose}
        />
        <div className={`${panel.body} ${styles.resources}`}>
          <nav aria-label="资源来源">
            <Button
              disabled={busy}
              aria-pressed={tab === "upload"}
              onClick={() => setTab("upload")}
            >
              上传
            </Button>
            <Button
              disabled={busy}
              aria-pressed={tab === "existing"}
              onClick={() => setTab("existing")}
            >
              本项目已有资源
            </Button>
          </nav>
          {error ? (
            <Notice
              tone="error"
              action={
                tab === "existing" ? (
                  <Button onClick={() => {
                    setError("");
                    if (fileKind) void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch());
                  }}>
                    重新读取
                  </Button>
                ) : null
              }
            >
              {error}
            </Notice>
          ) : null}
          {pending && !busy && !importing ? (
            <Notice
              tone="warning"
              action={
                <Button onClick={() => void retryImport()}>确认上次导入</Button>
              }
            >
              上一次导入尚未确认。
            </Notice>
          ) : null}
          {tab === "upload" ? (
            <div className={styles.upload} onDragOver={event => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }} onDrop={event => {
              if (!event.dataTransfer.files.length) return;
              event.preventDefault(); event.stopPropagation();
              if (busy || pending || lock.current) return;
              const files = [...event.dataTransfer.files];
              if (kind === "video" && files.length > 1) { setError("此节点每次只能添加一个视频"); return; }
              upload(files);
            }}>
              <WorkspaceIcon name={kind === "video" ? "video" : "image"} />
              <UploadInput
                label={busy ? "正在导入…" : batch.rows.length ? "重选待上传文件" : "选择文件"}
                aria-label="选择上传资源"
                showFileName={false}
                multiple={kind === "all"}
                disabled={busy || pending || Boolean(batch.rows.length && !batch.missingFiles)}
                accept={
                  kind === "video"
                    ? "video/mp4,video/webm"
                    : "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,video/mp4,video/webm"
                }
                onChange={(event) => {
                  const selected = [...(event.currentTarget.files ?? [])];
                  event.currentTarget.value = "";
                  upload(selected);
                }}
              />
              {batch.rows.length ? <CanvasUploadProgress batch={batch} disabled={pending || choosing} /> : (
                <p>
                  {kind === "video"
                    ? "MP4、WebM，最大 100 MB"
                    : "图片最大 50 MB，MP4 或 WebM 视频最大 100 MB"}
                </p>
              )}
            </div>
          ) : (
            <>
              <SearchField
                disabled={busy}
                aria-label="搜索已有资源"
                placeholder="搜索本项目资源"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onCompositionStart={searchState.onCompositionStart}
                onCompositionEnd={searchState.onCompositionEnd}
              />
              {kind === "all" ? (
                <nav aria-label="资源类型">
                  {(
                    [
                      ["all", "全部"],
                      ["image", "图片"],
                      ["video", "视频"],
                      ["text", "文本"],
                    ] as const
                  ).map(([value, label]) => (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      key={value}
                      aria-pressed={filter === value}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </nav>
              ) : null}
              <div className={styles.resourceGrid} aria-busy={loading}>
                {rows.map((node) => (
                  <button
                    type="button"
                    key={node.id}
                    disabled={busy || pending}
                    onClick={() => void choose({ node })}
                  >
                    {nodeImageUrl(node) ? (
                      <img src={nodeImageUrl(node)} alt="" loading="lazy" />
                    ) : (
                      <WorkspaceIcon
                        name={node.type === "media" ? "video" : "text_edit"}
                      />
                    )}
                    <span title={node.title}>{node.title}</span>
                  </button>
                ))}
                {generated.map((file) => (
                  <button
                    type="button"
                    key={file.id}
                    disabled={
                      busy || pending ||
                      file.status !== "ready" ||
                      Boolean(
                        file.expiresAt && Date.parse(file.expiresAt) <= now,
                      )
                    }
                    onClick={() => void choose({ file })}
                  >
                    {file.kind === "image" && file.previewUrl ? (
                      <img src={file.previewUrl} alt="" loading="lazy" />
                    ) : (
                      <WorkspaceIcon
                        name={file.kind === "video" ? "video" : "image"}
                      />
                    )}
                    <span title={file.title}>{file.title}</span>
                    {file.status !== "ready" ? <small>文件不可用</small> : null}
                  </button>
                ))}
              </div>
              {!error && loading && !rows.length && !generated.length ? (
                <Skeleton label="正在读取资源" />
              ) : !error && !rows.length && !generated.length ? (
                <EmptyState title="没有匹配的资源">
                  可调整搜索或从本地上传。
                </EmptyState>
              ) : null}
              {list.hasNextPage && !list.isFetchNextPageError ? (
                <Button
                  loading={loading}
                  disabled={busy || loading}
                  onClick={() => void list.fetchNextPage({ cancelRefetch: false })}
                >
                  读取更多
                </Button>
              ) : null}
            </>
          )}
        </div>
      </section>
    </WorkflowDialog>
  );
}
