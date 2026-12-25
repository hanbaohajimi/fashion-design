"use client";

import { memo, useCallback, useContext, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { CreationCatalogContext } from "./creation-context";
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
  collections: "系列规划 系列扩款",
  "image-remove_background": "抠图 去背景 去底",
  "image-inpaint": "重绘 局部重绘",
  "image-erase": "消除 消除笔",
  "image-outpaint": "扩图 扩边",
  "image-adjust": "调色 色温",
  "project-runway": "走秀 秀场",
  "project-fitting-room": "独立试衣间 虚拟试衣 360° 展示",
  "canvas-freehand": "白板 画笔",
  "canvas-help": "帮助 指引",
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

function searchRank(entry: CatalogEntry, query: string, terms: readonly string[]) {
  const title = entry.title.toLocaleLowerCase();
  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (title.includes(query)) return 2;
  const keywords = `${title} ${entry.category} ${entry.description} ${aliases[entry.id] ?? ""}`.toLocaleLowerCase();
  return terms.every(term => keywords.includes(term)) ? 3 : -1;
}

// Only measure on a vertical key press. The grid can change column count
// while the dialog is open, and entire rows can be disabled in read-only mode.
function adjacentRow(buttons: HTMLButtonElement[], current: HTMLButtonElement, down: boolean) {
  const { offsetTop: top, offsetLeft: left } = current;
  const index = buttons.indexOf(current);
  const step = down ? 1 : -1;
  let next: HTMLButtonElement | undefined;
  for (let i = index + step; i >= 0 && i < buttons.length; i += step) {
    const candidate = buttons[i];
    if (!candidate || candidate.offsetTop === top) continue;
    if (next && candidate.offsetTop !== next.offsetTop) break;
    if (!next || Math.abs(candidate.offsetLeft - left) < Math.abs(next.offsetLeft - left)) {
      next = candidate;
    }
  }
  return next;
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

// Only the trigger, the selection controls and the dialog need to respond
// when the catalog opens. Keep the canvas and the composer independent.
export interface CreationCatalogHandle {
  open: () => void;
  leave: () => void;
}

export function CreationCatalogHost({
  ref,
  children,
  ...props
}: Omit<CatalogProps, "search" | "onSearch" | "onClose"> & {
  ref: Ref<CreationCatalogHandle>;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<"idle" | "open" | "closed">("idle");
  const visible = phase === "open";
  const [search, setSearch] = useState("");
  const [session, setSession] = useState(0);
  useImperativeHandle(ref, () => ({
    open: () => setPhase("open"),
    leave: () => {
      // A tool handoff must release modal focus immediately, without waiting
      // for the normal dismissal animation.
      setPhase("idle");
      setSession(value => value + 1);
    },
  }), []);
  const catalog = useMemo(() => ({
    visible,
    toggle: () => setPhase(value => value === "open" ? "closed" : "open"),
  }), [visible]);
  return (
    <CreationCatalogContext.Provider value={catalog}>
      {children}
      <CreationCatalogPanel
        {...props} key={session} visible={visible} keepMounted={phase !== "idle"}
        search={search} onSearch={setSearch} onClose={() => setPhase("closed")}
      />
    </CreationCatalogContext.Provider>
  );
}

export function CatalogSelection({ children, preserve = false }: {
  children: ReactNode;
  preserve?: boolean;
}) {
  const catalog = useContext(CreationCatalogContext);
  if (!preserve) return catalog?.visible ? null : children;
  // Preserve the image draft and its measured height while the modal is open.
  return <div style={{ display: "contents", visibility: catalog?.visible ? "hidden" : undefined }}>{children}</div>;
}

export function CreationCatalogPanel({ visible = true, keepMounted = false, onClose, ...props }: CatalogProps & {
  visible?: boolean;
  keepMounted?: boolean;
}) {
  const [closing, setClosing] = useState(false);
  const dismiss = useCallback(() => setClosing(true), []);
  return (
    <WorkflowDialog
      open={visible && !closing}
      keepMounted={keepMounted}
      label="全部功能模块"
      className={styles.dialog}
      returnFocusSelector='[data-guide="workspace-functions"]'
      onClose={dismiss}
      onAfterClose={() => {
        setClosing(false);
        onClose();
      }}
    >
      <CatalogContents {...props} onClose={dismiss} />
    </WorkflowDialog>
  );
}

const CatalogContents = memo(function CatalogContents({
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
  // Let showModal() focus search directly instead of focusing the close button first.
  const attachSearch = useCallback((input: HTMLInputElement | null) => {
    searchInput.current = input;
    if (input) input.autofocus = true;
  }, []);
  const results = useRef<HTMLDivElement>(null);
  const [ime] = useState(createImeGuard);
  const query = search.trim().normalize("NFKC").toLocaleLowerCase();
  const terms = query.split(/\s+/u);
  const disabled = (entry: CatalogEntry) => Boolean(entry.disabled || (entry.module && !editable && entry.module !== "collections"));
  const matches = query ? entries.map(entry => ({ entry, rank: searchRank(entry, query, terms) }))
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

  function clearSearch() {
    updateSearch("");
    searchInput.current?.focus();
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
    const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (!vertical && (fromSearch || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))) return;
    const buttons = Array.from(results.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const down = event.key === "ArrowDown";
    let next: HTMLElement | null | undefined;
    if (fromSearch) {
      next = down ? buttons[0] : buttons.at(-1);
    } else {
      if (!(event.target instanceof HTMLButtonElement) || !results.current?.contains(event.target)) return;
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      if (event.key === "Home") next = buttons[0];
      else if (event.key === "End") next = buttons.at(-1);
      else if (vertical && !query) next = adjacentRow(buttons, event.target, down);
      else next = buttons[index + (down || event.key === "ArrowRight" ? 1 : -1)];
      if (!next && event.key === "ArrowUp") next = searchInput.current;
    }
    event.preventDefault();
    next?.focus();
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
      <CanvasPanelHeader title="全部功能" onClose={onClose} closeLabel="关闭全部功能" className={styles.header}>
        <span className={styles.matchSummary} aria-live="polite" aria-atomic="true">
          {matches.length > 0 ? suggested ? `找到 ${matches.length} 项` : `${matches.length} 项暂不可用` : null}
        </span>
      </CanvasPanelHeader>
      <div className={styles.searchRow}>
        <SearchField
          className={styles.search}
          ref={attachSearch}
          aria-label="搜索功能"
          aria-controls={`${id}-results`}
          placeholder="搜索功能或用途，如抠图、调色"
          value={search}
          clearLabel="清除搜索"
          onClear={clearSearch}
          onChange={(event) => updateSearch(event.target.value)}
          onCompositionStart={ime.start}
          onCompositionEnd={ime.end}
        />
      </div>
      <div className={styles.body} ref={results} id={`${id}-results`}>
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
                  data-category={entry.category}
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
                  {query ? <span className={styles.category}>{entry.category}</span> : null}
                </button>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 ? (
          <div className={styles.empty}>
            <p role="status">没有找到相关功能</p>
            <button type="button" onClick={clearSearch}>查看全部功能</button>
          </div>
        ) : null}
      </div>
      <footer className={styles.keys} aria-label="功能搜索快捷键">
        <span><kbd className={styles.horizontalKey}>←</kbd> <kbd>↑</kbd> <kbd>↓</kbd> <kbd className={styles.horizontalKey}>→</kbd> 选择</span>
        {!query || suggested ? <span><kbd>Enter</kbd> 打开</span> : null}
        <span><kbd>Esc</kbd> 关闭</span>
      </footer>
    </div>
  );
});
