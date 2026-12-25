import { Button } from "../../components/ui";
import { ProjectPlaceholder } from "./ProjectPlaceholder";
import styles from "./projects.module.css";

interface EmptyStateProps {
  readonly archived: boolean;
  readonly onClearSearch: () => void;
  readonly onCreate: () => void;
  readonly searching: boolean;
}

export function EmptyState({
  archived,
  onClearSearch,
  onCreate,
  searching,
}: EmptyStateProps) {
  return (
    <section className={styles.emptyState}>
      <ProjectPlaceholder width={128} variant={searching ? "search" : archived ? "archive" : "project"} />
      <h2>{searching ? "没有找到相符的项目" : archived ? "暂无归档项目" : "还没有项目"}</h2>
      {searching ? (
        <>
          <p>试试其他关键词，或查看全部{archived ? "已归档" : "进行中"}项目。</p>
          <Button onClick={onClearSearch}>清空搜索</Button>
        </>
      ) : archived ? (
        <p>归档后的项目会保留在这里，随时可以恢复。</p>
      ) : (
        <Button onClick={onCreate}>创建第一个项目</Button>
      )}
    </section>
  );
}
