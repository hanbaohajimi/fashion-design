"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useSearchParams } from "next/navigation";
import type { Editor } from "tldraw";
import { Button, ImagePreview } from "../../../components/ui";
import { fetchStudio } from "../../studio/studio-api";
import { useCanvasCommand } from "./use-canvas-command";
import type { WorkflowGraph } from "./workflow-api";
import styles from "./workflow-canvas.module.css";

/** A missing linked source is a recoverable entry point, not a silent jump to an empty canvas. */
export function CanvasSourceRecovery({
  projectId,
  graph,
  canPlace,
  onPlaced,
  editor,
}: {
  projectId: string;
  graph: WorkflowGraph;
  canPlace: boolean;
  onPlaced: (graph: WorkflowGraph, nodeId: string) => Promise<void>;
  editor: Editor | null;
}) {
  const query = useSearchParams();
  const assetId = query.get("assetId");
  if (!assetId) return null;
  return (
    <SourceRecovery
      key={`${projectId}:${assetId}`}
      projectId={projectId}
      graph={graph}
      canPlace={canPlace}
      onPlaced={onPlaced}
      assetId={assetId}
      editor={editor}
    />
  );
}

function SourceRecovery({
  projectId,
  graph,
  canPlace,
  onPlaced,
  assetId,
  editor,
}: {
  projectId: string;
  graph: WorkflowGraph;
  canPlace: boolean;
  onPlaced: (graph: WorkflowGraph, nodeId: string) => Promise<void>;
  assetId: string;
  editor: Editor | null;
}) {
  const subscribe = useCallback(
    (changed: () => void) =>
      editor ? editor.store.listen(changed, { scope: "document" }) : () => {},
    [editor],
  );
  const snapshot = useCallback(
    () =>
      editor
        ? editor
            .getCurrentPageShapes()
            .some(
              (shape) =>
                "assetId" in shape.props && shape.props.assetId === assetId,
            )
        : undefined,
    [assetId, editor],
  );
  const placed = useSyncExternalStore(subscribe, snapshot, () => undefined);
  const missing =
    !graph.nodes.some((node) => node.payload.assetId === assetId) ||
    placed === false;
  const command = useCanvasCommand(
    projectId,
    `image-source:${assetId}`,
  );
  const [source, setSource] = useState<{
    title: string;
    canEdit: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const active = useRef(false);
  const requestKey = `${projectId}:${assetId}`;
  const visible =
    (missing || Boolean(command.pending)) && dismissed !== requestKey;
  const loading = visible && !source && !error;
  useEffect(() => {
    active.current = true;
    if (!visible)
      return () => {
        active.current = false;
      };
    const controller = new AbortController();
    void fetchStudio(projectId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        if (!data.assets.some(asset => asset.id === assetId)) {
          setError("原图已无法访问。");
          return;
        }
        setSource({ title: "历史图片", canEdit: data.capabilities.edit });
      },
      () => {
        if (!controller.signal.aborted)
          setError("暂时无法读取原图，请重试。");
      },
    );
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [assetId, projectId, visible, attempt]);

  const place = async () => {
    if (!source || busy || !canPlace || !source.canEdit || !assetId) return;
    setBusy(true);
    setError(null);
    try {
      const pending = await command.getPending();
      const result = await command.execute(
        pending
          ? undefined
          : {
              type: "create_material",
              mutationId: crypto.randomUUID(),
              clientMaterialId: crypto.randomUUID(),
              materialType: "candidate",
              title: source.title,
              payload: {
                assetId,
                imageUrl: `/api/design-assets/${encodeURIComponent(assetId)}/content`,
              },
            },
      );
      if (active.current) await onPlaced(result.graph, result.nodeId);
    } catch (cause) {
      if (active.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "主图尚未放入白板，请重试原操作。",
        );
    } finally {
      if (active.current) setBusy(false);
    }
  };
  if (!visible || !assetId) return null;
  return (
    <aside aria-label="白板来源图片" className={styles.sourceRecovery}>
      <strong>
        {command.pending ? "主图放置结果待确认" : "这张主图还不在当前白板中"}
      </strong>
      {source ? (
        <div className={styles.sourcePreview}>
          <ImagePreview
            src={`/api/design-assets/${encodeURIComponent(assetId)}/content`}
            alt={source.title}
          />
          <span>
            {source.title}
          </span>
        </div>
      ) : null}
      <p>
        {loading
          ? "正在读取原图…"
          : source?.canEdit && canPlace
            ? "放入白板后可以继续编辑。"
            : "可在此预览原图。"}
      </p>
      {error ? <p role="alert">{error}</p> : null}
      <div className={styles.sourceActions}>
        {source?.canEdit && canPlace ? (
          <Button loading={busy} onClick={() => void place()}>
            {command.pending ? "继续确认放置" : "放入白板继续编辑"}
          </Button>
        ) : null}
        {error && !source ? (
          <Button
            onClick={() => {
              setError(null);
              setAttempt((value) => value + 1);
            }}
          >
            重新读取
          </Button>
        ) : null}
        <Button disabled={busy} onClick={() => setDismissed(requestKey)}>
          暂时收起
        </Button>
      </div>
    </aside>
  );
}
