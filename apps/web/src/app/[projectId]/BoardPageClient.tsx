"use client";

import dynamic from "next/dynamic";

import { BoardSkeleton } from "../../modules/board/BoardSkeleton";
import { ErrorBoundary } from "../../observability/ErrorBoundary";

const WorkflowCanvas = dynamic(
  () => import("../../modules/board/workflow/WorkflowCanvas"),
  {
    loading: () => <BoardSkeleton />,
    ssr: false,
  },
);

interface BoardPageClientProps {
  readonly projectId: string;
}

export function BoardPageClient({ projectId }: BoardPageClientProps) {
  return (
    <ErrorBoundary area="board">
      <WorkflowCanvas key={projectId} projectId={projectId} />
    </ErrorBoundary>
  );
}
