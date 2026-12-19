export { workflowReferenceSummarySchema, type WorkflowReferenceSummary } from "./workflow-reference-summary";
export const PLATFORM_NAME = "Atelier服装设计系统";
export * from "./visual-context";
export * from "./lookbook-snapshot";
export * from "./workflow-tools";
export * from "./prompt-enhancement";
export * from "./assistant-canvas-actions";
export { workflowInputPorts, isWorkflowInputPort, workflowInputConnectionError, type WorkflowConnectionPort } from "./workflow-connections";
export const DESIGN_PATH_MAX_ASSETS = 100;

export interface DesignSourceSnapshot {
  readonly elementId: string;
  readonly shapeId?: string | undefined;
  readonly role: string;
  readonly title: string;
  readonly assetId?: string | undefined;
  readonly fileAssetId?: string | undefined;
  readonly fabricId?: string | undefined;
  readonly text?: string | undefined;
  readonly colors?: readonly string[] | undefined;
  readonly tags?: readonly string[] | undefined;
}

export interface DesignStepSnapshot {
  readonly version: 1;
  readonly sources: readonly DesignSourceSnapshot[];
  readonly constraints: {
    readonly palette: readonly string[];
    readonly notes: readonly string[];
    readonly avoidLabels: readonly string[];
    readonly fabricTerms: readonly string[];
  };
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
}

export interface DesignPathAsset {
  readonly id: string;
  readonly url: string;
  readonly thumbnailUrl: string | null;
  readonly parentAssetId: string | null;
}

export interface DesignPathStep extends DesignStepSnapshot {
  readonly id: string;
  readonly tool: string;
  readonly actor: string;
  readonly intent: string;
  readonly createdAt: string;
  readonly status: string;
  readonly snapshotAvailable: boolean;
  readonly outputs: readonly DesignPathAsset[];
  readonly conversationId: string | null;
}

export interface DesignPathView {
  readonly assetId: string;
  readonly steps: readonly DesignPathStep[];
  readonly incomplete: boolean;
}

export interface DesignProcessView extends DesignPathView {
  readonly steps: readonly (DesignPathStep & {
    readonly creationId?: string;
    readonly textOrigins?: readonly { readonly elementId: string; readonly stepId: string }[];
  })[];
  readonly versions: readonly DesignPathAsset[];
}
export const GENERATION_QUEUE_NAME = "generation";
export const COLLECTION_SIMILARITY_QUEUE_NAME = "collection-similarity";
export const THUMBNAIL_QUEUE_NAME = "thumbnail";
export const EXPORT_QUEUE_NAME = "export";
export const EXPORT_RETENTION_MS = 24 * 60 * 60 * 1_000;
export const FREE_EXPORT_MAX_EDGE = 1_600;
export const STANDARD_EXPORT_MAX_EDGE = 2_048;

export const THUMBNAIL_FAILURE = {
  read: "无法读取上传的原图，请稍后重新上传。",
  write: "缩略图保存失败，请稍后重新上传。",
  decode: "图片无法解码，请重新导出图片后上传。",
  pixels: "图片超过 1 亿像素，请缩小图片尺寸后重新上传。",
  incomplete: "缩略图任务已结束但文件尚未就绪，请重新上传",
  unknown: "缩略图处理失败，请稍后重新上传。",
} as const;

/** Only fixed messages may be published, including when replaying receipts from older workers. */
export function thumbnailFailureMessage(reason: string | undefined): string {
  const known = Object.values(THUMBNAIL_FAILURE).find(message => message === reason);
  if (known) return known;
  if (!reason) return THUMBNAIL_FAILURE.unknown;
  if (/exceeds pixel limit|像素数量超过处理上限/i.test(reason)) return THUMBNAIL_FAILURE.pixels;
  if (/corrupt header|unsupported image format|input buffer is empty|bad seek|premature end of JPEG|libpng read error|unable to parse image|not a HEIC image|HEIF (?:image not found|processing error)|无法解码|无法读取图片尺寸|HEIC 文件没有主图像/i.test(reason)) {
    return THUMBNAIL_FAILURE.decode;
  }
  if (/NoSuchKey|specified key does not exist|没有可读取的内容/i.test(reason)) return THUMBNAIL_FAILURE.read;
  return THUMBNAIL_FAILURE.unknown;
}

