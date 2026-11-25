"use client";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { discardWorkspaceDrafts } from "../../../components/drafts/draft-repository";
import { WorkspaceSplit } from "../../../components/WorkspaceSplit";
import { PageStatus } from "../../../components/PageStatus";
import { useFeatureGuide } from "../../../components/feature-guide/FeatureGuideProvider";
import { locateCanvasMaterial, visibleCanvasShapes } from "./canvas-visibility";
import { selectedMaterialShapes, visibleGeneratedFilePlacements } from "./canvas-placements";
import { RUNWAY_REFERENCE_LABELS, type RunwayReferenceKind, type RunwayReferencePicker } from "../../runway/runway-ui";
import type { RunwayEntry } from "./CanvasProjectWorkspace";
import { renderCanvasExport } from "./canvas-export-images";
import { CanvasExportDialog } from "./CanvasExportDialog";
import { privateRequestSignal } from "../../auth/private-fetch";
import { CanvasSourceRecovery } from "./CanvasSourceRecovery";
import { useWorkspaceFocusMode } from "../../../components/WorkspaceChrome";
import { useWorkspaceLayout } from "./use-workspace-layout";
import { GeneratedFilesPanel } from "./GeneratedFilesPanel";
import type { ImageToolEntryRequest } from "./image-tool-entry";
import { InfiniteWorkspace, type InfiniteWorkspaceHandle } from "./InfiniteWorkspace";
import { fetchCanvas, initializeCanvas, prepareCanvasImageAsset, runCanvasCommand } from "./canvas-api";
import { useCanvasCommand } from "./use-canvas-command";
import { useCanvasNavigationGuard } from "./use-canvas-navigation-guard";
import { CanvasAction } from "./CanvasAction";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import panelStyles from "./canvas-panel.module.css";
import { canvasMaterialTypeSchema, workflowInputPorts, workflowToolKeySchema, type CanvasDocumentView } from "@fashion/shared";
import { markMotion } from "../../../components/motion/events";
import { useAuth } from "../../auth/AuthProvider";
import { WorkflowImageInputs } from "./WorkflowImageInputs";
import {
  WorkflowDetailWorkspace,
  type DetailOrigin,
} from "./WorkflowDetailWorkspace";
import {
  WorkspaceDraftProvider,
  WorkspaceDraftStore,
  useWorkspaceDraftRevision,
} from "./workspace-drafts";
import detailStyles from "./workflow-detail-workspace.module.css";

import { CanvasProjectMenu } from "./CanvasProjectMenu";
import { CanvasShortcutEntry } from "./CanvasShortcutEntry";
import { canvasProjectFunctions, type CanvasProjectPanel } from "./canvas-project-functions";
import { fittingRoomHref } from "../../studio/fitting-room/fitting-room-state";
import { useGuardedRouter } from "../../use-guarded-router";
import {
  Button,
  Dialog,
} from "../../../components/ui";
import { motionOptions } from "../../../components/ui-config";
import controls from "../../../components/ui.module.css";
import {
  getWorkflowToolCatalog,
  getWorkflowToolContract,
  type WorkflowToolKey,
} from "@fashion/shared";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Editor, type TLShapeId, useValue } from "tldraw";

import { fetchProject } from "../../projects/projects-api";
import { peekProjectIntake } from "../../projects/project-intake";
import {
  createAgentConversation,
} from "../agent/agent-api";
import { BoardProjectContext } from "../board-context";
import { CollectionDrawer } from "../generation/CollectionDrawer";
import { userFacingError } from "../../../components/user-facing-error";
import { BoardSkeleton } from "../BoardSkeleton";
import { WorkflowAssetWorkspace } from "./WorkflowAssetWorkspace";
import { WorkflowSketchEditor } from "./WorkflowSketchEditor";
import {
  type WorkflowAssetType,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowOperation,
  type WorkflowToolType,
  WorkflowApiError,
  fetchWorkflow,
} from "./workflow-api";
import { displayNodeTitle, isWorkflowImageAsset, lineageOf, nodeSize } from "./workflow-graph";
import styles from "./workflow-canvas.module.css";
import { WorkflowAssistantPanel, type WorkflowAssistantDraftRequest } from "./WorkflowAssistantPanel";
import { NodeDetails, ToolSettings } from "./WorkflowNodeDetails";
import {
  WorkflowMaterialEntry,
  WorkflowFabricDialog,
} from "./WorkflowMaterialDialogs";
import { useSerialPolling } from "../../use-serial-polling";

interface WorkflowCanvasProps {
  readonly projectId: string;
}

type MenuTab = "assets" | "tools";

const ASSET_OPTIONS: readonly {
  type: WorkflowAssetType;
  title: string;
  hint: string;
}[] = [
  { type: "reference_text", title: "文字素材", hint: "设计需求、参考资料与备注" },
  { type: "reference_image", title: "上传图片", hint: "廓形、服装或灵感图" },
  { type: "swatch", title: "色彩参考", hint: "色号与配色说明" },
  { type: "sketch", title: "廓形草图", hint: "上传已绘制的草图" },
  { type: "fabric", title: "面料库", hint: "引用现有面料记录" },
];

const CREATIVE_STARTER_PROMPTS: Readonly<Record<string, string>> = {
  collection:
    "我想从一件适合秋冬通勤的外套开始做一组小系列。请先帮我梳理廓形、目标人群、面料方向与需要补充的信息，暂不生成图片。",
  material:
    "我想从一块自然肌理面料出发建立设计方向。请先分析它适合的触感、廓形、配色和穿着场景，整理成可以继续验证的设计约束，暂不生成图片。",
  lookbook:
    "我想为一个服装品牌做一组视觉提案。请先帮我梳理统一的视觉语言、画面结构、单品关系和需要补充的参考，暂不生成图片。",
};

function readProjectPrompt(projectId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return peekProjectIntake(window.sessionStorage, projectId);
  } catch {
    return null;
  }
}

function readCreativeStarterPrompt(): string | null {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get("starter");
  return id ? CREATIVE_STARTER_PROMPTS[id] ?? null : null;
}

const toolInputHints = {
  generate_text: "提示词与参考",
  generate_design: "提示词与参考",
  edit_design: "图片",
  transform_image: "设计图片",
};
const TOOL_OPTIONS = getWorkflowToolCatalog().map((tool) => ({
  type: tool.key,
  title: tool.name,
  hint: `${toolInputHints[tool.key]} → ${tool.output.type === "reference_text" ? "文字素材" : "图片"}`,
}));

export default function WorkflowCanvas({ projectId }: WorkflowCanvasProps) {
  const { session } = useAuth();
  return <WorkflowCanvasSession key={`${session?.user.id ?? "guest"}:${projectId}`} projectId={projectId} />;
}

const CanvasProjectWorkspace = dynamic(() => import("./CanvasProjectWorkspace"), { ssr: false });
const ASSISTANT_PANEL_ID = "workflow-design-assistant";

