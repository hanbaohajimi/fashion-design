import { Button } from "../../components/ui";
import { ProjectPlaceholder } from "./ProjectPlaceholder";
import styles from "./projects.module.css";

interface EmptyStateProps {
  readonly archived: boolean;
  readonly onClearSearch: () => void;
  readonly onCreate: () => void;
  readonly onSwitchStatus: () => void;
  readonly searching: boolean;
}

export function EmptyState({
  archived,
  onClearSearch,
  onCreate,
  onSwitchStatus,
  searching,
}: EmptyStateProps) {
  return (
    <section className={styles.emptyState}>
      <ProjectPlaceholder width={142} variant={searching ? "search" : archived ? "archive" : "project"} />
      <h2>{searching ? "没有找到相符的项目" : archived ? "暂无归档项目" : "还没有项目"}</h2>
      {searching ? (
        <>
          <p>当前只搜索{archived ? "已归档" : "进行中"}的项目。</p>
          <div className={styles.emptyActions}>
            <Button onClick={onClearSearch}>清空搜索</Button>
            <Button onClick={onSwitchStatus} variant="primary">
              {archived ? "在进行中项目里查找" : "在归档项目里查找"}
            </Button>
          </div>
        </>
      ) : archived ? (
        <>
          <p>归档后的项目会保留在这里，随时可以恢复。</p>
          <Button onClick={onSwitchStatus}>查看进行中的项目</Button>
        </>
      ) : (
        <>
          <p>在同一张画布上整理灵感、款式和面料。</p>
          <Button onClick={onCreate} variant="primary">创建第一个项目</Button>
        </>
      )}
    </section>
  );
}
