import { privateFetch as fetch } from "../../auth/private-fetch";
import { sendAssistantTurn, type AssistantEventHandler } from "./assistant-stream-client";
import type {
  AgentConversationSummary,
  AgentMessageView,
  WorkflowReferenceSummary,
  VisualContextCoverage,
  WorkflowExecutionResult,
  WorkflowExecutionProgress,
} from "@fashion/shared";
import type { WorkflowProposal } from "../workflow/workflow-api";

export type WorkflowConversationSummary = AgentConversationSummary;

export interface WorkflowContextItem {
  readonly id: string;
  readonly text: string;
  readonly status?: string;
  readonly origin?: "explicit" | "inferred";
  readonly priority?: "must" | "prefer";
  readonly scope?: "project" | "branch";
  readonly branchNodeIds?: readonly string[];
  readonly sourceQuote?: string | null;
  readonly sourceMessageId?: string | null;
  readonly sourceNodeIds?: readonly string[];
}

export interface WorkflowConversationContext {
  readonly revision: number;
  readonly summaryRevision?: number;
  readonly graphRevision?: number;
  readonly currentObjective: string | null;
  readonly objectiveOrigin?: "explicit" | "inferred" | null;
  readonly currentTask: string | null;
  readonly focusNodeIds: readonly string[];
  readonly requirements: readonly WorkflowContextItem[];
  readonly preferences: readonly WorkflowContextItem[];
  readonly state?: { readonly requirements?: readonly WorkflowContextItem[]; readonly preferences: readonly WorkflowContextItem[] };
  readonly scopedMemory?: readonly {
    readonly id: string;
    readonly branchNodeIds: readonly string[];
    readonly applicable: boolean;
  }[];
  readonly sources?: readonly {
    readonly nodeId: string;
    readonly title: string;
    readonly reason: string;
  }[];
  readonly nodes?: readonly { readonly id: string; readonly title: string; readonly type: string; readonly kind?: string }[];
  readonly coverage?: Readonly<Record<string, unknown>>;
  readonly visualCoverage: Omit<VisualContextCoverage, "unreadNodeIds"> & {
    readonly unreadNodeIds?: readonly string[];
  };
}

export type WorkflowMessageView = Omit<AgentMessageView, "context"> & {
  readonly conversationId?: string;
  readonly kind?: "reply" | "clarify" | "propose" | "executing" | null;
  readonly proposal?: WorkflowProposal | null;
  readonly origin?: "user" | "execution_result" | "background_analysis" | "creative_activity";
  readonly executionId?: string | null;
  readonly sourceEventId?: string | null;
  readonly context: (Omit<Partial<WorkflowConversationContext>, "focusNodeIds"> & { readonly canvasAction?: import("@fashion/shared").AssistantCanvasEnvelope; readonly canvasActionResult?: import("@fashion/shared").AssistantCanvasResult; readonly focusCreationId?: string; readonly focusCreationRevision?: number; readonly creationActivity?: CreationActivity; readonly focusNodeIds?: readonly string[] | null; readonly referencedNodeIds?: readonly string[]; readonly respondingToProposalId?: string | null; readonly referenceSummary?: WorkflowReferenceSummary; readonly executionProgress?: WorkflowExecutionProgress; readonly executionResult?: WorkflowExecutionResult; readonly executionReceipt?: { readonly status: string; readonly nodeId: string | null }; readonly referenceSnapshots?: readonly { readonly nodeId: string; readonly nodeVersionId: string; readonly assetId: string | null }[] }) | null;
};

interface CursorPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface ProjectConversationRequest<T> {
  readonly projectId: string;
  readonly promise: Promise<T>;
}

export function getProjectConversationRequest<T>(
  current: ProjectConversationRequest<T> | null,
  projectId: string,
  create: (targetProjectId: string) => Promise<T>,
): ProjectConversationRequest<T> {
  if (current?.projectId === projectId) return current;
  return { projectId, promise: create(projectId) };
}

export const MAX_AGENT_MESSAGE_LENGTH = 4_000;
async function apiError(response: Response, fallback: string): Promise<Error> {
  try {
    const body = (await response.json()) as {
      readonly message?: string;
    };
    return new Error(body.message ?? fallback);
  } catch {
    return new Error(fallback);
  }
}

export async function listAgentConversations(
  projectId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CursorPage<WorkflowConversationSummary>> {
  const query = new URLSearchParams({ limit: "50" });
  if (cursor) query.set("cursor", cursor);
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/agent-conversations?${query.toString()}`,
    { cache: "no-store", credentials: "include", ...(signal ? { signal } : {}) },
  );
  if (!response.ok) {
    throw await apiError(response, "会话列表读取失败");
  }
  return (await response.json()) as CursorPage<WorkflowConversationSummary>;
}

export function getAgentConversation(projectId: string, conversationId: string, signal?: AbortSignal): Promise<WorkflowConversationSummary> {
  return workflowConversationRequest(
    `/api/projects/${encodeURIComponent(projectId)}/agent-conversations/${encodeURIComponent(conversationId)}`,
    signal ? { signal } : undefined,
    "这段对话读取失败，请重试或从历史对话重新选择。",
  );
}

export async function createAgentConversation(
  projectId: string,
  input: { readonly mode?: "workflow" } = {},
): Promise<WorkflowConversationSummary> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/agent-conversations`,
    {
      body: JSON.stringify(input),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    },
  );
  if (!response.ok) {
    throw await apiError(response, "新会话创建失败");
  }
  return (await response.json()) as WorkflowConversationSummary;
}

