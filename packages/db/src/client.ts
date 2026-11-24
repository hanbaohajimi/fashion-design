import { PrismaPg } from "@prisma/adapter-pg";

import {
  AssistantDelegationCadence,
  AssistantDelegationStatus,
  AgentMessageRole,
  AgentMessageStatus,
  CollectionVariationAxis,
  ContentModerationStatus,
  DesignAssetOperation,
  DnaExtractionStatus,
  ExportAspect,
  ExportFormat,
  ExportQuality,
  ExportStatus,
  FileStatus,
  FabricScope,
  GenerationTaskStatus,
  Prisma,
  PrismaClient,
  SimilarityAnalysisStatus,
  type DesignAsset,
  type DesignStep,
  type AgentConversation,
  type AgentMessage,
  type Collection,
  type CollectionDna,
  type FileAsset,
  type Fabric,
  type ExportJob,
  type GenerationTask,
  type GenerationInput,
  type Project,
  type User,
  type Workspace,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowEdge,
  type WorkflowMutation,
  type WorkflowProposal,
  type WorkflowAttempt,
  type WorkflowNodeVersion,
  type WorkflowExecution,
  type WorkflowOutbox,
  type AgentTurn,
  type AgentPlanRevision,
  type RunwayShow,
  type RunwayRun,
  type RunwayMedia,
} from "../generated/prisma/client.js";

const globalForPrisma = globalThis as typeof globalThis & {
  fashionPrisma?: PrismaClient;
};

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL 未配置。请复制 .env.example 为 .env 并填写 PostgreSQL 连接信息。",
    );
  }

  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }, {
      schema: new URL(connectionString).searchParams.get("schema") ?? "public",
    }),
  });
}

export const prisma = globalForPrisma.fashionPrisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.fashionPrisma = prisma;
}

export {
  AssistantDelegationCadence,
  AssistantDelegationStatus,
  AgentMessageRole,
  AgentMessageStatus,
  CollectionVariationAxis,
  ContentModerationStatus,
  DesignAssetOperation,
  DnaExtractionStatus,
  ExportAspect,
  ExportFormat,
  ExportQuality,
  ExportStatus,
  FileStatus,
  FabricScope,
  GenerationTaskStatus,
  Prisma,
  PrismaClient,
  SimilarityAnalysisStatus,
};
export type {
  RunwayShow,
  RunwayRun,
  RunwayMedia,
  AgentConversation,
  AgentMessage,
  Collection,
  CollectionDna,
  DesignAsset,
  DesignStep,
  ExportJob,
  FileAsset,
  Fabric,
  GenerationTask,
  GenerationInput,
  Project,
  User,
  Workspace,
  WorkflowGraph,
  WorkflowNode,
  WorkflowEdge,
  WorkflowMutation,
  WorkflowProposal,
  WorkflowAttempt,
  WorkflowNodeVersion,
  WorkflowExecution,
  WorkflowOutbox,
  AgentTurn,
  AgentPlanRevision,
};
export { appendWorkflowOutbox, appendGenerationTerminalOutbox, ensureWorkflowNodeVersions, recordWorkflowSemanticChange, workflowVersionSnapshot } from "./workflow-events.js";
export type { WorkflowVersionNode, WorkflowVersionEdge, WorkflowVersionBinding, WorkflowVersionSnapshot } from "./workflow-events.js";

export type { StudioDocument, AssistantSkill, StudioMutation } from "../generated/prisma/client.js";
export type { WardrobeItem, WardrobeRevision, WardrobeOutfit, WardrobeOutfitSnapshot, WardrobeTryOn, FittingModel, FittingOrbit } from "../generated/prisma/client.js";
export type { CanvasDocument, CanvasObjectBinding, CanvasMutation } from "../generated/prisma/client.js";
