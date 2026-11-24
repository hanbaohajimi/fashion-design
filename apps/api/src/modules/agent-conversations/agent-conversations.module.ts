import { prisma } from "@fashion/db";
import { Module } from "@nestjs/common";

import { ProjectAccessModule } from "../studio/project-access.module";
import { AssistantStreamsModule } from "./assistant-streams.module";
import { AssistantCancellationService, assistantCancellationDatabase } from "./assistant-cancellation.service";
import { WorkflowRuntimeModule } from "../workflow-runtime/workflow-runtime.module";
import { SecurityModule } from "../../security/security.module";
import {
  AgentConversationsController,
  ProjectAgentConversationsController,
} from "./agent-conversations.controller";
import {
  AGENT_CONVERSATIONS_DB,
  AgentConversationsService,
} from "./agent-conversations.service";

@Module({
  imports: [
    AssistantStreamsModule,
    ProjectAccessModule,
    SecurityModule,
    WorkflowRuntimeModule,
  ],
  controllers: [
    AgentConversationsController,
    ProjectAgentConversationsController,
  ],
  providers: [
    AssistantCancellationService,
    assistantCancellationDatabase,
    AgentConversationsService,
    { provide: AGENT_CONVERSATIONS_DB, useValue: prisma },
  ],
})
export class AgentConversationsModule {}
