import { redirect } from "next/navigation";
import { fittingRoomHrefFromQuery, type FittingRoomSearchParams } from "../../modules/studio/fitting-room/fitting-room-state";
import { BoardPageClient } from "./BoardPageClient";

export const metadata = { title: "设计画布" };

interface BoardPageProps {
  readonly params: Promise<{
    readonly projectId: string;
  }>;
  readonly searchParams: Promise<FittingRoomSearchParams>;
}

export default async function BoardPage({ params, searchParams }: BoardPageProps) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  if (query.openTool === "wardrobe" || query.openTool === "fitting-room") {
    redirect(fittingRoomHrefFromQuery(projectId, query, projectId));
  }
  return <BoardPageClient projectId={projectId} />;
}
