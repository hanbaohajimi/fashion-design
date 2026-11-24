import { z } from "zod";
import { workflowExecutionResultSchema } from "./workflow-execution-result";

const id = z.string().min(1).max(200);
const activeStages = new Set(["preparing", "queued", "running", "processing"]);
export const workflowExecutionProgressSchema = z
  .object({
    version: z.literal(1),
    executionId: id,
    toolNodeId: id,
    operation: z.enum(["image", "analysis", "transform", "other"]),
    status: z.preprocess(
      value => typeof value === "string" && activeStages.has(value) ? "active" : value,
      z.union([z.literal("active"), workflowExecutionResultSchema.shape.status]),
    ),
    updatedAt: z.string().datetime(),
    cancelTaskIds: z.array(id).max(128),
  })
  .strip();
export const workflowProposalExecutionSchema = z
  .object({
    version: z.literal(1),
    binding: z.enum(["linked", "not_started", "changed", "unrecorded"]),
    nodeVersionId: id.nullable(),
    canExecute: z.boolean(),
    progress: workflowExecutionProgressSchema.nullable(),
    result: workflowExecutionResultSchema.nullable(),
  })
  .strict();
export type WorkflowExecutionProgress = z.infer<
  typeof workflowExecutionProgressSchema
>;
export type WorkflowProposalExecution = z.infer<
  typeof workflowProposalExecutionSchema
>;
