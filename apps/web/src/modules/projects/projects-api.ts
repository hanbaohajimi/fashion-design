import { privateFetch as fetch, privateRequestSignal } from "../auth/private-fetch";
import { abortableDelay } from "../abortable-delay";
import { isTransientGatewayResponse } from "../transient-response";
import { readErrorMessage } from "../auth/auth-api";
import type {
  Project,
  ProjectPage,
  ProjectStatusFilter,
} from "./project-types";

export class ProjectApiError extends Error {
  constructor(message: string, readonly status: number, readonly transient = false) {
    super(message);
    this.name = "ProjectApiError";
  }
}

/** 服务端明确拒绝创建或复制时，下一次手动重试才可使用新编号。 */
export function isProjectCreationRejected(error: unknown): boolean {
  return error instanceof ProjectApiError && [400, 409, 422].includes(error.status);
}

async function requestJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(input, {
    credentials: "include",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!response.ok) {
    throw new ProjectApiError(await readErrorMessage(response, "项目操作失败，请重试"), response.status, isTransientGatewayResponse(response));
  }

  return (await response.json()) as T;
}

export function nextProjectPage(page: ProjectPage): string | number | undefined {
  if (!page.hasMore) return undefined;
  // Servers predating cursor pagination return only the numeric page.
  return page.nextCursor === undefined ? page.page + 1 : page.nextCursor ?? undefined;
}

export function fetchProjects(
  page: number | string,
  search: string,
  status: ProjectStatusFilter,
  signal?: AbortSignal,
): Promise<ProjectPage> {
  const params = new URLSearchParams({
    archived: status,
    limit: "50",
  });
  if (typeof page === "string") params.set("cursor", page);
  else params.set("page", String(page));

  if (search) {
    params.set("search", search);
  }

  return requestJson<ProjectPage>(`/api/projects?${params.toString()}`, signal ? { signal } : undefined);
}

export async function fetchProject(projectId: string, signal?: AbortSignal): Promise<Project> {
  const lifetime = privateRequestSignal(signal);
  const read = () => requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}`, { cache: "no-store", signal: lifetime });
  try {
    return await read();
  } catch (error) {
    lifetime.throwIfAborted();
    if (!(error instanceof TypeError || error instanceof ProjectApiError && error.transient)) throw error;
    await abortableDelay(350, lifetime);
    return read();
  }
}

export function createProject(
  name: string,
  idempotencyKey: string,
): Promise<Project> {
  return requestJson<Project>("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name }),
    headers: {
      "Idempotency-Key": idempotencyKey,
    },
  });
}

export function updateProject(
  projectId: string,
  input: { readonly archived?: boolean; readonly name?: string },
): Promise<Project> {
  return requestJson<Project>(`/api/projects/${projectId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function duplicateProject(
  projectId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<Project> {
  const deadline = new AbortController();
  const lifetime = AbortSignal.any([privateRequestSignal(signal), deadline.signal]);
  lifetime.throwIfAborted();
  const timer = setTimeout(() => deadline.abort(new DOMException("等待复制回执超时。", "TimeoutError")), 45_000);
  try {
    const project = await requestJson<Project>(
      `/api/projects/${encodeURIComponent(projectId)}/duplicate`,
      {
        method: "POST",
        signal: lifetime,
        headers: { "Idempotency-Key": idempotencyKey },
      },
    );
    lifetime.throwIfAborted();
    if (typeof project?.id !== "string" || !project.id.trim() || project.id === projectId) {
      throw new Error("复制回执尚未确认。");
    }
    return project;
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteProject(projectId: string): Promise<void> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: "DELETE",
      credentials: "include",
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "删除项目失败，请重试"));
  }
}
