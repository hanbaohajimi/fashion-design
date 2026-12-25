"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { SearchField } from "../../../components/SearchField";
import { createImeGuard } from "../../../components/assistant-ime";
import { creationCatalog } from "./creation-catalog";
import type { CanvasProjectFunction } from "./canvas-project-functions";
import { WorkspaceToolIcon } from "../../projects/WorkspaceToolIcon";
import type { CanvasCreationModule } from "@fashion/shared";
import { WorkspaceIcon, type AssistantIconName } from "./WorkspaceIcon";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import { WorkflowDialog } from "./WorkflowDialog";
import styles from "./creation-catalog-panel.module.css";

const objectEntry = {
  id: "canvas-objects",
  title: "画布对象",
  description: "查找、定位和管理画布中的素材",
  category: "画布管理",
};
const categories = ["图片", "工作台", "项目资料", "画布管理"];
type CatalogEntry = CanvasProjectFunction & { module?: CanvasCreationModule };
const aliases: Record<string, string> = {
  "canvas-objects": "图层 查找素材 定位 隐藏 锁定",
  collections: "系列规划",
};
const icons: Record<string, AssistantIconName> = {
  image: "image",
  collections: "compare",
  "image-inpaint": "inpaint",
  "image-erase": "erase",
  "image-remove_background": "remove_background",
  "image-crop": "resize",
  "image-outpaint": "expand",
  "image-orient": "orient",
  "image-adjust": "adjust",
  "canvas-objects": "group_objects",
  "image-creation-history": "history",
  "project-files": "results",
  "canvas-export": "download",
  "canvas-freehand": "markup_pen",
  "canvas-help": "requirements",
};

function CatalogIcon({ entry }: { entry: CatalogEntry }) {
  const toolIcon = entry.icon ?? entry.panel;
  return toolIcon
    ? <WorkspaceToolIcon name={toolIcon} size={20} />
    : <WorkspaceIcon name={icons[entry.id] ?? "functions"} />;
}

function searchRank(entry: CatalogEntry, query: string) {
  const title = entry.title.toLocaleLowerCase();
  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (title.includes(query)) return 2;
  const keywords = `${title} ${entry.description} ${aliases[entry.id] ?? ""}`.toLocaleLowerCase();
  return query.split(/\s+/u).every(term => keywords.includes(term)) ? 3 : -1;
}

interface CatalogProps {
  search: string;
  recent: readonly string[];
  editable: boolean;
  onSearch: (value: string) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
  onOpenObjects: () => void;
  projectFunctions?: readonly CanvasProjectFunction[];
}

// Only a dismissal waits for the exit. Selecting a tool unmounts the catalog
// immediately so the next panel owns focus and Escape from its first frame.
export function CreationCatalogPanel({ onClose, ...props }: CatalogProps) {
  const [open, setOpen] = useState(true);
  const dismiss = () => setOpen(false);
  return (
    <WorkflowDialog
      open={open}
      label="全部功能模块"
      className={styles.dialog}
      returnFocusSelector='[data-guide="workspace-functions"]'
      onClose={dismiss}
      onAfterClose={onClose}
    >
      <CatalogContents {...props} onClose={dismiss} />
    </WorkflowDialog>
  );
}

function CatalogContents({
  search,
  recent,
  editable,
  onSearch,
  onClose,
  onOpen,
  onOpenObjects,
  projectFunctions = [],
}: CatalogProps) {
  const entries: CatalogEntry[] = [...creationCatalog, ...projectFunctions, objectEntry];
  const id = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [ime] = useState(createImeGuard);
  const query = search.trim().toLocaleLowerCase();
  const disabled = (entry: CatalogEntry) => Boolean(entry.disabled || (entry.module && !editable && entry.module !== "collections"));
  const matches = query ? entries.map(entry => ({ entry, rank: searchRank(entry, query) }))
    .filter(match => match.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(match => match.entry) : [];
  const recentIds = new Set(recent.map(entryId => entryId === "project-planning" ? "collections" : entryId));
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const groups = (query ? [{ title: "匹配功能", items: matches }] : [
    { title: "最近使用", items: [...recentIds].flatMap(entryId => byId.get(entryId) ?? []) },
    ...categories.map((title) => ({
      title,
      items: entries.filter((entry) => entry.category === title),
    })),
  ]).filter((group) => group.items.length > 0);
  const suggested = matches.find(entry => !disabled(entry));

  function openEntry(entryId: string) {
    if (entryId === "canvas-objects") onOpenObjects();
    else onOpen(entryId);
  }

  function updateSearch(value: string) {
    onSearch(value);
    if (results.current) results.current.scrollTop = 0;
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (ime.blocks(event.nativeEvent)) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    const fromSearch = event.target === searchInput.current;
    if (fromSearch && event.key === "Enter" && suggested) {
      event.preventDefault();
      if (!event.repeat) openEntry(suggested.id);
      return;
    }
    const down = event.key === "ArrowDown";
    if (!down && event.key !== "ArrowUp") return;
    const buttons = Array.from(results.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const index = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
    if (!fromSearch && index < 0) return;
    const next = fromSearch ? (down ? buttons[0] : buttons.at(-1))
      : down ? buttons[index + 1] : buttons[index - 1] ?? searchInput.current;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div
      className={styles.panel}
      data-canvas-panel="functions"
      data-searching={Boolean(query)}
      onKeyDown={handleKeys}
      onKeyDownCapture={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // The canvas handles Escape natively before React's bubbling handlers.
        event.stopPropagation();
        if (ime.blocks(event.nativeEvent)) return;
        event.preventDefault();
        onClose();
      }}
    >
      <CanvasPanelHeader title="全部功能" onClose={onClose} closeLabel="关闭全部功能" className={styles.header} />
      <div className={styles.searchRow}>
        <SearchField
          className={styles.search}
          ref={searchInput}
          autoFocus
          aria-label="搜索功能"
          placeholder="搜索功能"
          value={search}
          clearLabel="清除搜索"
          onClear={() => {
            updateSearch("");
            searchInput.current?.focus();
          }}
          onChange={(event) => updateSearch(event.target.value)}
          onCompositionStart={ime.start}
          onCompositionEnd={ime.end}
        />
      </div>
      <div className={styles.body} ref={results}>
        {groups.map((group, index) => (
          <section
            className={styles.section}
            key={group.title}
            aria-labelledby={`${id}-${index}`}
          >
            <h3 id={`${id}-${index}`}>{group.title}</h3>
            <div className={styles.items}>
              {group.items.map((entry) => (
                <button
                  className={styles.entry}
                  key={entry.id}
                  type="button"
                  aria-label={entry.title}
                  aria-describedby={`${id}-${index}-${entry.id}`}
                  disabled={disabled(entry)}
                  data-suggested={entry.id === suggested?.id || undefined}
                  onClick={() => openEntry(entry.id)}
                >
                  <span className={styles.icon}>
                    <CatalogIcon entry={entry} />
                  </span>
                  <span className={styles.entryText}>
                    <span className={styles.name}>{entry.title}</span>
                    <span className={styles.description} id={`${id}-${index}-${entry.id}`}>
                      {entry.description}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 ? (
          <p className={styles.empty} role="status">
            没有找到相关功能
          </p>
        ) : null}
      </div>
      <footer className={styles.keys} aria-label="功能搜索快捷键">
        <span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </footer>
    </div>
  );
}
