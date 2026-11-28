import {
  CANVAS_CREATION_RUN_NOT_ACCEPTED,
  type CanvasCommand,
  type CanvasDocumentView,
  type CanvasSave,
} from "@fashion/shared";
import { privateFetch } from "../../auth/private-fetch";
import { importDesignAsset } from "../generation/collection-api";
import type { WorkflowGraph, WorkflowNode } from "./workflow-api";

export class CanvasApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}
export function isRejectedCanvasCommand(error: unknown): boolean {
  return error instanceof CanvasApiError && [400, 403, 404, 410, 413, 422].includes(error.status);
}
export function isUnacceptedCreationRun(error: unknown): boolean {
  return error instanceof CanvasApiError && error.status === 409 && error.code === CANVAS_CREATION_RUN_NOT_ACCEPTED;
}
async function request<T>(
  projectId: string,
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await privateFetch(
    `/api/projects/${encodeURIComponent(projectId)}/canvas${path}`,
    {
      method,
      credentials: "include",
      cache: "no-store",
      ...(signal ? { signal } : {}),
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    },
  );
  if (!response.ok) {
    const value = (await response.json().catch(() => ({}))) as {
      message?: string;
      code?: string;
    };
    throw new CanvasApiError(
      value.message ?? (method === "GET" ? "暂时无法读取画布。" : method === "PATCH" ? "暂时无法保存画布。" : "暂时无法更新画布。"),
      response.status,
      value.code,
    );
  }
  return response.json() as Promise<T>;
}
export const initializeCanvas = (projectId: string) =>
  request<CanvasDocumentView>(projectId, "/initialize", "POST");
export const fetchCanvas = (projectId: string, signal?: AbortSignal) =>
  request<CanvasDocumentView>(projectId, "", "GET", undefined, signal);
export const saveCanvas = (projectId: string, input: CanvasSave) =>
  request<CanvasDocumentView>(projectId, "", "PATCH", input);
export const runCanvasCommand = (projectId: string, input: CanvasCommand, signal?: AbortSignal) =>
  request<{ nodeId: string; graph: WorkflowGraph; canvas: CanvasDocumentView }>(
    projectId,
    "/commands",
    "POST",
    input,
    signal,
  );

export async function prepareCanvasImageAsset(projectId: string, node: WorkflowNode, shapeId?: string) {
  if (typeof node.payload.assetId === "string" && node.payload.assetId) {
    return { assetId: node.payload.assetId, nodeId: node.id };
  }
  const fileId = node.payload.fileAssetId;
  if (typeof fileId !== "string") throw new Error("图片尚未就绪，请等待上传完成");
  const asset = await importDesignAsset(projectId, fileId);
  const result = await runCanvasCommand(projectId, {
    type: "update_material",
    nodeId: node.id,
    mutationId: crypto.randomUUID(),
    ...(shapeId ? { shapeId } : {}),
    payload: { ...node.payload, assetId: asset.id },
  });
  return { assetId: asset.id, nodeId: result.nodeId, graph: result.graph };
}
