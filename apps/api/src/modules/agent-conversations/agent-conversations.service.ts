import type { PrismaClient } from "@fashion/db";
import type { AgentConversationSummary } from "@fashion/shared";
import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { WorkflowAssistantService } from "../workflow-runtime/workflow-assistant.service";
import type {
  CreateAgentConversationInput,
  ListAgentConversationsInput,
  ListAgentMessagesInput,
  UpdateAgentConversationInput,
} from "./agent-conversations.schemas";

export const AGENT_CONVERSATIONS_DB = Symbol("AGENT_CONVERSATIONS_DB");
const DEFAULT_TITLE = "新的设计对话";
type Database = Pick<PrismaClient, "agentConversation">;

@Injectable()
export class AgentConversationsService {
  constructor(
    @Inject(AGENT_CONVERSATIONS_DB) private readonly database: Database,
    @Inject(WorkflowAssistantService) private readonly assistant: WorkflowAssistantService,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
  ) {}

  async list(
    userId: string,
    projectId: string,
    input: ListAgentConversationsInput,
  ) {
    await this.access.require(userId, projectId);
    const conversations = await this.database.agentConversation.findMany({
      where: { archivedAt: null, createdById: userId, projectId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      take: input.limit + 1,
    });
    const hasMore = conversations.length > input.limit;
    const items = conversations.slice(0, input.limit);
    return {
      items: items.map(toConversation),
      nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async get(userId: string, projectId: string, conversationId: string) {
    await this.access.require(userId, projectId);
    const conversation = await this.database.agentConversation.findFirst({
      where: { id: conversationId, projectId, createdById: userId, archivedAt: null },
    });
    if (!conversation) throw new NotFoundException({
      code: "AGENT_CONVERSATION_NOT_FOUND",
      message: "这段对话已不可用，请从历史对话重新选择。",
    });
    return toConversation(conversation);
  }

  async create(
    userId: string,
    projectId: string,
    input: CreateAgentConversationInput,
  ): Promise<AgentConversationSummary> {
    await this.access.require(userId, projectId);
    return toConversation(
      await this.database.agentConversation.create({
        data: {
          createdById: userId,
          projectId,
          title: input.title ?? DEFAULT_TITLE,
        },
      }),
    );
  }

  async update(
    userId: string,
    conversationId: string,
    input: UpdateAgentConversationInput,
  ): Promise<AgentConversationSummary> {
    await this.assertConversationOwnership(userId, conversationId);
    return toConversation(
      await this.database.agentConversation.update({
        where: { id: conversationId },
        data: {
          ...(input.archived === undefined
            ? {}
            : { archivedAt: input.archived ? new Date() : null }),
          ...(input.title === undefined ? {} : { title: input.title }),
        },
      }),
    );
  }

  async messages(userId: string, conversationId: string, input: ListAgentMessagesInput) {
    await this.assertConversationOwnership(userId, conversationId);
    return this.assistant.messages(userId, conversationId, input);
  }

  async authorizeStream(userId: string, conversationId: string) {
    await this.assertConversationOwnership(userId, conversationId);
  }

  async recoverStream(userId: string, conversationId: string, clientRequestId: string) {
    await this.assertConversationOwnership(userId, conversationId);
    return this.assistant.recoverStream(userId, conversationId, clientRequestId);
  }

  private async assertConversationOwnership(userId: string, conversationId: string) {
    const conversation = await this.database.agentConversation.findUnique({
      where: { id: conversationId },
      select: { createdById: true, projectId: true, project: { select: { deletedAt: true } } },
    });
    if (!conversation || conversation.project.deletedAt) {
      throw new NotFoundException({ code: "AGENT_CONVERSATION_NOT_FOUND", message: "会话不存在" });
    }
    await this.access.require(userId, conversation.projectId);
    if (conversation.createdById !== userId) {
      throw new ForbiddenException({ code: "AGENT_CONVERSATION_FORBIDDEN", message: "无权访问该会话" });
    }
  }
}

function toConversation(conversation: {
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly updatedAt: Date;
}): AgentConversationSummary & { mode: "workflow" } {
  return {
    archivedAt: conversation.archivedAt?.toISOString() ?? null,
    createdAt: conversation.createdAt.toISOString(),
    id: conversation.id,
    projectId: conversation.projectId,
    title: conversation.title,
    updatedAt: conversation.updatedAt.toISOString(),
    mode: "workflow",
  };
}
