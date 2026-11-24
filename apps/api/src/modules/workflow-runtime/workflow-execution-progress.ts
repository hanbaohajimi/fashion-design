import type { Prisma, PrismaClient, WorkflowExecution } from "@fashion/db";
import {
  workflowExecutionProgressSchema,
  workflowExecutionResultSchema,
  type WorkflowExecutionProgress,
} from "@fashion/shared";

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
type Database = Pick<
  PrismaClient | Prisma.TransactionClient,
  "workflowAttempt" | "workflowNodeVersion"
>;

/** Expose the controls needed for the conversation, using the persisted execution outcome. */
export async function buildWorkflowExecutionProgress(
  database: Database,
  projectId: string,
  executions: readonly WorkflowExecution[],
  canEdit: boolean,
): Promise<Map<string, WorkflowExecutionProgress>> {
  const admitted = executions.filter(
    (execution) => execution.projectId === projectId,
  );
  if (!admitted.length) return new Map();
  const attempts = await database.workflowAttempt.findMany({
    where: {
      projectId,
      executionId: { in: admitted.map((execution) => execution.id) },
    },
    select: {
      executionId: true,
      updatedAt: true,
      generationTask: {
        select: {
          id: true,
          projectId: true,
          status: true,
          updatedAt: true,
        },
      },
    },
  });
  const versionIds = admitted.flatMap((execution) =>
    execution.nodeVersionId ? [execution.nodeVersionId] : [],
  );
  const versions = versionIds.length
    ? await database.workflowNodeVersion.findMany({
        where: { projectId, id: { in: versionIds } },
        select: { id: true, type: true },
      })
    : [];
  const found = new Map<string, WorkflowExecutionProgress>();
  for (const execution of admitted) {
    const records = attempts.filter(
      (attempt) => attempt.executionId === execution.id,
    );
    const terminal = workflowExecutionResultSchema.shape.status.safeParse(execution.status);
    const cancelTaskIds = new Set<string>();
    let updatedAt = execution.updatedAt.getTime();
    for (const attempt of records) {
      const task =
        attempt.generationTask?.projectId === projectId
          ? attempt.generationTask
          : null;
      updatedAt = Math.max(
        updatedAt,
        attempt.updatedAt.getTime(),
        task?.updatedAt.getTime() ?? 0,
      );
      if (
        canEdit &&
        task &&
        ["QUEUED", "RUNNING"].includes(task.status) &&
        !terminal.success
      )
        cancelTaskIds.add(task.id);
    }
    const version = versions.find(
      (version) => version.id === execution.nodeVersionId,
    );
    const snapshot = object(execution.requestSnapshot);
    const operation =
      ["generate_design", "edit_design"].includes(version?.type ?? "") ||
      records.some((attempt) => attempt.generationTask)
        ? "image"
        : version?.type === "transform_image" || snapshot.transformAssetId
          ? "transform"
          : "other";
    const parsed = workflowExecutionProgressSchema.safeParse({
      version: 1,
      executionId: execution.id,
      toolNodeId: execution.toolNodeId,
      operation,
      status: terminal.success ? terminal.data : "active",
      updatedAt: new Date(updatedAt).toISOString(),
      cancelTaskIds: [...cancelTaskIds],
    });
    if (parsed.success) found.set(execution.id, parsed.data);
  }
  return found;
}
