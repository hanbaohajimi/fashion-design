"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Button } from "../../../components/ui";
import { useDraftScope } from "../../../components/drafts/use-persistent-draft";
import { fetchDesignProcess } from "../generation/generation-api";
import { buildDesignProcess, type PlacedProcessNode } from "./design-process-graph";
import { DesignProcessCanvas } from "./DesignProcessCanvas";
import { ImageComparison } from "./ImageComparison";
import { ImageViewer } from "./ImageViewer";
import { WorkspaceIcon } from "./WorkspaceIcon";
import type { WorkflowNode } from "./workflow-api";
import styles from "./design-process.module.css";

const noop = () => {};
const none = { annotations: [], comments: [] };
const pen = { kind: "pen" as const, color: "#000000", width: 1, text: "" };

export function WorkflowDesignProcess({ assetId, title, candidates, onClose, onReview, onSource }: {
  readonly assetId: string;
  readonly title: string;
  readonly candidates: readonly WorkflowNode[];
  readonly onClose: () => void;
  readonly onReview?: (() => void) | undefined;
  readonly onSource?: (() => void) | undefined;
}) {
  const scope = useDraftScope();
  const path = useQuery({
    queryKey: ["design-process", scope?.accountId, assetId],
    queryFn: ({ signal }) => fetchDesignProcess(assetId, signal),
  });
  const graph = useMemo(() => {
    if (!path.data) return null;
    const titles = new Map(candidates.flatMap((node) =>
      typeof node.payload.assetId === "string" ? [[node.payload.assetId, node.title] as const] : [],
    ));
    return buildDesignProcess(path.data, title, titles);
  }, [candidates, path.data, title]);
  const [review, setReview] = useState<{ mode: "preview" | "compare"; node: PlacedProcessNode } | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previewBack = useRef<HTMLButtonElement>(null);
  const returnTarget = useRef<HTMLButtonElement | null>(null);
  const viewMode = review?.mode;
  useEffect(() => {
    if (viewMode === "preview") previewBack.current?.focus({ preventScroll: true });
    else if (!viewMode) (returnTarget.current ?? back.current)?.focus({ preventScroll: true });
  }, [viewMode]);

  const openReview = (event: MouseEvent<HTMLButtonElement>, node: PlacedProcessNode, mode: "preview" | "compare") => {
    returnTarget.current = event.currentTarget;
    setZoom(null);
    setReview({ mode, node });
  };
  const image = review?.node.image;
  return (
    <section aria-label="设计过程" className={styles.process} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (review) setReview(null);
      else onClose();
    }}>
      <div className={styles.scene} hidden={Boolean(review)}>
        <header className={styles.header}>
          <Button ref={back} onClick={onClose}><WorkspaceIcon name="back" />返回图片</Button>
          <div className={styles.heading}>
            <h2>设计过程</h2>
            <span title={title}>{title}</span>
          </div>
          {onSource ? <Button onClick={onSource}>返回来源图片</Button> : null}
          {onReview ? <Button onClick={onReview}><WorkspaceIcon name="review" />评审记录</Button> : null}
        </header>
        {path.isPending ? <div className={styles.status} role="status">正在读取设计过程…</div> : null}
        {path.isError ? <div className={styles.status} role="alert">
          <p>{path.error instanceof Error ? path.error.message : "设计过程读取失败"}</p>
          <Button onClick={() => void path.refetch()}>重新读取</Button>
        </div> : null}
        {graph ? <>
          {graph.incomplete ? <p className={styles.notice} role="status">部分历史记录不完整，已显示可查到的分支。</p> : null}
          <DesignProcessCanvas graph={graph}
            onPreview={(event, node) => openReview(event, node, "preview")}
            onCompare={(event, node) => openReview(event, node, "compare")} />
        </> : null}
      </div>
      {review?.mode === "preview" && image ? <section className={styles.preview} aria-label="设计图片预览">
        <header className={styles.header}>
          <Button ref={previewBack} onClick={() => setReview(null)}><WorkspaceIcon name="back" />返回设计过程</Button>
          <div className={styles.heading}><h2 title={review.node.title}>{review.node.title}</h2></div>
          {image.versionId && image.versionId !== assetId ? <Button onClick={() => setReview({ ...review, mode: "compare" })}>
            <WorkspaceIcon name="compare" />与当前图对比
          </Button> : null}
        </header>
        <div className={styles.previewImage}>
          <ImageViewer url={image.url} title={review.node.title} zoom={zoom} onZoom={setZoom} onSize={noop}
            {...none} mode="view" pen={pen} onAnnotation={noop} onPoint={noop} />
        </div>
      </section> : null}
      {review?.mode === "compare" && image?.versionId ? <ImageComparison
        current={{ id: assetId, title }}
        choices={[{ id: image.versionId, title: review.node.title }]}
        onClose={() => setReview(null)}
        backLabel="返回设计过程"
        readOnly
      /> : null}
    </section>
  );
}