export async function listWorkflowMessages(
  conversationId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<CursorPage<WorkflowMessageView>> {
  const query = new URLSearchParams({ limit: "50" });
  if (cursor) query.set("cursor", cursor);
  const response = await fetch(
    `/api/agent-conversations/${encodeURIComponent(conversationId)}/messages?${query.toString()}`,
    { cache: "no-store", credentials: "include", signal: signal ?? null },
  );
  if (!response.ok) {
    throw await apiError(response, "会话消息读取失败");
  }
  return (await response.json()) as CursorPage<WorkflowMessageView>;
}

async function workflowConversationRequest<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "include", ...init, ...(init?.body ? { headers: { "Content-Type": "application/json" } } : {}) });
  if (!response.ok) throw await apiError(response, fallback);
  return (await response.json()) as T;
}

export function sendWorkflowMessage(
  conversationId: string,
  input: {
    readonly clientRequestId: string;
    readonly content: string;
    readonly referencedNodeIds: readonly string[];
    readonly focusNodeIds?: readonly string[];
    readonly focusCreationId?: string;
    readonly focusCreationRevision?: number;
    readonly canvasObservation?: import("@fashion/shared").AssistantCanvasObservation;
    readonly respondingToProposalId?: string;
  },
  onEvent?: AssistantEventHandler,
  signal?: AbortSignal,
): Promise<{ readonly userMessage: WorkflowMessageView; readonly assistantMessage: WorkflowMessageView }> {
  return sendAssistantTurn(
    `/api/agent-conversations/${encodeURIComponent(conversationId)}/workflow-messages`,
    conversationId, input, onEvent, signal,
  ) as unknown as Promise<{ readonly userMessage: WorkflowMessageView; readonly assistantMessage: WorkflowMessageView }>;
}

export function fetchWorkflowConversationContext(
  conversationId: string,
): Promise<WorkflowConversationContext> {
  return workflowConversationRequest(
    `/api/agent-conversations/${encodeURIComponent(conversationId)}/context`,
    undefined,
    "设计上下文读取失败",
  );
}

export interface WorkflowCollaborationPlan {
  readonly revision: number;
  readonly graphRevision?: number;
  readonly contextRevision?: number;
  readonly plan: {
    readonly goal: string;
    readonly milestones: readonly { readonly id: string; readonly title: string; readonly status: "pending" | "active" | "completed" | "blocked"; readonly completionCriteria: readonly string[]; readonly evidenceRefs: readonly string[] }[];
    readonly activeMilestoneId: string | null;
    readonly nextGoal: string | null;
    readonly completionCriteria: readonly string[];
  } | null;
}

export function fetchWorkflowConversationPlan(conversationId: string, signal?: AbortSignal): Promise<WorkflowCollaborationPlan> {
  return workflowConversationRequest(`/api/agent-conversations/${encodeURIComponent(conversationId)}/plan`, { signal: signal ?? null }, "协作计划读取失败");
}

export interface WorkflowContextCorrection {
  readonly currentObjective?: string;
  readonly focusNodeIds?: readonly string[];
  readonly disabledPreferenceIds?: readonly string[];
  readonly updatedItems?: readonly { readonly id: string; readonly text?: string; readonly confirm?: boolean; readonly scope?: "project" | "branch" }[];
}

export function updateWorkflowConversationContext(
  conversationId: string,
  input: WorkflowContextCorrection & {
    readonly baseRevision: number;
    readonly summaryRevision?: number;
    readonly mutationId: string;
  },
): Promise<WorkflowConversationContext> {
  return workflowConversationRequest(
    `/api/agent-conversations/${encodeURIComponent(conversationId)}/context`,
    { method: "PATCH", body: JSON.stringify(input) },
    "设计上下文保存失败",
  );
}

export async function updateAgentConversation(
  conversationId: string,
  input: { readonly archived?: boolean; readonly title?: string },
): Promise<AgentConversationSummary> {
  const response = await fetch(
    `/api/agent-conversations/${encodeURIComponent(conversationId)}`,
    {
      body: JSON.stringify(input),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "PATCH",
    },
  );
  if (!response.ok) {
    throw await apiError(response, "会话更新失败");
  }
  return (await response.json()) as AgentConversationSummary;
}

export async function cancelAssistantReply(conversationId: string, requestId: string): Promise<{ status: string; messageId: string }> {
  const response = await fetch(`/api/agent-conversations/${encodeURIComponent(conversationId)}/message-streams/${encodeURIComponent(requestId)}/cancel`, { method: "POST", credentials: "include" });
  if (!response.ok) throw new Error("停止结果尚未确认，请读取消息状态后重试");
  return response.json() as Promise<{ status: string; messageId: string }>;
}
import type { CreationActivity } from "@fashion/shared";
