import { skipToken, useInfiniteQuery } from "@tanstack/react-query";
import type { GeneratedFileFilter } from "@fashion/shared";
import { fetchGeneratedFiles } from "./generated-files-api";

export function useGeneratedFiles(accountId: string | undefined, projectId: string, kind: GeneratedFileFilter | null, search: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["project-generated-files", accountId, projectId, kind, search],
    queryFn: kind && accountId
      ? ({ pageParam, signal }) => fetchGeneratedFiles(projectId, kind, search, pageParam, signal)
      : skipToken,
    enabled,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}