export interface ThumbnailJobData {
  readonly fileId: string;
  readonly completedAt?: string;
}

export function thumbnailJobOptions(fileId: string, completedAt: Date) {
  return {
    jobId: `thumbnail-${fileId}-${completedAt.getTime()}`, attempts: 5,
    backoff: { delay: 1_000, type: "exponential" },
    removeOnComplete: { age: 7 * 24 * 60 * 60 },
    removeOnFail: { age: 30 * 24 * 60 * 60 },
  };
}

export interface GenerationJobData {
  readonly taskId: string;
  readonly userId: string;
}

export interface CollectionSimilarityJobData {
  readonly collectionId: string;
  readonly designAssetId: string;
  readonly analysisAttemptId?: string;
}

export function collectionSimilarityJobOptions(job: CollectionSimilarityJobData) {
  return {
    attempts: 2,
    backoff: { delay: 2_000, type: "exponential" },
    jobId: job.analysisAttemptId ? `similarity-${job.analysisAttemptId}` : job.designAssetId,
    removeOnComplete: { age: 7 * 24 * 60 * 60 },
    removeOnFail: { age: 30 * 24 * 60 * 60 },
  };
}

export type ExportJobData =
  | {
      readonly action: "render";
      readonly exportId: string;
    }
  | {
      readonly action: "cleanup";
      readonly exportId: string;
      readonly objectKey: string;
    }
  | {
      readonly action: "sweep";
    };

export type GenerationTaskEventStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "moderation_failed"
  | "canceled";

export interface GenerationTaskEvent {
  readonly taskId: string;
  readonly status: GenerationTaskEventStatus;
  readonly timestamp: string;
}

export interface HealthResponse {
  readonly ok: true;
  readonly ts: string;
}

export type AgentMessageRole = "user" | "assistant";
export type AgentMessageStatus = "pending" | "completed" | "failed" | "canceled";

export interface AgentMessageContext {
  readonly fileAssetIds: readonly string[];
  readonly shapeIds: readonly string[];
  readonly referenceSummary?: import("./workflow-reference-summary").WorkflowReferenceSummary;
}

export interface AgentConversationSummary {
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly updatedAt: string;
}

export interface AgentMessageView {
  readonly clientRequestId: string | null;
  readonly content: string;
  readonly context: AgentMessageContext | null;
  readonly createdAt: string;
  readonly error: {
    readonly code: string;
    readonly message: string;
  } | null;
  readonly generationTaskId: string | null;
  readonly id: string;
  readonly replyToId: string | null;
  readonly role: AgentMessageRole;
  readonly status: AgentMessageStatus;
  readonly updatedAt: string;
}

export * from "./studio";
export * from "./collection-directory";
export * from "./image-workspace";
export * from "./image-adjustments";
export * from "./image-text";


export * from "./fabric-details";

export * from "./sketch-document";
export * from "./runway";
export * from "./assistant-stream";
export * from "./assistant-delegations";
export * from "./project-generated-files";
export * from "./asset-library";
export * from "./wardrobe";
export * from "./fitting-room";
export * from "./canvas-workspace";
export * from "./canvas-creations";
export * from "./reference-numbering";
export * from "./retired-canvas-records";
export * from "./material-purpose";
export * from "./canvas-media";
export { privateStorageObjectKey } from "./private-storage-url";
export * from "./generation-image-sources";
export * from "./workflow-execution-result";
export * from "./workflow-execution-progress";
export * from "./auth";
export * from "./trend-report";
