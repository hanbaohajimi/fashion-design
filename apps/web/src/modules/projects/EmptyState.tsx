import { EmptyState as SharedEmptyState, Button } from "../../components/ui";

interface EmptyStateProps {
  readonly archived: boolean;
  readonly onClearSearch: () => void;
  readonly searching: boolean;
}

export function EmptyState({
  archived,
  onClearSearch,
  searching,
}: EmptyStateProps) {
  if (searching) {
    return (
      <SharedEmptyState title="没有找到相符的项目" action={<Button onClick={onClearSearch}>清空搜索</Button>} />
    );
  }

  if (archived) {
    return (
      <SharedEmptyState title="暂无归档项目" />
    );
  }

  return (
    <SharedEmptyState title="还没有项目" />
  );
}
