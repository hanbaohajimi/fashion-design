"use client";

import { memo, type ReactNode, type Ref } from "react";
import { Menu } from "../../../components/ui";
import { useAssistantWindow } from "../../../components/AssistantWindow";
import type { WorkflowConversationSummary } from "../agent/agent-api";
import { AssistantIconButton } from "./AssistantIconButton";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./assistant-redesign.module.css";

// Keep the paged menu and its search index out of the draft/stream render path.
export const AssistantHistoryMenu = memo(function AssistantHistoryMenu({
  conversations,
  currentId,
  busy,
  hasMore,
  pageLoading,
  pageError,
  onLoad,
  onSelect,
}: {
  conversations: readonly WorkflowConversationSummary[];
  currentId: string;
  busy: boolean;
  hasMore: boolean;
  pageLoading: boolean;
  pageError: string | null;
  onLoad: () => void;
  onSelect: (id: string) => void;
}) {
  const title = conversations.find((item) => item.id === currentId)?.title || "新对话";
  return (
    <Menu
      label="历史对话"
      searchPlaceholder="搜索历史对话"
      disabled={busy}
      className={styles.historyMenu}
      align="start"
      trigger={
        <>
          <span title={title}>{title}</span>
          <WorkspaceIcon name="chevron" />
        </>
      }
    >
      {conversations.map((item) => (
        <button
          key={item.id}
          type="button"
          data-conversation-id={item.id}
          className={styles.historyItem}
          aria-current={item.id === currentId ? "true" : undefined}
          onClick={() => onSelect(item.id)}
        >
          <WorkspaceIcon name="comment" />
          <span title={item.title}>{item.title || "未命名对话"}</span>
          {item.id === currentId ? <WorkspaceIcon name="check" /> : null}
        </button>
      ))}
      <p className={styles.menuHint}>
        {conversations.length ? `已载入 ${conversations.length} 条对话` : "发送第一条需求，开始新的对话。"}
      </p>
      {hasMore || pageError ? (
        <button data-menu-keep-open type="button" disabled={pageLoading} onClick={onLoad}>
          {pageLoading ? "正在读取…" : pageError ? "重试读取对话" : "读取更早对话"}
        </button>
      ) : null}
      {pageError ? <p role="alert" className={styles.menuHint}>{pageError}</p> : null}
    </Menu>
  );
});

export function AssistantHeader({
  busy,
  onNew,
  history,
  settingsRef,
  children,
}: {
  busy: boolean;
  onNew: () => void;
  history: ReactNode;
  settingsRef: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const window = useAssistantWindow();
  const floating = window?.mode === "floating";
  return (
    <header
      className={styles.header}
      {...window?.dragProps}
      aria-label={floating ? "移动设计助手" : "设计助手工具栏"}
      aria-description={
        floating
          ? "拖动或使用方向键移动，Shift 加大步幅，Enter 确定，Escape 撤销。"
          : undefined
      }
    >
      {history}
      <div className={styles.headerActions}>
        <AssistantIconButton
          label="新建对话"
          icon="new_chat"
          disabled={busy}
          onClick={onNew}
        />
        {window && window.mode !== "mobile" ? (
          <AssistantIconButton
            label={
              floating
                ? window.canDock
                  ? "停靠到右侧"
                  : "空间不足，暂时无法停靠"
                : "切换为浮窗"
            }
            icon={floating ? "dock" : "float"}
            disabled={floating && !window.canDock}
            onClick={() =>
              window.setPresentation(floating ? "docked" : "floating")
            }
          />
        ) : null}
        <Menu
          label="助手设置"
          triggerRef={settingsRef}
          tooltip="更多助手操作"
          className={styles.iconMenu}
          trigger={<WorkspaceIcon name="more" />}
        >
          {children}
          {floating ? (
            <button type="button" onClick={window.reset}>
              <WorkspaceIcon name="reset" />
              恢复默认位置
            </button>
          ) : null}
        </Menu>
        {window ? (
          <AssistantIconButton
            label={window.mode === "mobile" ? "返回画布" : "收起设计助手"}
            icon={window.mode === "mobile" ? "back" : "minimize"}
            onClick={window.close}
          />
        ) : null}
      </div>
    </header>
  );
}
