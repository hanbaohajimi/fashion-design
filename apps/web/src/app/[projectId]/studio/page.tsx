import { redirect } from "next/navigation";
import { StudioWorkspace } from "../../../modules/studio/StudioWorkspace";
import { isStudioTab } from "../../../modules/studio/studio-navigation";
import { fittingRoomHrefFromQuery, type FittingRoomSearchParams } from "../../../modules/studio/fitting-room/fitting-room-state";

export const metadata = { title: "项目工作台" };

export default async function StudioPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly projectId: string }>;
  readonly searchParams: Promise<FittingRoomSearchParams>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  const tab = typeof query.tab === "string" ? query.tab : undefined;
  if (tab === "wardrobe" || tab === "fitting-room" || tab === "presentation" && query.mode === "wardrobe") {
    redirect(fittingRoomHrefFromQuery(projectId, query));
  }
  if (isStudioTab(tab)) {
    return <StudioWorkspace key={projectId} projectId={projectId} initialTab={tab} />;
  }

  const projectPath = `/${encodeURIComponent(projectId)}`;
  const source = new URLSearchParams();
  if (typeof query.assetId === "string") source.set("assetId", query.assetId);
  redirect(source.size ? `${projectPath}?${source}` : projectPath);
}
