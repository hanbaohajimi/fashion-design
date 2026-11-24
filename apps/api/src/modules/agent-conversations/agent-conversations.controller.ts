import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  Res,
  Optional,
} from "@nestjs/common";
import { z } from "zod";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { RateLimit, RateLimitGuard } from "../../security/rate-limit.guard";
import {
  agentIdSchema,
  createAgentConversationSchema,
  listAgentConversationsSchema,
  listAgentMessagesSchema,
  updateAgentConversationSchema,
} from "./agent-conversations.schemas";
import { AgentConversationsService } from "./agent-conversations.service";
import { AssistantStreamsService } from "./assistant-streams.service";
import { AssistantCancellationService } from "./assistant-cancellation.service";
import type { Response } from "express";

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      code: "VALIDATION_ERROR",
      message: result.error.issues[0]?.message ?? "请求参数无效",
    });
  }
  return result.data;
}

@Controller("projects/:projectId/agent-conversations")
export class ProjectAgentConversationsController {
  constructor(
    @Inject(AgentConversationsService)
    private readonly conversations: AgentConversationsService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.conversations.list(
      user.userId,
      parseOrThrow(agentIdSchema, projectId),
      parseOrThrow(listAgentConversationsSchema, query),
    );
  }

  @Post()
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyBy: "user",
    limit: 30,
    name: "agent-conversation-create",
    windowSeconds: 60 * 60,
  })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Body() body: unknown,
  ) {
    return this.conversations.create(
      user.userId,
      parseOrThrow(agentIdSchema, projectId),
      parseOrThrow(createAgentConversationSchema, body),
    );
  }

  @Get(":conversationId")
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("conversationId") conversationId: string,
  ) {
    return this.conversations.get(
      user.userId,
      parseOrThrow(agentIdSchema, projectId),
      parseOrThrow(agentIdSchema, conversationId),
    );
  }
}

@Controller("agent-conversations")
export class AgentConversationsController {
  constructor(
    @Inject(AgentConversationsService)
    private readonly conversations: AgentConversationsService,
    @Optional() @Inject(AssistantStreamsService) private readonly streams?: AssistantStreamsService,
    @Optional() @Inject(AssistantCancellationService) private readonly cancellation?: AssistantCancellationService,
  ) {}

  @Patch(":id")
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyBy: "user",
    limit: 120,
    name: "agent-conversation-update",
    windowSeconds: 60 * 60,
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") conversationId: string,
    @Body() body: unknown,
  ) {
    return this.conversations.update(
      user.userId,
      parseOrThrow(agentIdSchema, conversationId),
      parseOrThrow(updateAgentConversationSchema, body),
    );
  }

  @Get(":id/messages")
  messages(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") conversationId: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.conversations.messages(
      user.userId,
      parseOrThrow(agentIdSchema, conversationId),
      parseOrThrow(listAgentMessagesSchema, query),
    );
  }

  @Get(":id/message-streams/:requestId/events")
  async events(@CurrentUser() user: AuthenticatedUser, @Param("id") conversationId: string, @Param("requestId") requestId: string, @Query("after") after: string | undefined, @Res() response: Response) {
    const id = parseOrThrow(agentIdSchema, conversationId); const request = parseOrThrow(agentIdSchema, requestId);
    await this.conversations.authorizeStream(user.userId, id);
    if (!this.streams) return response.json(await this.conversations.recoverStream(user.userId, id, request));
    return this.streams.follow(response, id, request, after, () => this.conversations.recoverStream(user.userId, id, request), () => this.conversations.authorizeStream(user.userId, id));
  }

  @Post(":id/message-streams/:requestId/cancel")
  @UseGuards(RateLimitGuard)
  @RateLimit({ keyBy: "user", limit: 120, name: "assistant-cancel", windowSeconds: 60 })
  cancel(@CurrentUser() user: AuthenticatedUser, @Param("id") conversationId: string, @Param("requestId") requestId: string) {
    if (!this.cancellation) throw new BadRequestException("停止回复暂不可用");
    return this.cancellation.cancel(user.userId, parseOrThrow(agentIdSchema, conversationId), parseOrThrow(agentIdSchema, requestId));
  }

}