function WorkflowCanvasSession({ projectId }: WorkflowCanvasProps) {
  const router = useGuardedRouter();
  const query = useSearchParams();
  const [functionsReady, setFunctionsReady] = useState(false);
  const [assistantLauncher, setAssistantLauncher] = useState<HTMLButtonElement | null>(null);
  const [projectWorkspace, setProjectWorkspace] = useState<{ active: CanvasProjectPanel | null; visited: CanvasProjectPanel[] }>({ active: null, visited: [] });
  const [runwayEntry, setRunwayEntry] = useState<RunwayEntry | null>(null);
  const [runwayPick, setRunwayPick] = useState<{
    kind: RunwayReferenceKind;
    previousSelection: TLShapeId[];
    onPick: (assetIds: readonly string[]) => void;
  } | null>(null);
  const requestedRunwayKind = query.get("runwayPick");
  const requestedRunwayShow = query.get("showId");
  const requestedRunwayRun = query.get("runId");
  const { session } = useAuth();
  const { startGuide } = useFeatureGuide();
  const [intakePrompt] = useState(() => readProjectPrompt(projectId));
  const [starterPrompt] = useState(() => intakePrompt ?? readCreativeStarterPrompt());
  const [graph, setGraph] = useState<WorkflowGraph | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [assistantFocusRequest, setAssistantFocusRequest] = useState(0);
  const [assistantFocusInput, setAssistantFocusInput] = useState(false);
  const assistantPointer = useRef("mouse");
  const [referenceRequest, setReferenceRequest] = useState<{
    nodeId?: string;
    nodeIds?: string[];
    nonce: number;
    instances?: Readonly<Record<string, readonly string[]>>;
    conversationId?: string | null;
    notice?: string;
    onConsumed?: () => void;
  } | null>(null);
  const [assistantDraftRequest, setAssistantDraftRequest] = useState<WorkflowAssistantDraftRequest | null>(null);
  const [referencesPreparing, setReferencesPreparing] = useState(false);
  const referenceFlight = useRef(false);
  const intakePromptOpened = useRef(false);
  const referenceConversation = useRef(activeConversationId);
  const canvasHandle = useRef<InfiniteWorkspaceHandle | null>(null);
  const openShortcut = useCallback(async (entryId: string, requestId: string) => {
    const handle = canvasHandle.current;
    if (!handle) throw new Error("画布尚未就绪，请稍后重试。");
    await handle.openFunction(entryId, requestId);
    if (canvasHandle.current?.editor !== handle.editor) throw new Error("工作区已切换，请回到原项目继续。");
  }, []);
  const changeAssistantConversation = useCallback((id: string | null) => {
    referenceConversation.current = id;
    setActiveConversationId(id);
  }, []);
  const [sourceEditor, setSourceEditor] = useState<Editor | null>(null);
  const sourceReadOnly = useValue("canvas-image-tool-permission", () => sourceEditor?.getIsReadonly() ?? true, [sourceEditor]);
  const [initialCanEdit, setInitialCanEdit] = useState(false);
  const canvasCanEdit = sourceEditor ? !sourceReadOnly : initialCanEdit;
  useEffect(() => {
    if (!sourceEditor || !requestedRunwayKind || !Object.hasOwn(RUNWAY_REFERENCE_LABELS, requestedRunwayKind)) return;
    const frame = requestAnimationFrame(() => {
      setRunwayEntry({ showId: requestedRunwayShow, runId: requestedRunwayRun, kind: requestedRunwayKind as RunwayReferenceKind });
      setProjectWorkspace(current => ({
        active: "runway",
        visited: current.visited.includes("runway") ? current.visited : [...current.visited, "runway"],
      }));
      const url = new URL(window.location.href);
      for (const key of ["runwayPick", "showId", "runId"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url);
    });
    return () => cancelAnimationFrame(frame);
  }, [sourceEditor, requestedRunwayKind, requestedRunwayShow, requestedRunwayRun]);
  const pickRunwayReference: RunwayReferencePicker = useCallback((kind, onPick) => {
    const editor = canvasHandle.current?.editor;
    if (!editor || editor.getIsReadonly()) throw new Error("当前画布暂时无法选图，请稍后重试。");
    const previousSelection = [...editor.getSelectedShapeIds()];
    editor.setCurrentTool("select");
    editor.setSelectedShapes([]);
    setRunwayPick({ kind, previousSelection, onPick });
  }, []);
  const consumeRunwayReference = useCallback(() => {
    setRunwayEntry(current => current ? { showId: current.showId, runId: current.runId } : null);
  }, []);
  const selectedRunwayImages = useValue("runway-reference-selection", () => {
    if (!sourceEditor || !runwayPick || !graph) return [];
    const assetIds = selectedMaterialShapes(sourceEditor).flatMap((shape) => {
      if (shape.type === "fashion-image" && "assetId" in shape.props && typeof shape.props.assetId === "string")
        return [shape.props.assetId];
      const node = graph.nodes.find(item => item.id === shape.meta.canvasNodeId);
      return node && ["candidate", "reference_image", "sketch"].includes(node.type)
        && node.status !== "proposed" && typeof node.payload.assetId === "string"
        ? [node.payload.assetId]
        : [];
    });
    return [...new Set(assetIds)];
  }, [sourceEditor, runwayPick, graph]);
  const finishRunwayPick = (confirmed: boolean) => {
    if (!runwayPick) return;
    if (confirmed) runwayPick.onPick(selectedRunwayImages);
    sourceEditor?.setSelectedShapes(runwayPick.previousSelection.filter(id => Boolean(sourceEditor.getShape(id))));
    setRunwayPick(null);
    const kind = runwayPick.kind;
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-canvas-project-panel="runway"] [data-runway-reference="${kind}"]`)?.focus();
    });
  };
  const [manualTool, setManualTool] = useState<{ node: WorkflowNode; inputs: string[]; instances: Readonly<Record<string, readonly string[]>> } | null>(null);
  const manualCommand = useCanvasCommand(projectId, "manual-tool-command");
  const [retryingManual, setRetryingManual] = useState(false);
  const executionConversation = useRef<Promise<string> | null>(null);
  const graphRef = useRef<WorkflowGraph | null>(null);
  const imageOpenRequests = useRef(new Map<TLShapeId, symbol>());
  const assistantDraftSequence = useRef(0);
  const editorRef = useRef<Editor | null>(null);
  const [projectName, setProjectName] = useState("设计项目");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusedCreationId, setFocusedCreationId] = useState<string | null>(null);
  const [menuTab, setMenuTab] = useState<MenuTab | null>(null);
  const [draftType, setDraftType] = useState<WorkflowAssetType | null>(null);
  const [fabricLibraryTrigger, setFabricLibraryTrigger] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sketchOpen, setSketchOpen] = useState(false);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  useEffect(() => {
    if (!starterPrompt) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("starter");
    window.history.replaceState(window.history.state, "", url);
  }, [projectId, starterPrompt]);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("collectionId");
    if (!requested || requested.length > 128) return;
    const frame = requestAnimationFrame(() => setCollectionId(requested));
    return () => cancelAnimationFrame(frame);
  }, [projectId]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailOrigin, setDetailOrigin] = useState<DetailOrigin | null>(null);
  const [detailSessions, setDetailSessions] = useState<string[]>([]);
  const [detailEpochs, setDetailEpochs] = useState<Record<string, number>>({});
  const [assetHistoryRequest, setAssetHistoryRequest] = useState<ImageToolEntryRequest & { nodeId: string } | null>(null);
  const assetHistorySequence = useRef(0);
  const [draftStore] = useState(() => new WorkspaceDraftStore());
  useWorkspaceDraftRevision(draftStore);
  const detailBaseline = (node: WorkflowNode) =>
    node.type === "candidate"
      // Image contents are immutable per asset; permissions gate actions separately.
      ? JSON.stringify([node.payload.assetId])
      : JSON.stringify([
          node.title,
          node.payload,
          node.canEditPayload,
          node.canForkPayload,
          node.status,
        ]);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const inspectedRef = useRef<string | null>(null);
  const detailReturnFocus = useRef<HTMLElement | null>(null);
  const detailReturnFocusSelector = useRef<string | null>(null);
  useLayoutEffect(() => {
    inspectedRef.current = inspectedId;
  }, [inspectedId]);
  const {
    mode: layoutMode,
    sidebarOpen,
    setSidebarOpen,
    mobileView,
    setMobileView,
    canDock,
    setPresentation,
  } = useWorkspaceLayout({ projectId, ...(session ? { accountId: session.user.id } : {}), defaultOpen: false, assistantWindow: true });
  const openAssistant = useCallback((focusInput = assistantPointer.current !== "touch") => {
    setAssistantFocusInput(focusInput);
    setSidebarOpen(true);
    setMobileView("assistant");
    if (focusInput) setAssistantFocusRequest(value => value + 1);
  }, [setSidebarOpen, setMobileView]);
  useEffect(() => {
    if (!intakePrompt || intakePromptOpened.current) return;
    const frame = requestAnimationFrame(() => {
      intakePromptOpened.current = true;
      openAssistant(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [intakePrompt, openAssistant]);
  const closeAssistant = useCallback(() => {
    setSidebarOpen(false);
    setMobileView("canvas");
    requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLElement>("[data-canvas-assistant-entry]") ??
        document.querySelector<HTMLElement>("[data-canvas-assistant-toggle]");
      trigger?.focus({ preventScroll: true });
    });
  }, [setSidebarOpen, setMobileView]);
  const toggleAssistant = useCallback(() => {
    if (sidebarOpen) closeAssistant();
    else openAssistant(true);
  }, [sidebarOpen, closeAssistant, openAssistant]);
  const prepareAssistantFeedback = useCallback(async (request: {
    assetId: string;
    title: string;
    revision: number;
    prompt: string;
    commentIds: readonly string[];
  }) => {
    const source = graphRef.current?.nodes.find(
      node => node.type === "candidate" && node.payload.assetId === request.assetId,
    );
    const count = request.commentIds.length;
    setAssistantDraftRequest({
      nonce: ++assistantDraftSequence.current,
      prompt: request.prompt,
      ...(source ? { nodeIds: [source.id] } : {}),
      notice: source
        ? `已带入「${request.title}」和 ${count} 条已保存意见（图片意见 r${request.revision}）。发送前可继续编辑。`
        : `已带入 ${count} 条已保存意见（图片意见 r${request.revision}）。图片来源暂未定位，请发送前核对。`,
      onConsumed: () => setAssistantDraftRequest(null),
    });
    openAssistant(true);
  }, [openAssistant]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canvasInitAttempt, setCanvasInitAttempt] = useState(0);
  const initFlight = useRef<Promise<CanvasDocumentView> | null>(null);
  const initialDocument = useRef<CanvasDocumentView | null>(null);
  const loadEditorDocument = useCallback(() => {
    // Consume the session's initialized snapshot once. A retry or a later
    // editor mount reads the current revision and permissions from the API.
    const snapshot = initialDocument.current;
    initialDocument.current = null;
    return snapshot ? Promise.resolve(snapshot) : fetchCanvas(projectId);
  }, [projectId]);
  const [canvasInitResult, setCanvasInitResult] = useState<{ projectId: string; attempt: number; error: string | null } | null>(null);
  const canvasInitializing = canvasInitResult?.projectId !== projectId || canvasInitResult.attempt !== canvasInitAttempt;
  const canvasInitError = canvasInitializing ? null : canvasInitResult.error;
  useEffect(() => {
    let active = true;
    const request = initFlight.current ??= initializeCanvas(projectId);
    void request
      .then((document) => {
        if (!active) return;
        initialDocument.current = document;
        setInitialCanEdit(document.canEdit);
        setCanvasInitResult({ projectId, attempt: canvasInitAttempt, error: null });
      })
      .catch((cause: unknown) => { if (active) setCanvasInitResult({ projectId, attempt: canvasInitAttempt, error: cause instanceof Error ? cause.message : "白板初始化失败，原数据保持不变" }); })
      .finally(() => { if (initFlight.current === request) initFlight.current = null; });
    return () => { active = false; };
  }, [projectId, canvasInitAttempt]);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportFlight = useRef<AbortController | null>(null);
  useEffect(() => () => { exportFlight.current?.abort(); }, [projectId]);
  const [canvasPanelOpen, setCanvasPanelOpen] = useState(false);
  const [objectHistoryOpen, setObjectHistoryOpen] = useState(false);
  const [generatedFilesOpen, setGeneratedFilesOpen] = useState(false);
  const generatedFileLocations = useValue("generated-file-placements", () =>
    generatedFilesOpen && sourceEditor && graph ? visibleGeneratedFilePlacements(sourceEditor, graph) : null,
  [generatedFilesOpen, sourceEditor, graph]);
  useEffect(() => {
    if (!menuTab) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-workflow-add-menu] > button")?.focus());
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest("[data-workflow-add-menu], [data-canvas-menu-trigger]")) setMenuTab(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuTab(null);
        if (trigger?.isConnected) trigger.focus();
        else editorRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [menuTab]);
  useEffect(() => {
    const update = () => {
      document.documentElement.dataset.pageHidden = String(document.hidden);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      delete document.documentElement.dataset.pageHidden;
    };
  }, []);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const discardReply = useRef<((accepted: boolean) => void) | null>(null);
  const beforeLeave = useCallback(async () => {
    await canvasHandle.current?.flushLayout();
    if (!draftStore.hasDirty()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      discardReply.current = (accepted) => {
        if (accepted) {
          draftStore.clear();
          setDetailSessions([]);
          setDetailOpen(false);
          resolve();
        } else reject(new Error("保留未保存的参数"));
      };
      setDiscardAction(() => () => undefined);
    });
  }, [draftStore]);
  const cancelDiscard = () => {
    discardReply.current?.(false);
    discardReply.current = null;
    setDiscardAction(null);
    setDetailOpen(Boolean(inspectedId));
    setMobileView("canvas");
    setSelectedId(inspectedId);
  };
  const hasUnsavedChanges = useCallback(() => draftStore.hasDirty() || Boolean(canvasHandle.current?.hasUnsaved()), [draftStore]);
  useCanvasNavigationGuard(beforeLeave, hasUnsavedChanges);
  const restoreDetailsFocus = useCallback(() => {
    const active = document.activeElement;
    if (document.hidden || active instanceof HTMLElement && active !== document.body && !active.closest('[aria-label="节点详情工作区"]')) return;
    const target = Array.from(
      document.querySelectorAll<HTMLElement>("[data-node-id]"),
    ).find(
      (element) =>
        element.dataset.nodeId === inspectedId &&
        element.getAttribute("role") === "group",
    );
    const focus = (detailReturnFocusSelector.current ? document.querySelector<HTMLElement>(detailReturnFocusSelector.current) : null) ?? target ?? detailReturnFocus.current;
    if (focus?.isConnected && focus.checkVisibility())
      focus.focus({ preventScroll: true });
  }, [inspectedId]);
  const closeDetails = useCallback(() => setDetailOpen(false), []);
  const openDetails = useCallback(
    (id: string) => {
      const target = graphRef.current?.nodes.find((node) => node.id === id);
      if (!target || target.status === "proposed") return;
      const element = Array.from(
        document.querySelectorAll<HTMLElement>("[data-node-id]"),
      ).find(
        (item) =>
          item.dataset.nodeId === id && item.getAttribute("role") === "group",
      );
      const trigger =
        element ??
        (document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
      detailReturnFocus.current = trigger;
      detailReturnFocusSelector.current = null;
      const bounds = element?.getBoundingClientRect();
      const keyboard =
        document.activeElement?.matches(":focus-visible") ?? false;
      setDetailOrigin(
        bounds
          ? {
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
              keyboard,
            }
          : null,
      );
      setDetailSessions((sessions) =>
        sessions.includes(id) ? sessions : [...sessions, id],
      );
      setSelectedId(id);
      setInspectedId(id);
      setDetailOpen(true);
      setMobileView("canvas");
    },
    [setMobileView],
  );
  useEffect(() => {
    const ids = new Set(graph?.nodes.map((node) => node.id));
    for (const id of detailSessions)
      if (!ids.has(id)) {
        draftStore.removeOwner(id);
      }
  }, [draftStore, graph, detailSessions, inspectedId]);
  const setWorkspaceAssetId = (assetId: string) => {
    const node = graphRef.current?.nodes.find(
      (item) => item.payload.assetId === assetId,
    );
    if (node) openDetails(node.id);
  };
  const pendingCreates = useRef(new Map<string, string>());
  const mutationQueue = useRef<Promise<unknown>>(Promise.resolve());
  const ensureConversation = async (): Promise<string> => {
    if (activeConversationId) return activeConversationId;
    if (!executionConversation.current)
      executionConversation.current = createAgentConversation(projectId)
        .then((created) => {
          setActiveConversationId(created.id);
          window.dispatchEvent(
            new CustomEvent("fashion-workflow:conversation", {
              detail: { id: created.id },
            }),
          );
          return created.id;
        })
        .finally(() => {
          executionConversation.current = null;
        });
    return executionConversation.current;
  };

  const commitGraph = useCallback((next: WorkflowGraph) => {
    const previous = graphRef.current;
    if (
      previous &&
      (next.revision < previous.revision ||
        (next.revision === previous.revision &&
          next.layoutRevision < previous.layoutRevision))
    )
      return;
    if (previous && next.layoutRevision < previous.layoutRevision) {
      const priorPositions = new Map(
        previous.nodes.map((node) => [node.id, { x: node.x, y: node.y }]),
      );
      next = {
        ...next,
        layoutRevision: previous.layoutRevision,
        nodes: next.nodes.map((node) => ({
          ...node,
          ...(priorPositions.get(node.id) ?? {}),
        })),
      };
    }
    if (previous) {
      const known = new Set(previous.nodes.map((node) => node.id));
      for (const node of next.nodes) {
        if (node.type === "fabric" && !known.has(node.id))
          markMotion(`node:${node.id}`, "material");
        const prior = previous.nodes.find((item) => item.id === node.id);
        if (
          node.kind === "tool" &&
          ["queued", "pending", "running", "processing"].includes(
            node.status,
          ) &&
          prior &&
          !["queued", "pending", "running", "processing"].includes(prior.status)
        ) {
          markMotion(
            `node:${node.id}`,
            "needle",
            `node:${node.id}:${next.revision}`,
          );
        }
      }
    }
    graphRef.current = next;
    setGraph(next);
  }, []);
  useEffect(() => {
    const requests = imageOpenRequests.current;
    return () => requests.clear();
  }, [projectId]);
  const openPlacedNode = (nodeId: string, imagePlacement?: TLShapeId) => {
    const node = graphRef.current?.nodes.find(item => item.id === nodeId);
    if (!node || node.status === "proposed") return;
    const fileId = node.payload.fileAssetId;
    if (!imagePlacement || node.type !== "reference_image" ||
      typeof node.payload.assetId === "string" && node.payload.assetId ||
      typeof fileId !== "string") {
      openDetails(nodeId);
      return;
    }
    const requests = imageOpenRequests.current;
    if (requests.has(imagePlacement)) return;
    const request = Symbol();
    requests.set(imagePlacement, request);
    void prepareCanvasImageAsset(projectId, node, imagePlacement).then(result => {
      if (requests.get(imagePlacement) !== request) return;
      if (result.graph) commitGraph(result.graph);
      const current = editorRef.current?.getOnlySelectedShape();
      if (current?.id === imagePlacement && current.type === "fashion-image" && current.props.fileId === fileId) {
        openDetails(result.nodeId);
      }
    }).catch((cause: unknown) => {
      if (requests.get(imagePlacement) === request) {
        setError(cause instanceof Error ? cause.message : "图片未能打开，请重试");
      }
    }).finally(() => {
      if (requests.get(imagePlacement) === request) requests.delete(imagePlacement);
    });
  };

  const graphFlight = useRef<{
    projectId: string;
    promise: Promise<WorkflowGraph>;
    signal: AbortSignal | null;
  } | null>(null);
  const loadGraph = useCallback(
    (signal?: AbortSignal) => {
      if (
        graphFlight.current?.projectId === projectId &&
        !graphFlight.current.signal?.aborted
      )
        return graphFlight.current.promise;
      const promise = fetchWorkflow(projectId, signal).finally(() => {
        if (graphFlight.current?.promise === promise)
          graphFlight.current = null;
      });
      graphFlight.current = { projectId, promise, signal: signal ?? null };
      return promise;
    },
    [projectId],
  );
  const reload = useCallback(async () => {
    const next = await loadGraph();
    commitGraph(next);
    return next;
  }, [commitGraph, loadGraph]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void Promise.all([
      loadGraph(controller.signal),
      fetchProject(projectId, controller.signal),
    ]).then(
      ([next, project]) => {
        if (!active) return;
        commitGraph(next);
        setProjectName(project.name);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "工作流加载失败");
        setLoading(false);
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [commitGraph, projectId, loadGraph]);

  const sync = useSerialPolling(
    projectId,
    Boolean(
      graph?.nodes.some(
        (node) =>
          node.status === "running" ||
          node.status === "pending",
      ),
    ),
    3000,
    async (signal) => {
      const next = await loadGraph(signal);
      signal.throwIfAborted();
      commitGraph(next);
    },
  );

  useEffect(() => {
    const refresh = () => {
      void reload().catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "工作流刷新失败"),
      );
    };
    window.addEventListener("fashion-workflow:refresh", refresh);
    return () =>
      window.removeEventListener("fashion-workflow:refresh", refresh);
  }, [reload]);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const queued = mutationQueue.current.catch(() => undefined).then(task);
    mutationQueue.current = queued.catch(() => undefined);
    return queued;
  }, []);

  const mutationPackets = useRef(
    new Map<string, string>(),
  );
  const mutate = useCallback(
    (operations: readonly WorkflowOperation[]) =>
      enqueue(async () => {
        const current = graphRef.current;
        if (!current) throw new Error("工作流仍在加载");
        const key = JSON.stringify(operations);
        const mutationId = mutationPackets.current.get(key) ?? crypto.randomUUID();
        mutationPackets.current.set(key, mutationId);
        try {
          let next = current;
          for (const operation of operations) {
            if (operation.type === "remove_node") { canvasHandle.current?.removePlacement(operation.nodeId); continue; }
            const commandId = operations.length === 1 ? mutationId : crypto.randomUUID();
            if (operation.type === "update_node") {
              const node = next.nodes.find((item) => item.id === operation.nodeId);
              if (!node) throw new Error("素材已不存在");
              next = (await runCanvasCommand(projectId, node.kind === "tool" ? { type: "configure_tool", mutationId: commandId, nodeId: node.id, parameters: (operation.payload?.params ?? node.payload.params ?? {}) as Record<string, unknown> }
                : { type: "update_material", mutationId: commandId, nodeId: node.id, ...(operation.title ? { title: operation.title } : {}), payload: { ...node.payload, ...operation.payload } })).graph;
            } else if (operation.type === "link_collection") next = (await runCanvasCommand(projectId, { ...operation, mutationId: commandId })).graph;
            else if (operation.type === "add_node" && operation.node.kind === "asset") next = (await runCanvasCommand(projectId, { type: "create_material", mutationId: commandId, materialType: canvasMaterialTypeSchema.parse(operation.node.type), title: operation.node.title, payload: { ...operation.node.payload } })).graph;
            else throw new Error("请通过素材或图片工具完成此操作");
          }
          commitGraph(next);
          mutationPackets.current.delete(key);
          setNotice("设计路径已保存");
          setError(null);
          return next;
        } catch (cause) {
          if (cause instanceof WorkflowApiError && cause.status === 409) {
            mutationPackets.current.delete(key);
            await reload();
          }
          throw cause;
        }
      }),
    [commitGraph, enqueue, projectId, reload],
  );

  const selected = graph?.nodes.find((node) => node.id === selectedId) ?? null;
  const inspected =
    graph?.nodes.find((node) => node.id === inspectedId) ?? null;
  const focusedEditor = sketchOpen || detailOpen && inspected?.type === "candidate";
  useWorkspaceFocusMode(Boolean(focusedEditor));

  const addMaterial = useCallback(
    async (
      type: WorkflowAssetType,
      title: string,
      payload: Readonly<Record<string, unknown>>,
      point?: { x: number; y: number },
    ) => {
      const current = graphRef.current;
      if (!current) throw new Error("工作流尚未加载完成，请稍后再试");
      const selectedNode = current.nodes.find((node) => node.id === selectedId);
      const viewport = editorRef.current?.getViewportPageBounds();
      const x = point
        ? point.x
        : selectedNode
          ? selectedNode.x + nodeSize(selectedNode).w + 130
          : (viewport?.center.x ?? 320) - 130;
      const y = point
        ? point.y
        : selectedNode
          ? selectedNode.y + (selectedNode.kind === "asset" ? 240 : 0)
          : (viewport?.center.y ?? 240) - 105;
      const createKey = JSON.stringify({ type, payload, title });
      const mutationId = pendingCreates.current.get(createKey) ?? crypto.randomUUID();
      pendingCreates.current.set(createKey, mutationId);
      setBusy(true);
      try {
        const response = await runCanvasCommand(projectId, {
          type: "create_material",
          mutationId,
          materialType: canvasMaterialTypeSchema.parse(type),
          title,
          payload: { ...payload },
          position: { x, y },
        });
        commitGraph(response.graph);
        pendingCreates.current.delete(createKey);
        setSelectedId(response.nodeId);
        setMenuTab(null);
        setDraftType(null);
        requestAnimationFrame(() => {
          canvasHandle.current?.locate(response.nodeId);
          editorRef.current?.zoomToSelection(motionOptions());
        });
        return response.nodeId;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "节点添加失败");
        throw cause;
      } finally {
        setBusy(false);
      }
    },
    [commitGraph, projectId, selectedId],
  );

  const handleAssetOption = (type: WorkflowAssetType, returnFocusSelector = "[data-material-trigger]") => {
    if (sourceReadOnly) return;
    if (type === "sketch") {
      setSketchOpen(true);
      setMenuTab(null);
      return;
    }
    if (type === "reference_image") {
      setDraftType(type);
      window.dispatchEvent(new Event("fashion:upload-images"));
      return;
    }
    if (type === "fabric") {
      setFabricLibraryTrigger(returnFocusSelector);
      setMenuTab(null);
      return;
    }
    setDraftType(type);
    setMenuTab(null);
  };

  const exportCanvas = async (shapeIds: TLShapeId[]) => {
    if (exportFlight.current) return;
    const editor = editorRef.current;
    if (!editor) return;
    setExportOpen(false);
    if (shapeIds.length === 0) {
      setError("当前没有可导出的可见对象");
      return;
    }
    const controller = new AbortController();
    exportFlight.current = controller;
    const signal = privateRequestSignal(controller.signal);
    setExporting(true);
    setError(null);
    try {
      const rendered = await renderCanvasExport(editor, shapeIds, {
        background: true,
        format: "png",
        padding: 64,
        pixelRatio: 2,
      }, signal);
      if (signal.aborted || editorRef.current !== editor) return;
      const url = URL.createObjectURL(rendered.blob);
      const link = document.createElement("a");
      link.download = `${projectName || "项目"}-画布.png`;
      link.href = url;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "画布导出失败");
    } finally {
      if (exportFlight.current === controller) {
        exportFlight.current = null;
        setExporting(false);
      }
    }
  };

  const locatedRequest = useRef("");
  useEffect(() => {
    if (!graph || loading || !sourceEditor) return;
    const query = new URLSearchParams(window.location.search);
    const assetId = query.get("assetId");
    const sourceShape = sourceEditor?.getCurrentPageShapes().find(shape => "assetId" in shape.props && shape.props.assetId === assetId);
    if (assetId && !sourceShape) return;
    const id = query.get("nodeId") ?? (typeof sourceShape?.meta.canvasNodeId === "string" ? sourceShape.meta.canvasNodeId : graph.nodes.find(node => node.payload.assetId === assetId)?.id);
    if (id && locatedRequest.current !== id && graph.nodes.some(node => node.id === id)) {
      locatedRequest.current = id;
      canvasHandle.current?.locate(id);
      openDetails(id);
    }
  }, [graph, loading, openDetails, sourceEditor]);

  if (loading) return <BoardSkeleton />;
  if (!graph)
    return (
      <PageStatus
        title="设计工作流暂时无法打开"
        description={userFacingError(error, "设计画布暂时无法加载，请重试")}
        role="alert"
        returnLink={{ href: "/projects", label: "返回项目库" }}
        action={<button
          onClick={() => {
            setLoading(true);
            void reload().then(
              () => setLoading(false),
              () => setLoading(false),
            );
          }}
          type="button"
        >
          重新加载
        </button>}
      />
    );

  const renderDetails = (sessionNode: WorkflowNode) => (
    <NodeDetails
      embedded
      readOnly={sourceReadOnly || sessionNode.canForkPayload === false && sessionNode.canEditPayload !== true || draftStore.ownerConflict(sessionNode.id)}
      placementOnly
      graph={graph}
      key={sessionNode.id}
      node={sessionNode}
      onDelete={async (nodeId) => {
        await mutate([{ type: "remove_node", nodeId }]);
        setSelectedId(null);
      }}
      path={lineageOf(graph, sessionNode.id)}
      projectId={projectId}
      onEnsureConversation={ensureConversation}
      onGraphChange={commitGraph}
      onSavePayload={async (nodeId, payload) => {
        await mutate([{ type: "update_node", nodeId, payload }]);
      }}
      setError={setError}
    />
  );

  return (
    <>
      <main
        className={styles.shell}
        data-guide-page="workspace"
        data-guide-ready="true"
        onPointerDownCapture={event => { assistantPointer.current = event.pointerType; }}
        onKeyDownCapture={(event) => {
          assistantPointer.current = "keyboard";
          if (runwayPick && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finishRunwayPick(false);
            return;
          }
          if (
            event.key === "Tab" &&
            !(
              event.target instanceof Element &&
              event.target.closest("dialog[open]")
            )
          )
            event.stopPropagation();
        }}
      >
        <WorkspaceSplit
          className={styles.workspace}
          docked={layoutMode === "docked"}
          open={sidebarOpen}
          onOpenChange={setSidebarOpen}
          manageOpenPreference={false}
          focusInputOnOpen={assistantFocusInput}
          projectId={projectId}
          assistantWindow={{ mode: layoutMode === "mobile" ? "mobile" : layoutMode === "docked" ? "docked" : "floating", canDock, onPresentationChange: setPresentation, onClose: closeAssistant, launcher: assistantLauncher }}
          data-mobile-view={mobileView}
          data-sidebar-open={sidebarOpen ? "true" : "false"}
        >
          <section
            aria-label="设计工作流画布"
            aria-hidden={layoutMode === "mobile" && sidebarOpen ? true : undefined}
            className={styles.canvasSection}
            data-runway-picking={runwayPick ? "" : undefined}
            data-canvas-panel-open={canvasPanelOpen ? "true" : "false"}
            inert={layoutMode === "mobile" && sidebarOpen ? true : undefined}
          >
            <div className={styles.canvasChrome} data-canvas-chrome hidden={Boolean(focusedEditor) || layoutMode === "mobile" && sidebarOpen}>
              <CanvasProjectMenu projectId={projectId} projectName={projectName} canEdit={canvasCanEdit} onRename={setProjectName} />
            </div>
            {session ? <CanvasShortcutEntry key={`${session.user.id}:${projectId}`} accountId={session.user.id} projectId={projectId}
              canvasReady={Boolean(sourceEditor) && !canvasInitializing && !canvasInitError} functionsReady={functionsReady} onOpen={openShortcut} /> : null}
            {sync.error ? <div className={styles.canvasSyncNotice} role="status">
              <span>画布同步异常：{sync.error}</span><Button onClick={sync.retry}>重试同步</Button>
            </div> : null}
            {runwayPick ? (
              <section className={styles.runwayPicker} aria-label="服装秀选图" data-runway-picker tabIndex={-1}>
                <div>
                  <strong>选择{RUNWAY_REFERENCE_LABELS[runwayPick.kind]}图片</strong>
                  <span role="status">
                    {runwayPick.kind === "background" && selectedRunwayImages.length > 1
                      ? "一场秀使用一张背景，请只保留一张"
                      : selectedRunwayImages.length
                        ? `已选 ${selectedRunwayImages.length} 张图片`
                        : runwayPick.kind === "background" ? "在画布上选择一张图片" : "在画布上选择图片，按住 Shift 可多选"}
                  </span>
                </div>
                <Button onClick={() => finishRunwayPick(false)}>取消</Button>
                <Button
                  variant="primary"
                  disabled={!selectedRunwayImages.length || (runwayPick.kind === "background" && selectedRunwayImages.length !== 1)}
                  onClick={() => finishRunwayPick(true)}
                >
                  使用所选图片
                </Button>
              </section>
            ) : null}
            {layoutMode === "mobile" && !sidebarOpen && !focusedEditor ? <div className={styles.canvasAssistantEntry}><CanvasAction
              data-canvas-assistant-entry
              data-guide="workspace-assistant"
              data-guide-variant="collapsed"
              label="展开设计助手" icon="comment"
              type="button"
              onClick={event => openAssistant(event.detail === 0 || assistantPointer.current !== "touch")}
            /></div> : null}
            {!focusedEditor && !(layoutMode === "mobile" && sidebarOpen) ? <CanvasSourceRecovery key={projectId} projectId={projectId} graph={graph}
              editor={sourceEditor}
              canPlace={!canvasInitializing && !canvasInitError && !sourceReadOnly}
              onPlaced={async (next, nodeId) => {
                commitGraph(next);
                await canvasHandle.current?.refresh();
                canvasHandle.current?.locate(nodeId);
                openDetails(nodeId);
              }} /> : null}
            <div
              className={styles.canvasBackdrop}
              inert={canvasInitializing || Boolean(canvasInitError) || detailOpen && Boolean(inspected)}
              data-detail-open={detailOpen && Boolean(inspected)}
              data-initializing={canvasInitializing || Boolean(canvasInitError)}
            >
              <div className={styles.canvas}>
                <WorkflowImageInputs
                  projectId={projectId}
                  disabled={sourceReadOnly}
                  editor={() => editorRef.current}
                  onAdd={async (type, title, payload, point) => {
                    await addMaterial(type, title, payload, point);
                  }}
                >
                    {canvasInitializing || canvasInitError ? null : <InfiniteWorkspace
                      key={projectId}
                      projectId={projectId}
                      graph={graph}
                      loadDocument={loadEditorDocument}
                      onEnsureConversation={ensureConversation}
                      mediaActive={!detailOpen && !generatedFilesOpen && !objectHistoryOpen && !collectionId && !helpOpen && !sketchOpen && !menuTab && !projectWorkspace.active && !(layoutMode === "mobile" && canvasPanelOpen)}
                      onEditor={(editor) => { editorRef.current = editor; }}
                      onReady={(handle) => { canvasHandle.current = handle; setSourceEditor(handle?.editor ?? null); }}
                      onGraph={commitGraph}
                      onError={setError}
                      onOpen={runwayPick ? () => {} : openPlacedNode}
                      onAddMaterial={() => setMenuTab("assets")}
                      toolActions={{
                        onFunctionsReady: setFunctionsReady,
                        projectFunctions: canvasProjectFunctions.map(item => ({
                          ...item,
                          disabled: (item.id === "canvas-export" && exporting) || (item.id === "fabrics" && sourceReadOnly),
                        })),
                        onProjectFunction: async (id) => {
                          if (id === "project-fitting-room") {
                            const opened = await router.push(fittingRoomHref(projectId, { fromProjectId: projectId }));
                            if (!opened) throw new Error("画布保存尚未完成，请处理后重试打开试衣间。");
                            return;
                          }
                          if (id === "fabrics") {
                            handleAssetOption("fabric", '[data-guide="workspace-functions"]');
                            return;
                          }
                          const item = canvasProjectFunctions.find(item => item.id === id);
                          if (item?.panel) {
                            const tab = item.panel;
                            setProjectWorkspace(current => ({ active: tab, visited: current.visited.includes(tab) ? current.visited : [...current.visited, tab] }));
                          } else if (id === "project-files") setGeneratedFilesOpen(true);
                          else if (id === "canvas-export" && !exporting) {
                            const editor = editorRef.current;
                            if (editor && visibleCanvasShapes(editor).length) { setError(null); setExportOpen(true); }
                            else setError("当前没有可导出的可见对象");
                          }
                          else if (id === "canvas-help") setHelpOpen(true);
                        },
                        onCanvasPanelOpenChange: setCanvasPanelOpen,
                        onObjectHistoryOpenChange: setObjectHistoryOpen,
                        onOpenAssetHistory: (nodeId, assetId) => {
                          const target = graphRef.current?.nodes.find(node => node.id === nodeId && ["candidate", "reference_image", "sketch"].includes(node.type) && node.payload.assetId === assetId && node.status !== "proposed");
                          if (!target) return false;
                          openDetails(nodeId);
                          setAssetHistoryRequest({ nodeId, assetId, action: "history", nonce: ++assetHistorySequence.current });
                          return true;
                        },
                        onOpenImageTool: (nodeId, assetId, action) => {
                          const target = graphRef.current?.nodes.find(node => node.id === nodeId && ["candidate", "reference_image", "sketch"].includes(node.type) && node.payload.assetId === assetId && node.status !== "proposed");
                          if (!target || sourceReadOnly) return;
                          openDetails(nodeId);
                          detailReturnFocusSelector.current = '[data-guide="workspace-functions"]';
                          setAssetHistoryRequest({ nodeId, assetId, action, nonce: ++assetHistorySequence.current });
                        },
                        assistantOpen: sidebarOpen,
                        ...(layoutMode === "mobile" ? {} : {
                          assistantPanelId: ASSISTANT_PANEL_ID,
                          onToggleAssistant: toggleAssistant,
                          onAssistantLauncher: setAssistantLauncher,
                        }),
                        onStartConversation: openAssistant,
                        toolsOpen: menuTab === "tools",
                        collectionsOpen: Boolean(collectionId) || projectWorkspace.active === "planning",
                        onOpenCollections: () => setProjectWorkspace(current => ({ active: "planning", visited: current.visited.includes("planning") ? current.visited : [...current.visited, "planning"] })),
                        onOpenFabrics: () => handleAssetOption("fabric"),
                        onOpenSketch: () => handleAssetOption("sketch"),
                        onUpload: () => handleAssetOption("reference_image"),
                        onUseTools: () => setMenuTab(current => current === "tools" ? null : "tools"),
                        referencesPreparing,
                        onReference: () => {
                          const canvas = canvasHandle.current;
                          if (!canvas || referenceFlight.current) return;
                          const conversation = referenceConversation.current;
                          const focusInput = assistantPointer.current !== "touch";
                          referenceFlight.current = true;
                          setReferencesPreparing(true);
                          const finish = () => {
                            referenceFlight.current = false;
                            setReferencesPreparing(false);
                          };
                          void canvas.captureReferences().then((selection) => {
                            if (canvasHandle.current !== canvas || referenceConversation.current !== conversation) { finish(); return; }
                            setReferenceRequest({ ...selection, conversationId: conversation, nonce: Date.now(), onConsumed: finish });
                            openAssistant(focusInput);
                          }).catch((cause: unknown) => {
                            finish();
                            if (canvasHandle.current === canvas) setError(cause instanceof Error ? cause.message : "素材尚未准备好，请重试引用。");
                          });
                        },
                      }}
                      onSelection={(nodeIds) => {
                        const creationId = canvasHandle.current?.editor.getOnlySelectedShape()?.meta.canvasCreationId;
                        setFocusedCreationId(typeof creationId === "string" ? creationId : null);
                        setSelectedId(nodeIds[0] ?? null);
                      }}
                    />}
                </WorkflowImageInputs>
              </div>

              {menuTab && !sourceReadOnly ? (
                <div className={styles.canvasAddMenu}>
                    <div className={styles.addPopover} data-workflow-add-menu>
                      <header>
                        <strong>
                          {menuTab === "assets"
                            ? "添加设计素材"
                            : "使用设计工具"}
                        </strong>
                        <button
                          aria-label="关闭菜单"
                          onClick={() => setMenuTab(null)}
                          type="button"
                        >
                          ×
                        </button>
                      </header>
                      {(menuTab === "assets"
                        ? ASSET_OPTIONS
                        : TOOL_OPTIONS
                      ).map((option) => (
                        <button
                          key={option.type}
                          onClick={() => {
                            if (menuTab === "assets")
                              handleAssetOption(
                                option.type as WorkflowAssetType,
                              );
                            else {
                              const tool = getWorkflowToolContract(
                                option.type as WorkflowToolKey,
                              );
                              const instances = canvasHandle.current?.selectionInstances() ?? {};
                              setManualTool({ node: { id: crypto.randomUUID(), kind: "tool", type: option.type as WorkflowToolType, title: option.title, payload: { toolKey: tool.key, toolVersion: tool.version, params: { ...tool.defaults, prompt: "" } }, x: 0, y: 0, status: "ready", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, inputs: Object.keys(instances), instances });
                              setMenuTab(null);
                            }
                          }}
                          type="button"
                        >
                          <strong>{option.title}</strong>
                          <span>{option.hint}</span>
                        </button>
                      ))}
                    </div>
                </div>
              ) : null}
              {error || notice || manualCommand.pending ? (
                <div
                  aria-live="polite"
                  className={`${error ? styles.errorNotice : styles.successNotice} ${styles.canvasNotice} ${styles.workspaceNotice}`}
                  role={error ? "alert" : "status"}
                >
                  {error ? userFacingError(error) : notice ?? "上一次工具操作尚未确认，可继续处理原操作。"}
                  {manualCommand.pending ? <Button disabled={retryingManual} onClick={() => {
                    setRetryingManual(true);
                    void manualCommand.execute().then(result => { commitGraph(result.graph); setManualTool(null); setError(null); setNotice("原操作已恢复"); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "恢复未完成")).finally(() => setRetryingManual(false));
                  }}>{retryingManual ? "正在恢复…" : "重试原工具操作"}</Button> : null}
                  <button
                    aria-label="关闭提示"
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                    }}
                    type="button"
                  >
                    ×
                  </button>
                </div>
              ) : null}
            </div>
            {canvasInitializing || canvasInitError ? <section className={styles.canvasInitialization} role={canvasInitError ? "alert" : "status"}>
              <h2>{canvasInitError ? "暂时无法打开白板" : "正在打开白板"}</h2>
              <p>{canvasInitError ?? "正在恢复素材和上次保存的内容。"}</p>
              {canvasInitError ? (
                <div className={styles.dialogActions}>
                  {layoutMode !== "mobile" ? (
                    <Button
                      data-canvas-assistant-entry
                      aria-controls={ASSISTANT_PANEL_ID}
                      aria-expanded={sidebarOpen}
                      onClick={() => openAssistant(true)}
                    >
                      打开设计助手
                    </Button>
                  ) : null}
                  <Button onClick={() => setCanvasInitAttempt(value => value + 1)}>重试载入白板</Button>
                </div>
              ) : null}
            </section> : null}
            {manualTool ? <WorkflowDetailWorkspace open title={manualTool.node.title} status="ready" origin={null} dirty={false} onClose={() => setManualTool(null)}>
              <ToolSettings key={manualTool.node.id} draftMode readOnly={false} node={manualTool.node} graph={graph} projectId={projectId} referenceNodeIds={manualTool.inputs}
                inputs={manualTool.inputs.length || (manualTool.node.type === "generate_design" ? 1 : 0)}
                onGraphChange={commitGraph} onEnsureConversation={ensureConversation} setError={setError}
                onSavePayload={async (_id, payload) => { setManualTool((current) => current ? { ...current, node: { ...current.node, payload } } : current); }}
                onExecute={async () => {
                  await canvasHandle.current?.flush();
                  const selected = canvasHandle.current?.resolveReferences(manualTool.inputs, manualTool.instances).nodeIds ?? manualTool.inputs;
                  const toolKey = workflowToolKeySchema.parse(manualTool.node.type);
                  const parameters = manualTool.node.payload.params as Record<string, unknown>;
                  const inputs = selected.flatMap((id) => {
                    const node = graphRef.current?.nodes.find((item) => item.id === id && item.kind === "asset");
                    const port = node ? workflowInputPorts(node.type, toolKey)[0] : undefined;
                    return port ? [{ nodeId: id, port }] : [];
                  });
                  const result = await manualCommand.execute({ type: "run_tool", mutationId: manualTool.node.id, toolKey, title: manualTool.node.title, parameters, inputs, conversationId: await ensureConversation() });
                  commitGraph(result.graph); setManualTool(null);
                }} />
            </WorkflowDetailWorkspace> : null}
            <WorkflowDetailWorkspace
              fullScreen={Boolean(inspected && ["candidate", "reference_image", "sketch"].includes(inspected.type) && typeof inspected.payload.assetId === "string" && (inspected.type !== "sketch" || assetHistoryRequest?.nodeId === inspected.id))}
              open={detailOpen && Boolean(inspected)}
              title={inspected ? displayNodeTitle(inspected) : "节点详情"}
              status={inspected?.status ?? "ready"}
              origin={detailOrigin}
              dirty={Boolean(inspectedId && draftStore.ownerDirty(inspectedId))}
              onClose={closeDetails}
              onAfterClose={restoreDetailsFocus}
            >
              {detailSessions.map((id) => {
                const sessionNode = graph.nodes.find((node) => node.id === id);
                if (!sessionNode) return null;
                const baseline = detailBaseline(sessionNode);
                const dirty = draftStore.ownerDirty(id);
                const conflict = draftStore.ownerConflict(id);
                const editable = !sourceReadOnly && (
                  sessionNode.canEditPayload === true ||
                  sessionNode.canForkPayload !== false);
                const editSketch = sessionNode.type === "sketch" && (editable || dirty) && assetHistoryRequest?.nodeId !== id;
                const imageAssetId = !editSketch && isWorkflowImageAsset(sessionNode)
                  ? sessionNode.payload.assetId
                  : null;
                const discard = async () => {
                  await discardWorkspaceDrafts(key => {
                    const [accountId, draftProjectId, , objectKey] = JSON.parse(key) as string[];
                    if (accountId !== session?.user.id || draftProjectId !== projectId || !objectKey) return false;
                    if (objectKey.endsWith(`:${id}`)) return true;
                    return isWorkflowImageAsset(sessionNode)
                      && (objectKey.startsWith("image:") || objectKey.startsWith("image-"))
                      && objectKey.endsWith(`:${sessionNode.payload.assetId}`);
                  });
                  draftStore.removeOwner(id);
                  setDetailEpochs((epochs) => ({
                    ...epochs,
                    [id]: (epochs[id] ?? 0) + 1,
                  }));
                };
                // Image tools save new versions; payload flags protect the original history.
                const imageEditable = !sourceReadOnly && sessionNode.status !== "proposed";
                const closeSession = () => {
                  if (inspectedRef.current === id) closeDetails();
                };
                return (
                  <div
                    key={id}
                    hidden={id !== inspectedId}
                    className={detailStyles.session}
                  >
                    {dirty && !imageAssetId ? (
                      <div className={detailStyles.draftWarning}>
                        {conflict
                          ? "节点内容或权限已更新，草稿仍保留。请载入最新内容后重新编辑。"
                          : "修改已暂存于本次工作区，尚未保存。"}
                        <button
                          type="button"
                          disabled={draftStore.ownerLocked(id)}
                          onClick={discard}
                        >
                          {conflict ? "载入最新内容并放弃草稿" : "放弃修改"}
                        </button>
                      </div>
                    ) : null}
                    <WorkspaceDraftProvider
                      store={draftStore}
                      owner={id}
                      baseline={baseline}
                      key={`${id}:${detailEpochs[id] ?? 0}:${draftStore.ownerEpoch(id)}`}
                    >
                      <fieldset
                        className={detailStyles.editorFieldset}
                        disabled={conflict && sessionNode.type !== "candidate"}
                      >
                        {sessionNode.type === "swatch" &&
                        (editable || dirty) ? (
                          <WorkflowMaterialEntry
                            embedded
                            type="swatch"
                            initialTitle={sessionNode.title}
                            initialPayload={sessionNode.payload}
                            busy={busy}
                            onClose={closeSession}
                            onAdd={async (title, payload) => {
                              if (sessionNode.canEditPayload === true)
                                await mutate([
                                  {
                                    type: "update_node",
                                    nodeId: id,
                                    title,
                                    payload: {
                                      ...sessionNode.payload,
                                      ...payload,
                                    },
                                  },
                                ]);
                              else
                                await addMaterial("swatch", title, {
                                  ...payload,
                                  sourceNodeId: id,
                                });
                            }}
                          />
                        ) : editSketch ? (
                          <WorkflowSketchEditor
                            embedded
                            ignoreStoredDraft={(detailEpochs[id] ?? 0) > 0}
                            node={sessionNode}
                            open
                            projectId={projectId}
                            onClose={closeSession}
                            onCreated={async ({ title, ...asset }) => {
                              if (sessionNode.canEditPayload === true)
                                await mutate([
                                  {
                                    type: "update_node",
                                    nodeId: id,
                                    title,
                                    payload: {
                                      ...sessionNode.payload,
                                      ...asset,
                                    },
                                  },
                                ]);
                              else
                                await addMaterial("sketch", title, {
                                  ...asset,
                                  sourceNodeId: id,
                                  source: "designer_sketch",
                                });
                            }}
                          />
                        ) : imageAssetId ? (
                          <>
                            <BoardProjectContext.Provider value={projectId}>
                              <WorkflowAssetWorkspace
                                embedded
                                assetId={imageAssetId}
                                entryRequest={assetHistoryRequest?.nodeId === id && assetHistoryRequest.assetId === imageAssetId ? assetHistoryRequest : undefined}
                                active={detailOpen && inspectedId === id}
                                canEdit={!conflict && imageEditable}
                                draftAction={dirty ? {
                                  label: conflict ? "载入最新内容并放弃草稿" : "放弃修改",
                                  disabled: draftStore.ownerLocked(id),
                                  discard,
                                } : undefined}
                                open
                                projectId={projectId}
                                tasks={graph.nodes.filter(
                                  (node) =>
                                    node.kind === "tool" &&
                                    graph.edges.some(
                                      (edge) =>
                                        edge.sourceNodeId === sessionNode.id &&
                                        edge.targetNodeId === node.id &&
                                        edge.targetPort === "source",
                                    ),
                                )}
                                candidates={graph.nodes.filter(isWorkflowImageAsset)}
                                onSelectAsset={setWorkspaceAssetId}
                                onRestoredAsset={({ graph: restoredGraph, assetId }) => {
                                  commitGraph(restoredGraph);
                                  setWorkspaceAssetId(assetId);
                                }}
                                onClose={closeSession}
                                onEnsureConversation={ensureConversation}
                                onPrepareAssistantFeedback={prepareAssistantFeedback}
                                onGraphRefresh={commitGraph}
                              />
                            </BoardProjectContext.Provider>
                          </>
                        ) : renderDetails(sessionNode)}
                        {(sessionNode.type === "sketch" ||
                          sessionNode.type === "swatch") &&
                        (editable || dirty) ? (
                          <details className={detailStyles.metadata}>
                            <summary>素材详情</summary>
                            {renderDetails(sessionNode)}
                          </details>
                        ) : null}
                      </fieldset>
                    </WorkspaceDraftProvider>
                  </div>
                );
              })}
            </WorkflowDetailWorkspace>
          </section>

          <aside
            id={ASSISTANT_PANEL_ID}
            aria-label="设计助手"
            className={`${styles.sidebar} ${controls.controlSurface}`}
            hidden={!sidebarOpen}
          >
            <div className={styles.assistantMount}>
              <WorkflowAssistantPanel
                canManageAssistant={canvasCanEdit}
                onVisitReference={(nodeId, instances) => {
                  const handle = canvasHandle.current;
                  if (!handle) return false;
                  if (layoutMode !== "mobile") return handle.visitReference(nodeId, instances);
                  if (!handle.editor.getCurrentPageShapes().some(shape => shape.meta.canvasNodeId === nodeId && !handle.editor.isShapeHidden(shape))) return false;
                  setMobileView("canvas"); setSidebarOpen(false);
                  requestAnimationFrame(() => handle.visitReference(nodeId, instances, () => { setSidebarOpen(true); setMobileView("assistant"); }));
                  return true;
                }}
                focusedCreationId={focusedCreationId}
                graph={graph}
                starterPrompt={starterPrompt}
                assistantDraftRequest={assistantDraftRequest}
                onOpenGeneratedFiles={() => setGeneratedFilesOpen(true)}
                canUploadReferences={!sourceReadOnly}
                referencePlacement={{
                  canPlace: !sourceReadOnly,
                  isPlaced: nodeId => Boolean(sourceEditor?.getCurrentPageShapes().some(shape => shape.meta.canvasNodeId === nodeId)),
                  prepare: async signal => {
                    const handle = canvasHandle.current;
                    if (!handle || handle.editor.getIsReadonly()) throw new Error("当前白板不可编辑，请核对权限后继续。");
                    await handle.flushLayout(); signal.throwIfAborted();
                    if (canvasHandle.current !== handle) throw new Error("工作区已切换，请回到原项目继续。");
                    const center = handle.editor.getViewportPageBounds().center;
                    const boxes = handle.editor.getCurrentPageShapes().map(shape => handle.editor.getShapePageBounds(shape)).filter(Boolean);
                    for (let slot = 0; slot < 200; slot++) {
                      const point = { x: center.x - 160 + slot % 4 * 360, y: center.y - 190 + Math.floor(slot / 4) * 420 };
                      if (!boxes.some(box => box && point.x < box.maxX + 20 && point.x + 320 > box.minX - 20 && point.y < box.maxY + 20 && point.y + 380 > box.minY - 20)) return point;
                    }
                    return { x: center.x + 1480, y: center.y };
                  },
                  apply: async (result, signal) => {
                    signal.throwIfAborted();
                    const handle = canvasHandle.current;
                    if (!handle || result.canvas.projectId !== projectId || handle.editor.getIsReadonly()) throw new Error("白板已切换或不可编辑，请回到原项目确认放置。");
                    commitGraph(result.graph); handle.applyResult(result.canvas, result.graph);
                    await handle.flushLayout(); signal.throwIfAborted();
                  },
                  locate: nodeId => {
                    setMobileView("canvas");
                    if (layoutMode === "mobile" || layoutMode === "overlay") setSidebarOpen(false);
                    canvasHandle.current?.locate(nodeId);
                  },
                }}
                onPrepareImageImport={async signal => {
                  signal.throwIfAborted();
                  const handle = canvasHandle.current;
                  if (!handle || handle.editor.getIsReadonly()) throw new Error("白板暂时不可编辑，请核对权限后继续。");
                  await handle.flushLayout(); signal.throwIfAborted();
                  if (canvasHandle.current !== handle) throw new Error("工作区已切换，请回到原项目继续。");
                }}
                onImageImported={async (result, signal) => {
                  signal.throwIfAborted();
                  const handle = canvasHandle.current;
                  if (!handle || result.canvas.projectId !== projectId) throw new Error("白板已切换，请回到原项目继续确认。");
                  commitGraph(result.graph);
                  handle.applyResult(result.canvas, result.graph);
                  await handle.flushLayout(); signal.throwIfAborted();
                }}
                referenceRequest={referenceRequest}
                referencesPreparing={referencesPreparing}
                onExecution={() => window.dispatchEvent(new Event("fashion-creations:refresh"))}
                onBeforeSend={async (ids, instances) => {
                  const canvas = canvasHandle.current;
                  if (!canvas) throw new Error("白板尚未载入完成，请稍后发送");
                  const creationContext = await canvas.prepareAssistantContext();
                  await canvas.flush();
                  if (canvasHandle.current !== canvas) throw new Error("工作区已切换，尚未发送给助手。");
                  const observation = canvas.observeAssistantCanvas();
                  return { ...canvas.resolveReferences(ids, instances), ...creationContext, ...(observation ? { canvasObservation: observation } : {}) };
                }}
                onBeforeEnhance={async (ids, instances) => {
                  const canvas = canvasHandle.current;
                  if (!canvas) throw new Error("白板尚未载入完成，请稍后增强。");
                  await canvas.flush();
                  if (canvasHandle.current !== canvas) throw new Error("工作区已切换，原文已保留。");
                  return canvas.resolveReferences(ids, instances);
                }}
                onExecuteCanvasAction={async envelope => {
                  const canvas = canvasHandle.current;
                  if (!canvas) throw new Error("请返回当前项目画布后继续操作。");
                  if (envelope.action.type === "open_panel" && layoutMode === "mobile") { setMobileView("canvas"); setSidebarOpen(false); }
                  return canvas.executeAssistantCanvasAction(envelope);
                }}
                focusRequest={assistantFocusRequest}
                onOpenResult={(nodeId) => {
                  const node = graphRef.current?.nodes.find(
                    (item) => item.id === nodeId,
                  );
                  if (typeof node?.payload.assetId === "string")
                    setWorkspaceAssetId(node.payload.assetId);
                  else openDetails(nodeId);
                }}
                onConversationChange={changeAssistantConversation}
                onAddMaterial={() => {
                  if (sourceReadOnly) return;
                  setMobileView("canvas");
                  if (layoutMode === "mobile" || layoutMode === "overlay") setSidebarOpen(false);
                  setMenuTab("assets");
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLElement>(
                        "[data-workflow-add-menu] > button",
                      )
                      ?.focus(),
                  );
                }}
                onGraphChange={commitGraph}
                onNotice={setNotice}
                onError={setError}
                projectId={projectId}
                selected={selected}
                onLocate={(nodeId) => {
                  if (layoutMode === "mobile" || layoutMode === "overlay") { setMobileView("canvas"); setSidebarOpen(false); }
                  canvasHandle.current?.locate(nodeId);
                }}
              />
            </div>
          </aside>
        </WorkspaceSplit>

          <Dialog open={Boolean(discardAction)} label="保留未保存的参数" onClose={cancelDiscard}>
            <div className={styles.entryDialog}>
              <h2>参数尚未保存</h2>
              <p>继续会放弃当前节点的修改。也可以返回，先保存参数。</p>
              <div className={styles.dialogActions}>
                <Button onClick={cancelDiscard}>返回编辑</Button>
                <Button
                  variant="danger"
                  onClick={async () => {
                    await discardWorkspaceDrafts(key => !(JSON.parse(key) as string[])[3]?.startsWith("assistant:"));
                    discardReply.current?.(true);
                    discardReply.current = null;
                    discardAction?.();
                    setDiscardAction(null);
                  }}
                >
                  放弃修改并继续
                </Button>
              </div>
            </div>
          </Dialog>
        {draftType &&
        draftType !== "reference_image" &&
        draftType !== "sketch" ? (
          <WorkflowMaterialEntry
            key={draftType}
            type={draftType}
            initialTitle={
              ASSET_OPTIONS.find((item) => item.type === draftType)?.title ??
              "参考素材"
            }
            busy={busy}
            onClose={() => setDraftType(null)}
            onAdd={async (title, payload) => {
              await addMaterial(draftType, title, payload);
            }}
          />
        ) : null}
        {fabricLibraryTrigger ? (
          <WorkflowFabricDialog
            returnFocusSelector={fabricLibraryTrigger}
            onClose={() => setFabricLibraryTrigger(null)}
            onOpenLibrary={async () => {
              const params = new URLSearchParams({ from: "board", boardId: projectId });
              const opened = await router.push(`/fabrics?${params}`);
              if (!opened) throw new Error("画布保存尚未完成，请处理后重试打开面料库。");
            }}
            onAdd={async (item) => {
              await addMaterial("fabric", item.label.slice(0, 200), {
                fabricId: item.id,
                imageUrl: item.imageUrl,
                text: "",
                ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
              });
              setFabricLibraryTrigger(null);
            }}
          />
        ) : null}
        {exportOpen && sourceEditor ? <CanvasExportDialog editor={sourceEditor} onClose={() => setExportOpen(false)} onExport={ids => void exportCanvas(ids)} /> : null}
          <Dialog open={helpOpen} label="工作室使用帮助" onClose={() => setHelpOpen(false)}
            returnFocusSelector='[data-guide="workspace-functions"]' className={`${panelStyles.picker} ${panelStyles.help}`}>
            <div className={panelStyles.frame}>
              <CanvasPanelHeader title="画布操作说明" closeLabel="关闭画布操作说明" onClose={() => setHelpOpen(false)} />
              <div className={panelStyles.body}>
                <dl className={panelStyles.helpTopics}>
                  <div><dt>引用素材</dt><dd>添加图片、草图或面料后，选中对象并点击「引用到助手」。</dd></div>
                  <div><dt>生成与改图</dt><dd>向助手发送明确的生成或修改要求。双击画布中的图片可打开工具与版本历史。</dd></div>
                  <div><dt>移动与选择</dt><dd>按住空格拖动画布，拖动空白处框选，按住 Shift 加选对象。</dd></div>
                  <div><dt>整理画布</dt><dd>在「画布对象」中定位、锁定或隐藏素材。移除摆放后，原作品仍保存在项目里。</dd></div>
                  <div><dt>查看与导出成果</dt><dd>在「生成文件」中预览和下载项目成果。「导出画布 PNG」可将整张画布、所选对象或一个画框下载到本机。</dd></div>
                </dl>
              </div>
              <footer className={panelStyles.helpActions}>
                <Button onClick={() => { setHelpOpen(false); startGuide(); }}>
                  查看界面指引
                </Button>
              </footer>
            </div>
          </Dialog>
        {sketchOpen ? (
          <WorkflowSketchEditor
            onClose={() => setSketchOpen(false)}
            onCreated={async ({ title, ...asset }) => {
              await addMaterial("sketch", title, { ...asset, source: "designer_sketch" });
            }}
            open
            projectId={projectId}
          />
        ) : null}
        {session && projectWorkspace.visited.length > 0 ? <CanvasProjectWorkspace key={`${session.user.id}:${projectId}`} accountId={session.user.id}
          projectId={projectId} projectName={projectName} activeTab={runwayPick ? null : projectWorkspace.active} visitedTabs={projectWorkspace.visited}
          canEdit={canvasCanEdit}
          runwayEntry={runwayEntry}
          pickRunwayReference={pickRunwayReference}
          consumeRunwayReference={consumeRunwayReference}
          pickingRunwayReference={Boolean(runwayPick)}
          onClose={() => setProjectWorkspace(current => ({ ...current, active: null }))}
        /> : null}
        {generatedFilesOpen ? <GeneratedFilesPanel projectId={projectId} onClose={() => setGeneratedFilesOpen(false)}
          canPlace={!sourceReadOnly}
          isPlaced={fileId => generatedFileLocations?.has(fileId) ?? false}
          onPreparePlacement={async () => {
            const handle = canvasHandle.current;
            if (!handle || handle.editor.getIsReadonly()) throw new Error("当前白板不可编辑，请核对权限后重试。");
            await handle.flushLayout();
            if (canvasHandle.current !== handle) throw new Error("工作区已切换，请返回原项目继续。");
            const center = handle.editor.getViewportPageBounds().center;
            return { x: center.x - 160, y: center.y - 190 };
          }}
          onPlaced={async result => {
            const handle = canvasHandle.current;
            if (!handle || result.canvas.projectId !== projectId) throw new Error("白板已切换，请回到原项目确认放置。");
            commitGraph(result.graph);
            handle.applyResult(result.canvas, result.graph);
            await handle.flushLayout();
            if (result.graph.nodes.some(node => node.id === result.nodeId && node.type === "media")) {
              handle.locate(result.nodeId);
              const shapeIds = handle.editor.getCurrentPageShapes().filter(shape => shape.meta.canvasNodeId === result.nodeId).map(shape => shape.id);
              if (shapeIds.length) handle.editor.bringToFront(shapeIds);
              if (layoutMode === "mobile") {
                const camera = handle.editor.getCamera();
                handle.editor.setCamera({ ...camera, x: camera.x - 40 / camera.z });
              }
              handle.editor.setSelectedShapes([]);
              await handle.flushLayout();
            }
          }}
          onLocate={(fileId, preferredNodeId) => {
            const editor = canvasHandle.current?.editor;
            const currentGraph = graphRef.current;
            if (!editor || !currentGraph) return false;
            const copies = visibleGeneratedFilePlacements(editor, currentGraph).get(fileId);
            if (!copies?.length) return false;
            const preferred = copies.find(shape => shape.meta.canvasNodeId === preferredNodeId);
            return locateCanvasMaterial(editor, preferred ? [preferred] : copies);
          }} /> : null}
        {collectionId ? (
          <BoardProjectContext.Provider value={projectId}>
            <CollectionDrawer
              key={collectionId}
              collectionId={collectionId}
              canEdit={canvasCanEdit}
              onClose={() => setCollectionId(null)}
            />
          </BoardProjectContext.Provider>
        ) : null}
      </main>
    </>
  );
}
