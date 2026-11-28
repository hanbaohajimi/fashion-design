"use client";

import { useState, type CSSProperties } from "react";
import { Button } from "../../../components/ui";
import { useSerialPolling } from "../../use-serial-polling";
import { AssistantStopGeneration } from "./AssistantStopGeneration";
import { fetchWorkflowNodeHistory, type WorkflowAttempt } from "./workflow-api";
import type { ImageAspectRun } from "./image-aspect";
import styles from "./image-workspace.module.css";
import markupStyles from "./image-markup.module.css";

export function ImageAspectPreview({ run, projectId, status, active, canEdit, prompt, onBack, onRetry }: {
  run: ImageAspectRun;
  projectId: string;
  status: string | undefined;
  active: boolean;
  canEdit: boolean;
  prompt: string;
  onBack: () => void;
  onRetry: () => void;
}) {
  const [attempt, setAttempt] = useState<WorkflowAttempt | null>(null);
  const finished = attempt && ["completed", "failed", "moderation_failed", "canceled"].includes(attempt.status);
  const polling = useSerialPolling(run.nodeId ?? "", active && !!run.nodeId && !finished, 4000, async signal => {
    if (!run.nodeId) return;
    const history = await fetchWorkflowNodeHistory(projectId, run.nodeId, signal);
    signal.throwIfAborted();
    setAttempt(history.items[0] ?? null);
  });
  const refresh = () => {
    polling.retry();
    window.dispatchEvent(new Event("fashion-workflow:refresh"));
  };
  const canceled = status === "canceled" || attempt?.status === "canceled";
  const failed = status === "failed" || attempt?.status === "failed" || attempt?.status === "moderation_failed";
  const ready = status === "completed" || attempt?.status === "completed";
  let message = `正在生成 ${run.preset.ratio} 新版本`;
  if (canceled) message = "已停止调整画幅";
  else if (failed) message = attempt?.error || "画幅调整失败";
  else if (ready) message = "正在载入新版本";
  else if (!run.nodeId) message = "正在提交画幅调整";
  else if (status === "queued") message = "画幅调整正在排队";

  return <section className={styles.aspectPreview} aria-label="画幅生成预览">
    <div className={styles.aspectStage}>
      <div className={styles.aspectFrame} style={{ "--aspect": run.preset.width / run.preset.height } as CSSProperties}>
        <span role="status">{message}</span>
      </div>
    </div>
    <div className={styles.aspectActions}>
      <Button size="small" onClick={onBack} disabled={!run.nodeId}>返回原图</Button>
      {canEdit && (failed || canceled) ? <Button size="small" onClick={onRetry}>重试调整画幅</Button> : null}
      {polling.error || ready ? <Button size="small" onClick={refresh}>刷新生成状态</Button> : null}
    </div>
    {canEdit && !failed && !canceled ? <div className={`${markupStyles.composer} ${styles.aspectComposer}`}>
      <textarea rows={1} aria-label="局部修改说明" value={prompt} readOnly />
      {attempt?.generationTaskId && !ready
        ? <AssistantStopGeneration taskIds={[attempt.generationTaskId]} onRefresh={refresh}
            icon={<span className={styles.stopGlyph} aria-hidden="true" />} />
        : null}
    </div> : null}
  </section>;
}
