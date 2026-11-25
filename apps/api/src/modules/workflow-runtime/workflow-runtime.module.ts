import { ProjectAccessModule } from "../studio/project-access.module";
import { CanvasModule } from "../canvas/canvas.module";
import { CanvasCommandService } from "./canvas-command.service";
import { CanvasCommandsController } from "./canvas-commands.controller";
import { CanvasCreationsController } from "./canvas-creations.controller";
import { CanvasCreationsService } from "./canvas-creations.service";
import { AssistantStreamsModule } from "../agent-conversations/assistant-streams.module";
import { ImageTransformQueue } from "./image-transform-queue.service";
import { prisma } from "@fashion/db";
import { Module } from "@nestjs/common";
import { SecurityModule } from "../../security/security.module";
import { AiModule } from "../ai/ai.module";
import { FilesModule } from "../files/files.module";
import { GenerationModule } from "../generation/generation.module";
import { DesignAssetsModule } from "../design-assets/design-assets.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { DesignContextModule } from "../design-context/design-context.module";
import { VisualContextModule } from "../design-context/visual-context.module";
import { WorkflowAssistantService } from "./workflow-assistant.service";
import { WorkflowAssistantController } from "./workflow-assistant.controller";
import { WorkflowCoordinator } from "./workflow-coordinator";
import { WorkflowOutboxConsumer } from "./workflow-outbox.consumer";
import { TaskDispatchService } from "./task-dispatch.service";
import { BullCollectionSimilarityJobs } from "./collection-similarity-queue.service";
import { PromptEnhancementService } from "./prompt-enhancement.service";
import { PromptEnhancementController } from "./prompt-enhancement.controller";
import { AssistantCanvasActionsService } from "./assistant-canvas-actions.service";
import { ExportsModule } from "../exports/exports.module";
import { WorkflowRuntimeController } from "./workflow-runtime.controller";
import {
  WORKFLOW_RUNTIME_DB,
  WorkflowRuntimeService,
} from "./workflow-runtime.service";

@Module({
  imports: [ProjectAccessModule, CanvasModule,
    AssistantStreamsModule,
    AiModule,
    FilesModule,
    GenerationModule,
    DesignAssetsModule,
    SecurityModule,
    WorkflowsModule,
    DesignContextModule,
    VisualContextModule,
    ExportsModule,
  ],
  controllers: [WorkflowRuntimeController, WorkflowAssistantController, CanvasCommandsController, CanvasCreationsController, PromptEnhancementController],
  providers: [
    AssistantCanvasActionsService,
    PromptEnhancementService,
    WorkflowRuntimeService,
    CanvasCommandService,
    CanvasCreationsService,
    ImageTransformQueue,
    WorkflowAssistantService,
    WorkflowCoordinator,
    WorkflowOutboxConsumer,
    TaskDispatchService,
    BullCollectionSimilarityJobs,
    { provide: WORKFLOW_RUNTIME_DB, useValue: prisma },
  ],
  exports: [WorkflowAssistantService],
})
export class WorkflowRuntimeModule {}
