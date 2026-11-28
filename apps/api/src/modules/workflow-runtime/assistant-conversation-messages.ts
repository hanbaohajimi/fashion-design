import type { Prisma, PrismaClient } from "@fashion/db";
import { creationActivitySchema } from "@fashion/shared";
import { canvasObject } from "../canvas/canvas.service";
import { assistantCreationRunMutationId, assistantWorkflowMutationId } from "./direct-execution";
import { initialProposalExecutionId } from "./proposal-execution-binding";

type Scope = { projectId: string; userId: string; conversationId: string };
type Message = Prisma.AgentMessageGetPayload<{ include: { proposal: true } }>;

const executionOrigins = new Set(["creative_activity", "execution_result", "background_analysis"]);

async function readAssistantRequests(database: PrismaClient, scope: Scope) {
  const { projectId, userId, conversationId } = scope;
  const messages = await database.agentMessage.findMany({
    where: {
      conversationId,
      role: "ASSISTANT",
      OR: [
        { origin: "user", executionId: { not: null } },
        { origin: "user", kind: "executing" },
        { proposal: { projectId, userId, conversationId } },
      ],
    },
    select: { id: true, origin: true, executionId: true, proposal: { select: { id: true, status: true } } },
  });
  const direct = messages.filter((message) => message.origin === "user");
  const accepted = messages.flatMap((message) => message.proposal?.status === "accepted" ? [message.proposal.id] : []);
  const runMutations = new Set(direct.map((message) => assistantCreationRunMutationId(message.id)));
  return {
    executionIds: new Set(direct.map((message) => message.executionId)),
    proposalIds: new Set(accepted),
    runMutations,
    executionMutations: new Set([
      ...runMutations,
      ...direct.map((message) => assistantWorkflowMutationId(message.id)),
      ...accepted.map((id) => initialProposalExecutionId(projectId, id)),
    ]),
  };
}

/** Older clients attached a conversation ID to canvas runs. Match their receipts to the actual assistant request. */
export async function readAssistantConversationPage(
  database: PrismaClient,
  scope: Scope,
  input: { cursor?: string | undefined; limit: number },
): Promise<Message[]> {
  const { projectId, userId, conversationId } = scope;
  const visible: Message[] = [];
  const take = input.limit + 1;
  let cursor = input.cursor;
  let requests: Awaited<ReturnType<typeof readAssistantRequests>> | undefined;

  while (visible.length <= input.limit) {
    const rows = await database.agentMessage.findMany({
      where: { conversationId },
      include: { proposal: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const receipts = rows.filter((row) => executionOrigins.has(row.origin));
    if (!receipts.length) {
      visible.push(...rows);
    } else {
      requests ??= await readAssistantRequests(database, scope);
      const executionIds = receipts.flatMap((row) => row.executionId ? [row.executionId] : []);
      const activityRuns = new Map(receipts.flatMap((row) => {
        if (row.origin !== "creative_activity") return [];
        const parsed = creationActivitySchema.safeParse(canvasObject(row.context).creationActivity);
        if (!parsed.success || !parsed.data.runId || !["submitted", "completed"].includes(parsed.data.event)) return [];
        return [[row.id, parsed.data.runId] as const];
      }));
      const [executions, runs] = await Promise.all([
        executionIds.length ? database.workflowExecution.findMany({
          where: { projectId, userId, conversationId, id: { in: executionIds } },
          select: { id: true, requestSnapshot: true },
        }) : [],
        activityRuns.size ? database.canvasCreationRun.findMany({
          where: { projectId, actorId: userId, conversationId, id: { in: [...activityRuns.values()] } },
          select: { id: true, mutationId: true },
        }) : [],
      ]);
      const assistantRequests = requests;
      const assistantRuns = new Set(runs.filter((run) => assistantRequests.runMutations.has(run.mutationId)).map((run) => run.id));
      const assistantExecutions = new Set(assistantRequests.executionIds);
      for (const execution of executions) {
        const { mutationId, proposalId } = canvasObject(execution.requestSnapshot);
        if ((typeof proposalId === "string" && assistantRequests.proposalIds.has(proposalId)) ||
          (proposalId === undefined && typeof mutationId === "string" && assistantRequests.executionMutations.has(mutationId))) {
          assistantExecutions.add(execution.id);
        }
      }
      for (const row of rows) {
        if (row.origin === "creative_activity" && !activityRuns.has(row.id)) continue;
        const runId = activityRuns.get(row.id);
        if (!executionOrigins.has(row.origin) ||
          (runId && assistantRuns.has(runId)) ||
          (row.executionId && assistantExecutions.has(row.executionId)) ||
          (row.origin === "background_analysis" && row.proposalId && assistantRequests.proposalIds.has(row.proposalId))) {
          visible.push(row);
        }
      }
    }
    if (rows.length < take) break;
    cursor = rows.at(-1)?.id;
  }
  return visible;
}
