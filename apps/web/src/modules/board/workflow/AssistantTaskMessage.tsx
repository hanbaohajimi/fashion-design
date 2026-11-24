"use client";

import { useRef, useState } from "react";
import { activeWorkflowToolKeySchema, retiredImageEditMessage, type WorkflowResultImage } from "@fashion/shared";
import { userFacingError } from "../../../components/user-facing-error";
import { executeWorkflowNode, type WorkflowGraph } from "./workflow-api";
import { AssistantStopGeneration } from "./AssistantStopGeneration";
import { AssistantResultGallery } from "./AssistantResultGallery";
import {
  assistantTaskState,
  imageDisplayTitle,
  isActiveAssistantTask,
  type AssistantTask,
} from "./assistant-transcript";
import { resultImageNode } from "./assistant-result-data";
import styles from "./assistant-task-message.module.css";

export function AssistantTaskMessage({
  task,
  graph,
  projectId,
  disabled,
  onRefresh,
  onOpen,
  onContinue,
  onCompare,
  onLocate,
}: {
  task: AssistantTask;
  graph: WorkflowGraph;
  projectId: string;
  disabled: boolean;
  onRefresh: () => void;
  onOpen: (image: WorkflowResultImage) => void;
  onContinue: (image: WorkflowResultImage) => void;
  onCompare: (images: readonly WorkflowResultImage[]) => void;
  onLocate: (id: string) => void;
}) {
  const state = assistantTaskState(task);
  const retryFlight = useRef(false);
  const retryRequest = useRef<{ nodeId: string; mutationId: string } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const toolId = task.progress?.toolNodeId ?? task.result?.toolNodeId;
  const tool = state === "failed" && !disabled
    ? graph.nodes.find(node => node.id === toolId && node.kind === "tool" && node.status === "failed")
    : undefined;
  const parameters = tool?.payload.params;
  const retryable = tool && activeWorkflowToolKeySchema.safeParse(tool.type).success &&
    !retiredImageEditMessage(tool.type, parameters && typeof parameters === "object" ? parameters as Record<string, unknown> : {}, tool.title);
  const retry = async () => {
    if (!tool || !retryable || retryFlight.current) return;
    retryFlight.current = true;
    setRetrying(true);
    setRetryError(null);
    if (retryRequest.current?.nodeId !== tool.id)
      retryRequest.current = { nodeId: tool.id, mutationId: crypto.randomUUID() };
    try {
      await executeWorkflowNode(projectId, tool.id, undefined, retryRequest.current.mutationId);
      retryRequest.current = null;
      onRefresh();
    } catch (error) {
      setRetryError(error instanceof Error ? error.message : "暂时无法重试执行");
    } finally {
      retryFlight.current = false;
      setRetrying(false);
    }
  };
  const taskId = task.executionId ?? task.activity?.runId ?? task.id;
  if (isActiveAssistantTask(task)) {
    const ids = task.progress?.cancelTaskIds;
    return ids?.length ? (
      <section className={styles.root} data-assistant-task={taskId}>
        <AssistantStopGeneration key={taskId} taskIds={ids} onRefresh={onRefresh} disabled={disabled} />
      </section>
    ) : null;
  }
  const failed = ["failed", "moderation_failed", "partial_failed"].includes(
    state,
  );
  const nodeIds = [
    ...new Set([
      ...(task.activity?.resultNodeIds ?? []),
      ...(task.activity?.resultNodeId ? [task.activity.resultNodeId] : []),
    ]),
  ];
  const outputNodes = nodeIds.flatMap(
    (id) => graph.nodes.find((node) => node.id === id) ?? [],
  );
  const domainImages: WorkflowResultImage[] = outputNodes.flatMap((node) =>
    typeof node.payload.assetId === "string" &&
    typeof node.payload.imageUrl === "string"
      ? [
          {
            nodeId: node.id,
            assetId: node.payload.assetId,
            title: imageDisplayTitle(node.title),
            width:
              typeof node.payload.width === "number"
                ? node.payload.width
                : null,
            height:
              typeof node.payload.height === "number"
                ? node.payload.height
                : null,
          },
        ]
      : [],
  );
  const result =
    task.result ??
    (domainImages.length &&
    ["completed", "partial_failed", "failed", "canceled"].includes(state)
      ? {
          version: 1 as const,
          executionId:
            task.executionId ?? `run:${task.activity?.runId ?? task.id}`,
          toolNodeId: task.activity?.creationId ?? task.id,
          status:
            state === "partial_failed"
              ? ("partial_failed" as const)
              : state === "failed"
                ? ("failed" as const)
                : state === "canceled"
                  ? ("canceled" as const)
                  : ("completed" as const),
          completedAt: task.activity?.updatedAt ?? null,
          attempts: { completed: domainImages.length, failed: 0, canceled: 0 },
          images: domainImages,
        }
      : null);
  const count = result?.images.length ?? 0;
  const textNode = outputNodes.find(
    (node) =>
      node.type === "reference_text" && typeof node.payload.text === "string",
  );
  const lastError = task.messages.findLast(message => message.error)?.error?.message;
  const failure = failed
    ? userFacingError(lastError, state === "partial_failed" ? "有些结果未能生成。" : "这次生成未能完成。")
    : null;
  const hasRequestDetails = Boolean(task.activity?.prompt || task.activity?.inputNodeIds.length);
  return (
    <section className={styles.root} data-assistant-task={taskId}>
      {failure ? <p className={styles.failure} role="alert">{failure}</p> : null}
      {state === "canceled" ? <p className={styles.outcome}>已停止生成。</p> : null}
      {result?.images.length ? (
        <AssistantResultGallery
          result={result}
          graph={graph}
          disabled={disabled}
          onOpen={onOpen}
          onContinue={onContinue}
          onCompare={onCompare}
          onLocate={(image) => {
            const node = resultImageNode(graph, image);
            if (node) onLocate(node.id);
          }}
        />
      ) : null}
      {textNode ? (
        <div className={styles.textResult}>
          <p>{String(textNode.payload.text)}</p>
          <button type="button" onClick={() => onLocate(textNode.id)}>
            查看画布
          </button>
        </div>
      ) : null}
      {!count && !textNode && outputNodes.length ? (
        <div className={styles.references}>
          {outputNodes.map((node) => (
            <button
              key={node.id}
              type="button"
              className={styles.textButton}
              onClick={() => onLocate(node.id)}
            >
              查看{imageDisplayTitle(node.title)}
            </button>
          ))}
        </div>
      ) : null}
      {state === "unconfirmed" ||
      (state === "completed" &&
        !count &&
        !textNode &&
        task.progress?.operation === "image") ? (
        <button type="button" className={styles.textButton} onClick={onRefresh}>
          重新读取结果
        </button>
      ) : null}
      {retryable ? (
        <button type="button" className={styles.textButton} disabled={retrying} onClick={() => void retry()}>
          {retrying ? "正在重试…" : "重试执行"}
        </button>
      ) : null}
      {retryError ? <p role="alert">{retryError}</p> : null}
      {hasRequestDetails ? <details className={styles.details}>
        <summary>查看原请求</summary>
        {task.activity?.prompt ? <p className={styles.prompt}>{task.activity.prompt}</p> : null}
        {task.activity?.inputNodeIds.length ? (
          <div className={styles.references}>
            {task.activity.inputNodeIds
              .filter((id) => graph.nodes.some((node) => node.id === id))
              .map((id, index) => (
                <button type="button" key={id} onClick={() => onLocate(id)}>
                  查看参考 {index + 1}
                </button>
              ))}
          </div>
        ) : null}
      </details> : null}
    </section>
  );
}
