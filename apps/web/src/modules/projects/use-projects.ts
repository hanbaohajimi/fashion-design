"use client";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createProject, deleteProject, duplicateProject, fetchProjects, nextProjectPage, updateProject } from "./projects-api";
import type { Project, ProjectStatusFilter } from "./project-types";
import { useAuth } from "../auth/AuthProvider";
import { latestProjectCache, listOptions, projectKeys, projectTransaction } from "./project-cache";

export function useProjects(search: string, status: ProjectStatusFilter, enabled = true) {
  const { session } = useAuth();
  const client = useQueryClient();
  const userId = session?.user.id;
  const result = useInfiniteQuery({
    enabled: enabled && Boolean(session),
    refetchOnMount: "always",
    queryKey: projectKeys.list(search, status, userId),
    queryFn: ({ pageParam, signal }) => fetchProjects(pageParam, search, status, signal),
    initialPageParam: 1 as number | string,
    getNextPageParam: nextProjectPage,
    placeholderData: (previous, query) => {
      const old = query && listOptions(query.queryKey);
      return old?.userId === userId && old?.status === status ? previous : undefined;
    },
  });
  const previousList = result.isError && !result.data ? latestProjectCache(client, userId, status) : undefined;
  return { ...result, previousList };
}

export function useCreateProject() {
  const client = useQueryClient();
  const { session } = useAuth();
  return useMutation({
    mutationFn: ({ idempotencyKey, name }: { readonly idempotencyKey: string; readonly name: string }) => {
      const id = `temp-${idempotencyKey}`;
      const now = new Date().toISOString();
      const optimistic: Project = { id, name, archived: false, assetCount: 0, coverAssetId: null,
        coverUrl: null, createdAt: now, updatedAt: now, optimistic: true };
      return projectTransaction(client, session?.user.id, id, () => optimistic,
        () => createProject(name, idempotencyKey), (created) => created);
    },
  });
}

export function useUpdateProject() {
  const client = useQueryClient();
  const { session } = useAuth();
  return useMutation({
    mutationFn: ({ id, input, source }: {
      readonly id: string;
      readonly input: { readonly archived?: boolean; readonly name?: string };
      readonly source?: Project;
    }) => projectTransaction(client, session?.user.id, id,
      // 搜索中的重命名可能让卡片离开列表，先保留编辑器直到服务端确认。
      input.name !== undefined ? null : (old) => old ? { ...old, ...input, updatedAt: new Date().toISOString() } : undefined,
      () => updateProject(id, input), (updated) => updated, source),
  });
}

export function useDuplicateProject() {
  const client = useQueryClient();
  const { session } = useAuth();
  return useMutation({
    mutationFn: ({ idempotencyKey, projectId, signal }: { readonly idempotencyKey: string; readonly projectId: string; readonly signal?: AbortSignal }) =>
      projectTransaction(client, session?.user.id, projectId, null,
        () => duplicateProject(projectId, idempotencyKey, signal), null),
  });
}

export function useDeleteProject() {
  const client = useQueryClient();
  const { session } = useAuth();
  return useMutation({ mutationFn: (id: string) => projectTransaction(client, session?.user.id, id,
    null, () => deleteProject(id), () => undefined) });
}
