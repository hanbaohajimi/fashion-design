"use client";

import { useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import {
  DefaultColorStyle,
  DefaultSizeStyle,
  useEditor,
  useValue,
  type TLDefaultColorStyle,
  type TLDefaultSizeStyle,
} from "tldraw";
import { BoardProjectContext } from "../board-context";
import { ToolRail } from "../ToolRail";
import { BottomToolbarIcon } from "../BottomToolbarIcon";
import { DesignAssistantEntry } from "../assistant-orb/DesignAssistantEntry";
import { CanvasWelcome } from "./CanvasWelcome";
import { CanvasObjectsPanel } from "./CanvasObjectsPanel";
import { CanvasObjectHistory, type CanvasHistoryTarget } from "./CanvasObjectHistory";
import type { ImageToolEntry } from "./image-tool-entry";
import styles from "./infinite-workspace.module.css";
import { CreationCatalogContext, CreationWorkspaceContext } from "./creation-context";
import WarmTooltip, { TooltipButton } from "../../../components/WarmTooltip";
import { AddNodeMenu } from "./AddNodeMenu";
import { WorkspaceIcon } from "./WorkspaceIcon";

const colors: readonly [TLDefaultColorStyle, string, string][] = [
  ["black", "墨黑", "#1d1d1d"],
  ["green", "绿色", "#446a38"],
  ["blue", "蓝色", "#4263eb"],
  ["red", "红色", "#e03131"],
  ["orange", "橙色", "#f08c00"],
  ["grey", "灰色", "#7b7b7b"],
];
const sizes: readonly [TLDefaultSizeStyle, string][] = [
  ["s", "细"],
  ["m", "中"],
  ["l", "粗"],
  ["xl", "特粗"],
];

export interface CanvasToolActions {
  projectFunctions?: readonly import("./canvas-project-functions").CanvasProjectFunction[];
  onProjectFunction?: (id: string) => void | Promise<void>;
  onFunctionsReady?: (ready: boolean) => void;
  toolsOpen: boolean;
  collectionsOpen: boolean;
  onOpenCollections: () => void;
  onOpenFabrics: () => void;
  onOpenSketch: () => void;
  onUpload: () => void;
  onUseTools: () => void;
  onStartConversation?: (focusInput: boolean) => void;
  assistantOpen?: boolean;
  assistantPanelId?: string;
  onToggleAssistant?: () => void;
  onAssistantLauncher?: (element: HTMLButtonElement | null) => void;
  onCanvasPanelOpenChange?: (open: boolean) => void;
  onObjectHistoryOpenChange?: (open: boolean) => void;
  onOpenAssetHistory?: (nodeId: string, assetId: string) => boolean;
  onOpenImageTool?: (nodeId: string, assetId: string, action: ImageToolEntry) => void;
}

export function CanvasTools({
  projectId,
  actions,
  ready,
  canEdit,
}: {
  projectId: string;
  actions: CanvasToolActions;
  ready: boolean;
  canEdit: boolean;
}) {
  const editor = useEditor();
  useEffect(() => {
    const retireNoteShortcut = (event: KeyboardEvent) => {
      if (event.code !== "KeyN" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !editor.getInstanceState().isFocused) return;
      if (event.target instanceof HTMLElement && (event.target.matches("input,textarea,select") || event.target.isContentEditable)) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", retireNoteShortcut, true);
    return () => window.removeEventListener("keydown", retireNoteShortcut, true);
  }, [editor]);
  const creation = useContext(CreationWorkspaceContext);
  const onAssistantLauncher = actions.onAssistantLauncher;
  const attachAssistantLauncher = useCallback((element: HTMLButtonElement | null) => {
    onAssistantLauncher?.(element);
  }, [onAssistantLauncher]);
  const [showObjects, setShowObjects] = useState(false);
  const [history, setHistory] = useState<CanvasHistoryTarget | null>(null);
  const openHistory = useCallback((target: CanvasHistoryTarget) => setHistory(target), []);
  const onObjectHistoryOpenChange = actions.onObjectHistoryOpenChange;
  useEffect(() => { onObjectHistoryOpenChange?.(history !== null); }, [history, onObjectHistoryOpenChange]);
  useEffect(() => () => onObjectHistoryOpenChange?.(false), [onObjectHistoryOpenChange]);
  const objectsId = useId();
  const objectsButton = useRef<HTMLButtonElement>(null);
  const registerObjects = creation?.registerObjects;
  useEffect(() => registerObjects?.(() => setShowObjects(true)), [registerObjects]);
  const closeObjects = useCallback(() => { setShowObjects(false); objectsButton.current?.focus(); }, []);
  const onCanvasPanelOpenChange = actions.onCanvasPanelOpenChange;
  useEffect(() => { onCanvasPanelOpenChange?.(showObjects); }, [onCanvasPanelOpenChange, showObjects]);
  useEffect(() => () => { onCanvasPanelOpenChange?.(false); }, [onCanvasPanelOpenChange]);
  const state = useValue(
    "canvas-tool-state",
    () => {
      const selected = editor.getSelectedShapes();
      const shared = editor.getSharedStyles();
      const color = shared.get(DefaultColorStyle);
      const size = shared.get(DefaultSizeStyle);
      return {
        tool: editor.getCurrentToolId(),
        hasLocked: selected.some((shape) => editor.isShapeOrAncestorLocked(shape)),
        hasShapes: editor.getCurrentPageShapes().length > 0,
        styleSelection:
          selected.length > 0 &&
          selected.every((shape) =>
            ["draw", "text", "note"].includes(shape.type),
          ),
        color:
          color?.type === "shared"
            ? color.value
            : editor.getStyleForNextShape(DefaultColorStyle),
        size:
          size?.type === "shared"
            ? size.value
            : editor.getStyleForNextShape(DefaultSizeStyle),
      };
    },
    [editor],
  );
  const editable = ready && canEdit;
  const showStyles =
    editable && (["draw", "text"].includes(state.tool) || state.styleSelection);

  return (
    <div
      className={styles.controls}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <BoardProjectContext.Provider value={projectId}>
        <ToolRail {...actions} embedded ready={ready} {...(creation ? { addNodeControl: <AddNodeMenu disabled={!editable || creation.creating} creationReady={creation.creationReady} creationUnavailable={creation.creationUnavailable} onCreate={creation.createNode} onUpload={() => creation.openResources("upload")} onExisting={() => creation.openResources("existing")} /> } : {})}>
          <div className={styles.railExtras}>
            <CreationCatalogContext.Consumer>
              {catalog => (
                <WarmTooltip content="全部功能模块"><button
                  ref={objectsButton}
                  className={styles.designToolsButton}
                  type="button"
                  aria-label="全部功能模块"
                  data-guide="workspace-functions"
                  aria-expanded={catalog?.visible ?? actions.toolsOpen}
                  data-canvas-menu-trigger
                  disabled={!ready}
                  onClick={catalog?.toggle ?? actions.onUseTools}
                >
                  <BottomToolbarIcon name="modules" />
                </button></WarmTooltip>
              )}
            </CreationCatalogContext.Consumer>
          </div>
          {actions.assistantPanelId && actions.onToggleAssistant ? (
            <div className={styles.assistantEntry}>
              <DesignAssistantEntry
                variant="toolbar"
                panelId={actions.assistantPanelId}
                expanded={Boolean(actions.assistantOpen)}
                ref={attachAssistantLauncher}
                onClick={actions.onToggleAssistant}
              />
            </div>
          ) : null}
        </ToolRail>
      </BoardProjectContext.Provider>
      {ready && showObjects ? <CanvasObjectsPanel id={objectsId} editable={editable} onClose={closeObjects} onHistory={openHistory} /> : null}
      {history ? <CanvasObjectHistory key={history.assetId} target={history} onClose={() => setHistory(null)} onOpenWorkspace={editable && actions.onOpenAssetHistory ? () => actions.onOpenAssetHistory?.(history.nodeId ?? "", history.assetId) ?? false : undefined} /> : null}
      {showStyles && !showObjects && !state.hasLocked ? (
        <div
          className={styles.drawingSettings}
          aria-label="绘制设置"
        >
          <fieldset>
            <legend>颜色</legend>
            <div className={styles.colorOptions}>
              {colors.map(([color, label, hex]) => (
                <TooltipButton
                  key={color}
                  type="button"
                  aria-label={label}
                  aria-pressed={state.color === color}
                  onClick={() => {
                    editor.setStyleForNextShapes(DefaultColorStyle, color);
                    editor.setStyleForSelectedShapes(DefaultColorStyle, color);
                  }}
                >
                  <span style={{ background: hex }} />
                  {state.color === color ? (
                    <span className={styles.colorCheck}>
                      <WorkspaceIcon name="check" />
                    </span>
                  ) : null}
                </TooltipButton>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>{state.tool === "text" ? "字号" : "粗细"}</legend>
            <div className={styles.sizeOptions}>
              {sizes.map(([size, label]) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={state.size === size}
                  onClick={() => {
                    editor.setStyleForNextShapes(DefaultSizeStyle, size);
                    editor.setStyleForSelectedShapes(DefaultSizeStyle, size);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      ) : null}
      {ready && !state.hasShapes && state.tool === "select" ? (
        <CanvasWelcome canEdit={canEdit} assistantOpen={Boolean(actions.assistantOpen)} onStart={actions.onStartConversation} onUpload={actions.onUpload} onSketch={actions.onOpenSketch} />
      ) : null}
    </div>
  );
}
