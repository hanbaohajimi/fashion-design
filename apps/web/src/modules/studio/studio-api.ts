import {
  studioDocumentInputSchema,
  type StudioSummary,
  type StudioDocumentInput,
  type StudioDocumentView,
} from "@fashion/shared";
import { privateFetch } from "../auth/private-fetch";
import { readErrorMessage } from "../auth/auth-api";
import { saveStudioOperation, type StudioSaveContext, type StudioSaveOperation } from "./studio-save-recovery";
export class StudioApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "StudioApiError";
  }
}
function base(projectId: string) {
  return "/api/projects/" + encodeURIComponent(projectId) + "/studio";
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await privateFetch(url, {
    credentials: "include",
    cache: "no-store",
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok)
    throw new StudioApiError(
      await readErrorMessage(response, "工作室操作失败，请重试"),
      response.status,
    );
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export function fetchStudio(projectId: string, signal?: AbortSignal) {
  return request<StudioSummary>(
    base(projectId),
    signal ? { signal } : undefined,
  );
}
export function saveStudioDocument(
  projectId: string,
  input: Omit<StudioDocumentInput, "requestKey">,
  requestKey: string,
  existing?: StudioDocumentView,
  recovery?: StudioSaveContext,
) {
  const body = studioDocumentInputSchema.parse({
    ...input,
    requestKey,
    ...(existing
      ? { documentId: existing.id, expectedVersion: existing.version }
      : {}),
  });
  return saveStudioOperation(projectId, { kind: "document", input: body }, recovery,
    operation => sendStudioSave(projectId, operation));
}

export function sendStudioSave(projectId: string, operation: StudioSaveOperation): Promise<StudioDocumentView> {
  return request<StudioDocumentView>(base(projectId) + "/documents", { method: "POST", body: JSON.stringify(studioDocumentInputSchema.parse(operation.input)) });
}
