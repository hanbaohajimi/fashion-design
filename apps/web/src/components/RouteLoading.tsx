import { Skeleton, SkeletonGroup } from "./ui";
import studioStyles from "../modules/studio/studio.module.css";

export function StudioRouteLoading() {
  return (
    <main className={studioStyles.shell} aria-label="正在加载工作室">
      <div className={studioStyles.workspaceMain}>
        <div className={studioStyles.presentationModes}>
          <Skeleton label="正在加载工作室导航" className={studioStyles.skeleton} />
        </div>
        <div className={studioStyles.body}>
          <SkeletonGroup className={studioStyles.section}>
            <Skeleton label="正在加载工作室资料" className={studioStyles.skeleton} />
          </SkeletonGroup>
        </div>
      </div>
    </main>
  );
}
