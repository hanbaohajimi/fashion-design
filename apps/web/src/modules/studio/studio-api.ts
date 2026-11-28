import type { StudioSummary } from "@fashion/shared";
import { privateFetch } from "../auth/private-fetch";
import { readErrorMessage } from "../auth/auth-api";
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
