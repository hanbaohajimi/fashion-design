"use client";
import { tldrawAssetUrls } from "../tldraw-assets";
import { CanvasSaveStatus } from "./CanvasSaveStatus";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createTLStore,
  defaultBindingUtils,
  defaultShapeUtils,
  getSnapshot,
  isEqual,
  loadSnapshot,
  toRichText,
  Tldraw,
  useEditor,
  useValue,
  type Editor,
  type TLAnyShapeUtilConstructor,
  type TLShape,
  type TLShapeId,
  type TLStoreSnapshot,
  type TLStateNodeConstructor,
  type TLUiOverrides,
} from "tldraw";
import {
  artworkImageIdentity,
  canvasTextBody,
  readSwatchColors,
  retiredCanvasFrameGroup,
  sanitizeCanvasRecords,
  stripCanvasTransientDrafts,
  type CanvasCommand,
  type CanvasDocumentView,
  type CanvasSave,
} from "@fashion/shared";
import {
  useDraftScope,
  usePersistentDraft,
} from "../../../components/drafts/use-persistent-draft";
import { boardShapeUtils } from "../shapes";
import { MountTool } from "../tools/MountTool";
import { CanvasLicenseRequired } from "../CanvasLicenseRequired";
import { tldrawLicenseKey, tldrawLicenseRequired } from "../canvas-license";
import { computeSwatchHeight, computeSwatchWidth, getSwatchColors, projectSwatchColors } from "../shapes/swatch-colors";
import {
  completeUpload,
  putOriginal,
  signImageUpload,
  waitForThumbnail,
} from "../file-upload-api";
import { CanvasInteractionContext } from "./canvas-interaction-context";
import type { ArtworkRenameOptions, ArtworkRenameTarget } from "./use-artwork-rename";
import {
  CanvasApiError,
  fetchCanvas,
  isRejectedCanvasCommand,
  saveCanvas,
} from "./canvas-api";
import {
  fetchWorkflow,
  type WorkflowGraph,
  type WorkflowNode,
} from "./workflow-api";
import { nodeImageUrl } from "./workflow-graph";
import { artworkDisplayTitle } from "../image-display-title";
import { CanvasTools, type CanvasToolActions } from "./CanvasTools";
import { canvasProjectFunctions } from "./canvas-project-functions";
import { CreationWorkspace, CreationShapeUtil, type CreationWorkspaceHandle } from "./CreationWorkspace";
import type { CanvasUploadReceipt } from "./import-canvas-upload";
import type { AssistantCreationContext } from "./assistant-creation-context";
import { AssistantCanvasExecutor, waitForCanvasPanel } from "./assistant-canvas-executor";
import type { AssistantCanvasEnvelope, AssistantCanvasObservation } from "@fashion/shared";
import type { WorkflowMessageView } from "../agent/agent-api";
import { CREATION_SHAPE_TYPE } from "./CreationShape";
import { MAX_ASSISTANT_REFERENCES, resolveReferenceInstances, type CanvasDraftSelection, type CanvasReferenceSelection, type ReferenceInstances } from "./discussion-references";
import {
  centerCameraForViewport,
  fitCanvasContents,
  placementNodeId,
  readCanvasCamera,
  selectedMaterialShapes,
} from "./canvas-placements";
import { useCanvasCommand } from "./use-canvas-command";
import { canvasShapeVisibility, locateCanvasMaterial, protectHiddenCanvasSelection } from "./canvas-visibility";
import { initialCanvasImageSize } from "./canvas-image-sizing";
import { applyCanvasLayout, canvasLayout, canvasLayoutConflict, captureCanvasBindings } from "./canvas-layout-sync";
import { projectCanvasMedia } from "./canvas-media";
import { CanvasMediaActivity } from "./canvas-media-context";
import styles from "./infinite-workspace.module.css";
import { useReferenceNavigation } from "./use-reference-navigation";
import { useCanvasViewPreference } from "./use-canvas-view-preference";
export { selectedMaterialShapes } from "./canvas-placements";

function readPersonalCamera(key: string, editor: Editor) {
  try {
    return key ? readCanvasCamera(JSON.parse(localStorage.getItem(key) ?? "null"), editor.getViewportScreenBounds()) : null;
  } catch { return null; }
}

type CanvasMaterialResult = Awaited<
  ReturnType<typeof import("./canvas-api").runCanvasCommand>
>;

interface CanvasSaveProblem {
  kind: "retry" | "conflict" | "rejected";
  draftAtRisk: boolean;
}

export interface InfiniteWorkspaceHandle {
  openFunction: (entryId: string, requestId: string) => Promise<void>;
  observeAssistantCanvas: () => AssistantCanvasObservation | undefined;
  executeAssistantCanvasAction: (action: AssistantCanvasEnvelope) => Promise<WorkflowMessageView>;
  prepareAssistantContext: () => Promise<AssistantCreationContext>;
  editor: Editor;
  flush: () => Promise<void>;
  flushLayout: () => Promise<void>;
  prepareToLeave: () => Promise<void>;
  hasUnsaved: () => boolean;
  hasUnprotectedChanges: () => boolean;
  locate: (nodeId: string) => void;
  visitReference: (nodeId: string, instances?: readonly string[], onReturn?: () => void) => boolean;
  removePlacement: (nodeId: string) => void;
  refresh: () => Promise<void>;
  applyResult: (data: CanvasDocumentView, graph: WorkflowGraph) => void;
  resolveReferences: (ids: readonly string[], instances: ReferenceInstances) => CanvasReferenceSelection;
  selectionInstances: () => ReferenceInstances;
}
interface Props {
  projectId: string;
  graph: WorkflowGraph;
  loadDocument: () => Promise<CanvasDocumentView>;
  mediaActive?: boolean;
  onGraph: (graph: WorkflowGraph) => void;
  onEditor: (editor: Editor | null) => void;
  onReady: (handle: InfiniteWorkspaceHandle | null) => void;
  onSelection: (firstNodeId: string | null, selection: CanvasDraftSelection) => void;
  watchAssistantSelection: boolean;
  onOpen: (nodeId: string, imagePlacement?: TLShapeId) => void;
  onArtworkGraphRefresh?: ArtworkRenameOptions["onGraphRefresh"] | undefined;
  toolActions: CanvasToolActions;
  onError: (error: string | null) => void;
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const utils = [
  ...defaultShapeUtils,
  ...boardShapeUtils,
  CreationShapeUtil,
] as TLAnyShapeUtilConstructor[];

// tldraw keeps its shortcuts active even when its UI is hidden.
const canvasUiOverrides: TLUiOverrides = {
  tools(_editor, tools) {
    const available = { ...tools };
    delete available.frame;
    return available;
  },
  actions(editor, actions) {
    const available = { ...actions };
    delete available["frame-selection"];
    delete available["remove-frame"];
    delete available["fit-frame-to-content"];
    const fit = available["zoom-to-fit"];
    if (fit) available["zoom-to-fit"] = { ...fit, onSelect: () => fitCanvasContents(editor) };
    return available;
  },
};

export function InfiniteWorkspace(props: Props) {
  const store = useMemo(
    () =>
      createTLStore({ shapeUtils: utils, bindingUtils: defaultBindingUtils }),
    [],
  );
  const { onOpen, onArtworkGraphRefresh, projectId } = props;
  const artworkTargets = useMemo(() => {
    const targets = new Map<string, ArtworkRenameTarget>();
    for (const image of props.graph.nodes) {
      const identity = artworkImageIdentity(image);
      if (identity) targets.set(image.id, { image, identity });
    }
    return targets;
  }, [props.graph.nodes]);
  const canvasInteraction = useMemo(() => ({
    open: (shapeId: TLShapeId) => {
      const shape = store.get(shapeId);
      const nodeId = shape?.typeName === "shape" ? shape.meta.canvasNodeId : null;
      if (typeof nodeId === "string") onOpen(nodeId);
    },
    artworkRename: onArtworkGraphRefresh ? { projectId, targets: artworkTargets, onGraphRefresh: onArtworkGraphRefresh } : null,
  }), [artworkTargets, onOpen, onArtworkGraphRefresh, projectId, store]);
  if (tldrawLicenseRequired) {
    return <CanvasLicenseRequired compact />;
  }
  return (
    <CanvasInteractionContext.Provider value={canvasInteraction}>
      <div
        className={styles.workspace}
        aria-label="无限白板"
      >
          <CanvasMediaActivity value={props.mediaActive !== false}>
        <Tldraw
          assetUrls={tldrawAssetUrls}
          store={store}
          shapeUtils={[...boardShapeUtils, CreationShapeUtil]}
          tools={[MountTool] as unknown as TLStateNodeConstructor[]}
          overrides={canvasUiOverrides}
          hideUi
          getShapeVisibility={canvasShapeVisibility}
          locale="zh-cn"
          options={{ createTextOnCanvasDoubleClick: false }}
          onMount={(editor) => {
            const tokens = getComputedStyle(editor.getContainer());
            const selected = tokens.getPropertyValue("--color-selection-border").trim() || "#627f97";
            const paper = tokens.getPropertyValue("--color-paper").trim() || "#ffffff";
            const brushFill = tokens.getPropertyValue("--color-selection-brush").trim() || "rgb(98 127 151 / 14%)";
            const theme = editor.getCurrentTheme();
            editor.updateTheme({ ...theme, colors: {
              light: { ...theme.colors.light, selectionStroke: selected, selectionFill: paper, brushStroke: selected, brushFill, snap: selected },
              dark: { ...theme.colors.dark, selectionStroke: selected, selectionFill: paper, brushStroke: selected, brushFill, snap: selected },
            } });
            editor.updateInstanceState({ isReadonly: true });
            // tldraw records selection and group focus as separate undo steps.
            // Keep those page-state updates out of this whiteboard's edit history.
            const { setSelectedShapes, setFocusedGroup } = editor;
            editor.setSelectedShapes = shapes =>
              editor.run(() => { setSelectedShapes.call(editor, shapes); }, { history: "ignore" });
            editor.setFocusedGroup = shape =>
              editor.run(() => { setFocusedGroup.call(editor, shape); }, { history: "ignore" });
            const stopFrameCreation = editor.sideEffects.registerBeforeCreateHandler("shape", (shape) => {
              // Pasting tldraw content can import records from an older editor.
              const group = retiredCanvasFrameGroup(shape);
              return group ? { ...shape, ...group } : shape;
            });
            const keepChildProtection = editor.sideEffects.registerBeforeChangeHandler("shape", (previous, next) => {
              if (previous.parentId === next.parentId) return next;
              const group = editor.getShapeParent(previous);
              if (group?.type !== "group" || typeof group.meta.canvasGroupName !== "string" ||
                  group.parentId !== next.parentId || editor.getSortedChildIdsForParent(group.id).length !== 1) return next;
              // tldraw can automatically dissolve a group with a single child.
              return {
                ...next,
                isLocked: next.isLocked || group.isLocked,
                meta: group.meta.canvasHidden === true ? { ...next.meta, canvasHidden: true } : next.meta,
              };
            });
            return () => {
              stopFrameCreation();
              keepChildProtection();
              editor.setSelectedShapes = setSelectedShapes;
              editor.setFocusedGroup = setFocusedGroup;
            };
          }}
          {...(tldrawLicenseKey ? { licenseKey: tldrawLicenseKey } : {})}
        >
          <WorkspaceDocument {...props} />
        </Tldraw>
        </CanvasMediaActivity>
      </div>
    </CanvasInteractionContext.Provider>
  );
}

function projection(node: WorkflowNode, projectId: string, existing?: TLShape) {
  const media = projectCanvasMedia(node, projectId);
  if (media) return media;
  const payload = node.payload;
  const url = nodeImageUrl(node);
  if (url || ["candidate", "reference_image", "sketch"].includes(node.type)) {
    const size = initialCanvasImageSize(payload);
    return {
      type: "fashion-image" as const,
      props: {
        ...size,
        pixelWidth: size.imageWidth,
        pixelHeight: size.imageHeight,
        imageSource: url,
        role: "reference",
        title: artworkDisplayTitle(node),
        url,
        ...(typeof payload.assetId === "string"
          ? { assetId: payload.assetId }
          : {}),
        ...(typeof payload.fileAssetId === "string"
          ? { fileId: payload.fileAssetId }
          : {}),
      },
    };
  }
  if (node.type === "swatch") {
    const colors = projectSwatchColors(
      readSwatchColors(payload, node.title),
      existing?.type === "fashion-swatch" && existing.meta.canvasNodeId === node.id ? getSwatchColors(existing.props) : [],
    );
    return {
      type: "fashion-swatch" as const,
      props: {
        w: computeSwatchWidth(colors.length),
        h: computeSwatchHeight(colors.length),
        color: colors[0]?.color ?? "#c8ab84",
        label: colors[0]?.label ?? node.title,
        role: "reference",
        colors,
      },
    };
  }
  return {
    type: "fashion-text" as const,
    props: {
      w: 280,
      h: 220,
      title: node.title,
      text: canvasTextBody(payload),
    },
  };
}
function materialContent(
  shape: TLShape,
  editor?: Editor,
): {
  materialType: "reference_text" | "swatch";
  title: string;
  payload: Record<string, unknown>;
} | null {
  if (shape.type === "text" && editor) {
    const text = editor.getShapeUtil(shape).getText(shape) ?? "";
    return {
      materialType: "reference_text",
      title: text.slice(0, 40).trim() || "文字素材",
      payload: { text },
    };
  }
  if (shape.type === "fashion-text")
    return {
      materialType: "reference_text",
      title: shape.props.text.slice(0, 40).trim() || "文字素材",
      payload: { text: shape.props.text },
    };
  if (shape.type === "fashion-swatch")
    return {
      materialType: "swatch",
      title: shape.props.label || "色卡",
      payload: {
        color: shape.props.color,
        colors: (shape.props.colors ?? []).map((color) => ({
          hex: color.color,
          name: color.label,
        })),
      },
    };
  return null;
}
// Position, rotation, parent and scale are presentation, never design input changes.
function strokeContent(shape: TLShape) {
  if (shape.type !== "draw") return null;
  const { segments, color, fill, dash, size, isPen, isClosed } = shape.props;
  return { version: 1, segments, color, fill, dash, size, isPen, isClosed };
}
function commandSignature(
  command: Extract<
    CanvasCommand,
    { type: "create_material" | "update_material" }
  >,
) {
  const payload = command.payload;
  if (payload.canvasStrokeVersion)
    return JSON.stringify(payload.canvasStrokeVersion);
  if (Array.isArray(payload.colors))
    return JSON.stringify({
      materialType: "swatch",
      title: command.title || "色卡",
      payload: { color: payload.color, colors: payload.colors },
    });
  const text = String(payload.text ?? "");
  return JSON.stringify({
    materialType: "reference_text",
    title: text.slice(0, 40).trim() || "文字素材",
    payload: { text },
  });
}
function WorkspaceDocument(props: Props) {
  const editor = useEditor();
  const live = useRef(props);
  useLayoutEffect(() => {
    live.current = props;
  }, [props]);
  const document = useRef<CanvasDocumentView | null>(null);
  const [emptyLayout] = useState(() => editor.store.getStoreSnapshot());
  const cleanLayout = useRef<TLStoreSnapshot | undefined>(undefined);
  const lastProjection = useRef<string | null>(null);
  const creationWorkspace = useRef<CreationWorkspaceHandle>(null);
  const bindings = useRef(new Map<string, string>());
  const pendingLocation = useRef<string | null>(null);
  const materialBaselines = useRef(new Map<string, string>());
  const pendingMaterials = useRef(
    new Map<string, { signature: string; command: CanvasCommand }>(),
  );
  const captureTargets = useRef(new Set<string>());
  const layoutSelections = useRef(new Set<TLShapeId>());
  const queue = useRef(Promise.resolve());
  const savingPacket = useRef<CanvasSave | null>(null);
  const rejectedSave = useRef<CanvasSave | null>(null);
  const sequence = useRef(0);
  const persisted = useRef(0);
  const retainedLayout = useRef<TLStoreSnapshot | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const scope = useDraftScope();
  const cameraKey = scope
    ? `fashion:canvas-view:${scope.accountId}:${props.projectId}`
    : "";
  const materialCommand = useCanvasCommand(
    props.projectId,
    "infinite-canvas-material",
  );
  const materialCommandRef = useRef(materialCommand);
  useLayoutEffect(() => {
    materialCommandRef.current = materialCommand;
  }, [materialCommand]);
  const [saveProblem, setSaveProblem] = useState<CanvasSaveProblem | null>(null);
  const [leaveBlocked, setLeaveBlocked] = useState(false);
  const [recoveringConflict, setRecoveringConflict] = useState(false);
  const [conflictRecoveryFailed, setConflictRecoveryFailed] = useState(false);
  const [draftValue, setDraftValue] = useState<Record<string, unknown>>({});
  const [restoredLayouts, setRestoredLayouts] = useState(0);
  const draftBaseline = useRef("{}");
  const [baseline, setBaseline] = useState(draftBaseline.current);
  const restore = useCallback(
    (snapshot: Record<string, unknown>) => {
      lastProjection.current = null;
      const cleaned = sanitizeCanvasRecords(snapshot, live.current.graph.nodes, document.current?.bindings).snapshot;
      // Recover artwork and its selection without moving a designer who already
      // has a personal view of this page. Legacy drafts can still supply a view.
      const page = editor.getCurrentPageId();
      const camera = readPersonalCamera(cameraKey, editor) && editor.getCamera();
      loadSnapshot(editor.store, cleaned as unknown as TLStoreSnapshot);
      if (camera && page === editor.getCurrentPageId()) editor.setCamera(camera);
      for (const shape of editor.getCurrentPageShapes())
        if (typeof shape.meta.canvasNodeId === "string")
          bindings.current.set(shape.id, shape.meta.canvasNodeId);
      sequence.current++;
      setDraftValue(stripCanvasTransientDrafts(object(getSnapshot(editor.store))));
      setRestoredLayouts(count => count + 1);
    },
    [editor, cameraKey],
  );
  const draft = usePersistentDraft({
    value: draftValue,
    restore,
    baseline,
    objectKey: "infinite-canvas",
    enabled: ready && canEdit,
    reportStorageFailure: false,
  });
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const project = useCallback(
    (data: CanvasDocumentView, graph: WorkflowGraph, load = false, confirmed?: CanvasSave) => {
      const previous = document.current;
      if (data.projectId !== live.current.projectId || previous && data.revision < previous.revision) return;
      // saveCanvas reads again after commit. Only the exact commit revision can
      // acknowledge the submitted layout directly. A later revision must be reconciled.
      if (confirmed && data.revision === confirmed.baseRevision + 1) {
        document.current = data;
        cleanLayout.current = canvasLayout(confirmed.snapshot);
        setCanEdit(data.canEdit);
        editor.updateInstanceState({ isReadonly: !data.canEdit });
        return;
      }
      if (graph.revision < live.current.graph.revision) graph = live.current.graph;
      const cleaned = sanitizeCanvasRecords(data.snapshot, graph.nodes, data.bindings);
      data = {
        ...data,
        snapshot: cleaned.snapshot,
        bindings: cleaned.retiredNodeIds.size
          ? data.bindings.map(binding => cleaned.retiredNodeIds.has(binding.nodeId) ? { ...binding, removed: true } : binding)
          : data.bindings,
      };
      const signature = JSON.stringify({ canvas: data, materials: graph.nodes.filter(node => node.kind === "asset") });
      // Task polling still reads document permissions, but unchanged materials do not
      // need to run another update across every shape in the editor store.
      if (!load && !pendingLocation.current && lastProjection.current === signature) {
        document.current = data;
        setCanEdit(data.canEdit);
        editor.updateInstanceState({ isReadonly: !data.canEdit });
        return;
      }
      const base = confirmed && previous && previous.revision <= confirmed.baseRevision + 1
        ? confirmed.snapshot : previous?.snapshot;
      const before = base && canvasLayout(base);
      const next = canvasLayout(data.snapshot);
      const remoteChanged = Boolean(previous && !isEqual(before, next));
      const packet = savingPacket.current;
      // Store listeners are batched per frame. A just-finished gesture may already
      // be visible in the editor before its change counter has advanced.
      const dirty = sequence.current !== persisted.current || packet !== null ||
        Boolean(!load && cleanLayout.current && !isEqual(editor.store.getStoreSnapshot(), cleanLayout.current));
      const matchesPacket = packet && data.revision > packet.baseRevision && isEqual(canvasLayout(packet.snapshot), next);
      const withdrawn = data.bindings.filter(binding => binding.removed && editor.getShape(binding.shapeId as TLShapeId) &&
        previous?.bindings.some(prior => prior.shapeId === binding.shapeId && !prior.removed));
      if (!load && !matchesPacket) {
        try {
          if (dirty && withdrawn.length) canvasLayoutConflict();
          if (remoteChanged) applyCanvasLayout(editor, before ?? cleanLayout.current, next ?? emptyLayout, dirty);
        } catch (error) {
          if (error instanceof CanvasApiError && error.status === 409) {
            setSaveProblem(current => ({ kind: "conflict", draftAtRisk: current?.draftAtRisk ?? false }));
          }
          throw error;
        }
      }
      if (load) {
        bindings.current.clear();
        materialBaselines.current.clear();
        pendingMaterials.current.clear();
        savingPacket.current = null;
        rejectedSave.current = null;
        const snapshot = next && !previous ? data.snapshot as unknown as TLStoreSnapshot : { document: next ?? emptyLayout };
        editor.store.mergeRemoteChanges(() => loadSnapshot(editor.store, snapshot));
      }
      setCanEdit(data.canEdit);
      editor.updateInstanceState({ isReadonly: false });
      let projected = false;
      try {
        // Layout locks protect user gestures, not authoritative material/version updates.
        editor.store.mergeRemoteChanges(() => editor.run(() => {
          if (!load && !matchesPacket && withdrawn.length)
            editor.deleteShapes(withdrawn.map(binding => binding.shapeId as TLShapeId));
          const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
          for (const binding of data.bindings) {
            if (binding.removed) continue;
            const node = nodesById.get(binding.nodeId);
            const id = binding.shapeId as TLShapeId;
            const existing = editor.getShape(id);
            if (!node) {
              if (existing) bindings.current.set(id, binding.nodeId);
              continue;
            }
            const known = bindings.current.has(id);
            bindings.current.set(id, node.id);
            const material = projection(node, data.projectId, existing);
            if (!existing && (load || !known || remoteChanged && !dirty)) {
              const count = editor.getCurrentPageShapes().length;
              const hint = object(object(data.snapshot.placementHints)[id]);
              editor.createShape({
                id,
                ...material,
                x: typeof hint.x === "number" ? hint.x : (count % 4) * 380,
                y:
                  typeof hint.y === "number"
                    ? hint.y
                    : Math.floor(count / 4) * 460,
                meta: { canvasNodeId: node.id },
              });
            } else if (existing) {
              const current =
                strokeContent(existing) ?? materialContent(existing, editor);
              const unchanged =
                !current ||
                !materialBaselines.current.has(id) ||
                JSON.stringify(current) === materialBaselines.current.get(id);
              if (unchanged && existing.type === material.type) {
                editor.updateShape({
                  id,
                  type: material.type,
                  props: {
                    ...material.props,
                    ...(existing.type === "fashion-image" && material.type === "fashion-image" &&
                      existing.props.imageSource === material.props.url && existing.props.imageWidth && existing.props.imageHeight
                      ? { imageWidth: existing.props.imageWidth, imageHeight: existing.props.imageHeight } : {}),
                    w: object(existing.props).w,
                    h: object(existing.props).h,
                  },
                  meta: { ...existing.meta, canvasNodeId: node.id },
                } as Parameters<Editor["updateShape"]>[0]);
                const updated = editor.getShape(id);
                if (updated)
                  materialBaselines.current.set(
                    id,
                    JSON.stringify(materialContent(updated, editor)),
                  );
              } else if (
                unchanged &&
                existing.type === "text" &&
                material.type === "fashion-text"
              ) {
                editor.updateShape({
                  id,
                  type: existing.type,
                  props: { richText: toRichText(material.props.text) },
                  meta: { ...existing.meta, canvasNodeId: node.id },
                });
                materialBaselines.current.set(
                  id,
                  JSON.stringify(
                    materialContent(editor.getShape(id) ?? existing, editor),
                  ),
                );
              } else if (
                unchanged &&
                existing.type === "draw" &&
                material.type === "fashion-image" &&
                existing.meta.canvasFileAssetId &&
                existing.meta.canvasFileAssetId !== node.payload.fileAssetId
              ) {
                // A subsequent edit in the sketch panel produces a new image version.
                // Keep the original editable stroke record alongside its displayed projection.
                const bounds = editor.getShapeGeometry(existing).bounds;
                const selected = editor.getSelectedShapeIds().includes(id);
                editor.deleteShape(id);
                editor.createShape({
                  id,
                  ...material,
                  x: existing.x,
                  y: existing.y,
                  rotation: existing.rotation,
                  isLocked: existing.isLocked,
                  parentId: existing.parentId,
                  index: existing.index,
                  props: {
                    ...material.props,
                    w: Math.max(1, bounds.w),
                    h: Math.max(1, bounds.h),
                  },
                  meta: {
                    ...existing.meta,
                    originalCanvasStroke: JSON.parse(JSON.stringify(existing)),
                    canvasNodeId: node.id,
                    canvasFileAssetId: String(node.payload.fileAssetId ?? ""),
                  },
                });
                if (selected) editor.select(id);
                materialBaselines.current.set(
                  id,
                  JSON.stringify(
                    materialContent(editor.getShape(id) ?? existing, editor),
                  ),
                );
              } else if (
                existing.meta.canvasNodeId !== node.id ||
                (existing.type === "draw" && !existing.meta.canvasFileAssetId)
              )
                editor.updateShape({
                  id,
                  type: existing.type,
                  meta: {
                    ...existing.meta,
                    canvasNodeId: node.id,
                    ...(existing.type === "draw"
                      ? {
                          canvasFileAssetId: String(
                            node.payload.fileAssetId ?? "",
                          ),
                        }
                      : {}),
                  },
                });
            }
            const shape = editor.getShape(id);
            if (shape && !materialBaselines.current.has(id))
              materialBaselines.current.set(
                id,
                JSON.stringify(
                  strokeContent(shape) ?? materialContent(shape, editor),
                ),
              );
          }
        }, { ignoreShapeLock: true, history: "ignore" }));
        projected = true;
      } finally {
        editor.updateInstanceState({ isReadonly: !projected || !data.canEdit });
      }
      if (pendingLocation.current) {
        const placed = editor
          .getCurrentPageShapes()
          .filter(
            (shape) =>
              bindings.current.get(shape.id) === pendingLocation.current,
          );
        if (placed.length) {
          const nodeId = pendingLocation.current;
          pendingLocation.current = null;
          if (!locateCanvasMaterial(editor, placed)) live.current.onOpen(nodeId);
        }
      }
      if (load || !dirty) cleanLayout.current = editor.store.getStoreSnapshot();
      else if (remoteChanged && next) cleanLayout.current = next;
      if (load || remoteChanged) {
        const snapshot = stripCanvasTransientDrafts(object(getSnapshot(editor.store)));
        // Use the saved document as the baseline on both save and reload.
        // Projection can refresh labels and media without editing the document.
        const savedSnapshot = next ? data.snapshot : snapshot;
        draftBaseline.current = JSON.stringify(savedSnapshot);
        setBaseline(draftBaseline.current);
        setDraftValue(load || !dirty ? savedSnapshot : snapshot);
      }
      // This revision belongs to the layout actually applied to the editor.
      document.current = data;
      lastProjection.current = signature;
    },
    [editor, emptyLayout],
  );

  const flush = useCallback(
    async function flushDocument(): Promise<void> {
      let saveAgain = false;
      const work = queue.current
        .catch(() => undefined)
        .then(async () => {
          if (!document.current?.canEdit) return;
          const applyMaterial = (
            command: Extract<
              CanvasCommand,
              { type: "create_material" | "update_material" }
            >,
            signature: string,
            response: CanvasMaterialResult,
          ) => {
            const shapeId = command.shapeId as TLShapeId;
            pendingMaterials.current.delete(shapeId);
            captureTargets.current.delete(shapeId);
            const applied = document.current;
            if (applied && response.canvas.revision < applied.revision &&
              !applied.bindings.some(binding => binding.shapeId === shapeId && binding.nodeId === response.nodeId && !binding.removed))
              return;
            bindings.current.set(shapeId, response.nodeId);
            materialBaselines.current.set(shapeId, signature);
            const shape = editor.getShape(shapeId);
            if (shape)
              editor.store.mergeRemoteChanges(() => editor.run(() =>
                editor.updateShape({
                  id: shape.id,
                  type: shape.type,
                  meta: {
                    ...shape.meta,
                    canvasNodeId: response.nodeId,
                    ...(shape.type === "draw"
                      ? {
                          canvasFileAssetId: String(
                            response.graph.nodes.find(
                              (node) => node.id === response.nodeId,
                            )?.payload.fileAssetId ?? "",
                          ),
                        }
                      : {}),
                  },
                }), { ignoreShapeLock: true, history: "ignore" }),
              );
            if (response.graph.revision >= live.current.graph.revision)
              live.current.onGraph(response.graph);
            project(response.canvas, response.graph);
          };
          const pending = await materialCommandRef.current.getPending();
          if (
            pending &&
            (pending.type === "create_material" ||
              pending.type === "update_material") &&
            pending.shapeId
          ) {
            try {
              const response = await materialCommandRef.current.execute();
              applyMaterial(
                pending,
                pendingMaterials.current.get(pending.shapeId)?.signature ??
                  commandSignature(pending),
                response,
              );
            } catch (error) {
              if (isRejectedCanvasCommand(error))
                pendingMaterials.current.delete(pending.shapeId);
              throw error;
            }
          }
          for (const shape of editor.getCurrentPageShapes()) {
            // Images have no editable material payload, but their copied instances
            // still need a binding immediately for selection and draft references.
            const resolvedId = placementNodeId(
              shape,
              bindings.current,
              live.current.graph,
            );
            if (resolvedId) bindings.current.set(shape.id, resolvedId);
            const content = materialContent(shape, editor);
            const stroke = strokeContent(shape);
            if (!content && !stroke) continue;
            let nodeId = bindings.current.get(shape.id);
            if (
              !nodeId &&
              typeof shape.meta.canvasNodeId === "string" &&
              live.current.graph.nodes.some(
                (node) => node.id === shape.meta.canvasNodeId,
              )
            ) {
              nodeId = shape.meta.canvasNodeId;
              bindings.current.set(shape.id, nodeId);
            }
            // An untouched blank text shape is layout only. Clearing existing text is a
            // real content edit and must not leave stale text in the backend.
            if (
              !nodeId &&
              content?.materialType === "reference_text" &&
              !String(content.payload.text).trim()
            )
              continue;
            const signature = JSON.stringify(stroke ?? content);
            if (nodeId && !materialBaselines.current.has(shape.id)) {
              const sibling = [...bindings.current].find(
                ([id, bound]) =>
                  id !== shape.id &&
                  bound === nodeId &&
                  materialBaselines.current.get(id) === signature,
              );
              if (sibling) materialBaselines.current.set(shape.id, signature);
            }
            if (
              nodeId &&
              materialBaselines.current.get(shape.id) === signature &&
              !pendingMaterials.current.has(shape.id)
            )
              continue;
            if (stroke && !nodeId && !captureTargets.current.has(shape.id))
              continue;
            const node = live.current.graph.nodes.find(
              (item) => item.id === nodeId,
            );
            let pending = pendingMaterials.current.get(shape.id);
            if (!pending) {
              let material: {
                materialType: "reference_text" | "swatch" | "sketch";
                title: string;
                payload: Record<string, unknown>;
              } | null = content;
              if (stroke) {
                const { blob, width, height } = await editor.toImage(
                  [shape.id],
                  {
                    format: "png",
                    background: true,
                    scale: 1,
                  },
                );
                const file = new File([blob], "白板草图.png", {
                  type: "image/png",
                });
                const signed = await signImageUpload(
                  live.current.projectId,
                  file,
                );
                const processing = signed.upload
                  ? await putOriginal(signed.upload, file).then(() =>
                      completeUpload(signed.file.id),
                    )
                  : signed.file;
                const uploaded = await waitForThumbnail(
                  signed.file.id,
                  processing,
                );
                material = {
                  materialType: "sketch",
                  title: "白板草图",
                  payload: {
                    fileAssetId: uploaded.id,
                    imageUrl:
                      uploaded.thumbnail1024Url ?? uploaded.thumbnail256Url,
                    canvasStrokeVersion: stroke,
                    sketchDocument: {
                      version: 1,
                      width: Math.min(4096, Math.max(1, Math.round(width))),
                      height: Math.min(4096, Math.max(1, Math.round(height))),
                      baseFileAssetId: uploaded.id,
                      strokes: [],
                    },
                  },
                };
              }
              if (!material) continue;
              pending = {
                signature,
                command: nodeId
                  ? {
                      type: "update_material",
                      mutationId: crypto.randomUUID(),
                      nodeId,
                      shapeId: shape.id,
                      payload: { ...node?.payload, ...material.payload },
                      title: material.title,
                    }
                  : {
                      type: "create_material",
                      mutationId: crypto.randomUUID(),
                      shapeId: shape.id,
                      ...material,
                    },
              };
              pendingMaterials.current.set(shape.id, pending);
            }
            try {
              const response = await materialCommandRef.current.execute(
                pending.command,
              );
              if (
                pending.command.type === "create_material" ||
                pending.command.type === "update_material"
              )
                applyMaterial(pending.command, pending.signature, response);
            } catch (error) {
              if (isRejectedCanvasCommand(error))
                pendingMaterials.current.delete(shape.id);
              throw error;
            }
          }
          // The designer can continue typing while a material request is in flight.
          // Do not acknowledge a layout containing newer text/colours as saved
          // until their corresponding business versions have also been committed.
          const newerMaterial = editor.getCurrentPageShapes().some((shape) => {
            const content = materialContent(shape, editor);
            const stroke = strokeContent(shape);
            const bound = bindings.current.has(shape.id);
            if (!content && !stroke) return false;
            if (!bound && stroke && !captureTargets.current.has(shape.id))
              return false;
            if (
              !bound &&
              content?.materialType === "reference_text" &&
              !String(content.payload.text).trim()
            )
              return false;
            return (
              JSON.stringify(stroke ?? content) !==
              materialBaselines.current.get(shape.id)
            );
          });
          if (newerMaterial) {
            saveAgain = true;
            return;
          }
          const capturedSequence = sequence.current;
          const captured = getSnapshot(editor.store);
          const snapshot = stripCanvasTransientDrafts(object(captured));
          if (
            sequence.current === persisted.current &&
            !savingPacket.current &&
            isEqual(canvasLayout(snapshot), canvasLayout(document.current.snapshot))
          ) {
            setSaveProblem(null);
            setLeaveBlocked(false);
            return;
          }
          // Capture the base revision, records and bindings together, before any await.
          const packet = savingPacket.current ?? {
            mutationId: crypto.randomUUID(),
            baseRevision: document.current.revision,
            snapshot,
            bindings: captureCanvasBindings(captured.document.store, bindings.current, document.current),
          };
          savingPacket.current = packet;
          const acknowledge = await draftRef.current.captureAcknowledgement(snapshot);
          try {
            const saved = await saveCanvas(live.current.projectId, packet).catch((error: unknown) => {
              if (error instanceof CanvasApiError && error.status === 409) rejectedSave.current = packet;
              throw error;
            });
            // The API reads the document after commit. Its response may already
            // contain someone else's later save, including on an idempotent replay.
            project(saved, live.current.graph, false, packet);
            savingPacket.current = null;
            rejectedSave.current = null;
            // A replay may contain an older snapshot; only acknowledge that exact capture.
            const savedCapture = packet.snapshot === snapshot || isEqual(packet.snapshot, snapshot);
            if (savedCapture) {
              persisted.current = capturedSequence;
              retainedLayout.current = undefined;
              await acknowledge();
            }
            // A selection-triggered flush can finish before the 700 ms draft capture.
            // Pair the acknowledged baseline with the actual current editor snapshot,
            // otherwise the old React draft becomes a "new" dirty draft and restores
            // obsolete positions/order on reload. Keep edits made during the request.
            const serverSnapshot = document.current.snapshot;
            const acceptedBaseline = JSON.stringify(serverSnapshot);
            const newerEdits = !savedCapture || sequence.current !== persisted.current;
            const retainedSnapshot = newerEdits
              ? stripCanvasTransientDrafts(object(getSnapshot(editor.store)))
              : serverSnapshot;
            setDraftValue(retainedSnapshot);
            draftBaseline.current = acceptedBaseline;
            setBaseline(acceptedBaseline);
            await draftRef.current.checkpoint(retainedSnapshot, acceptedBaseline);
            saveAgain = !savedCapture || sequence.current !== persisted.current;
            if (!saveAgain) {
              setSaveProblem(null);
              setLeaveBlocked(false);
            }
          } catch (error) {
            if (isRejectedCanvasCommand(error) || error instanceof CanvasApiError && error.status === 409) {
              savingPacket.current = null;
            }
            // A rejected revision can often be merged without involving the designer.
            if (rejectedSave.current === packet && error instanceof CanvasApiError && error.status === 409) {
              const [latest, graph] = await Promise.all([
                fetchCanvas(live.current.projectId),
                fetchWorkflow(live.current.projectId),
              ]);
              if (latest.revision > packet.baseRevision && latest.canEdit) {
                project(latest, graph);
                live.current.onGraph(graph);
                rejectedSave.current = null;
                saveAgain = true;
                return;
              }
            }
            throw error;
          }
        })
        .catch(async (error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          const snapshot = stripCanvasTransientDrafts(object(getSnapshot(editor.store)));
          setDraftValue(snapshot);
          const draftAtRisk = await draftRef.current.checkpoint(snapshot, draftBaseline.current, true)
            .then(() => false, () => true);
          retainedLayout.current = draftAtRisk ? undefined : canvasLayout(snapshot);
          const kind = error instanceof CanvasApiError && error.status === 409
            ? "conflict" : isRejectedCanvasCommand(error) ? "rejected" : "retry";
          setSaveProblem({ kind, draftAtRisk });
          throw error;
        });
      queue.current = work;
      await work;
      // A lost acknowledgement may confirm an older packet. Save newer edits too.
      if (saveAgain) await flushDocument();
    },
    [editor, project],
  );

  const retrySave = saveProblem?.kind === "retry";
  useEffect(() => {
    if (restoredLayouts && ready && canEdit && draft.ready && !draft.conflict) {
      void flush().catch(() => undefined);
    }
  }, [canEdit, draft.conflict, draft.ready, flush, ready, restoredLayouts]);

  useEffect(() => {
    if (!ready || !canEdit || !retrySave) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let delay = 1_500;
    const run = async () => {
      if (!active || running || !navigator.onLine) return;
      running = true;
      try {
        await flush();
      } catch {
        delay = Math.min(delay * 2, 30_000);
        schedule();
      } finally {
        running = false;
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      if (active && navigator.onLine) timer = setTimeout(() => void run(), delay);
    };
    const reconnect = () => {
      clearTimeout(timer);
      void run();
    };
    schedule();
    window.addEventListener("online", reconnect);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("online", reconnect);
    };
  }, [canEdit, flush, props.projectId, ready, retrySave, scope?.accountId]);

  const applyUploadReceipt = useCallback(async (receipt: CanvasUploadReceipt, signal: AbortSignal) => {
    let layoutNeedsSave = false;
    const work = queue.current.catch(() => undefined).then(() => {
      signal.throwIfAborted();
      project(receipt.canvas, receipt.graph);
      live.current.onGraph(receipt.graph);
      const rejected = rejectedSave.current;
      // Only a definitive 409 releases the old write identity. project() first
      // rebases compatible local edits, and throws if the two layouts conflict.
      if (rejected && savingPacket.current === rejected && document.current && document.current.revision > rejected.baseRevision) {
        savingPacket.current = null;
        rejectedSave.current = null;
        layoutNeedsSave = true;
      }
    });
    queue.current = work;
    await work;
    signal.throwIfAborted();
    if (layoutNeedsSave) await flush();
  }, [flush, project]);

  const { loadDocument } = props;
  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    void Promise.resolve().then(() => active ? loadDocument() : null)
      .then((data) => {
        if (!active || !data) return;
        project(data, live.current.graph, document.current === null);
        setReady(true);
        const savedCamera = readPersonalCamera(cameraKey, editor);
        if (savedCamera) editor.setCamera(savedCamera);
        else if (
          !data.snapshot.session &&
          editor.getCurrentPageShapes().length
        ) {
          fitCanvasContents(editor);
        }
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [editor, project, loadDocument, cameraKey, loadAttempt]);

  useEffect(() => {
    if (!ready) return;
    let previous = editor.getViewportScreenBounds();
    const resize = () => {
      const next = editor.getViewportScreenBounds();
      // A hidden workbench reports 1 x 1; keep the last visible viewport.
      if (next.w <= 1 || next.h <= 1) return;
      if (next.w !== previous.w || next.h !== previous.h)
        editor.setCamera(
          centerCameraForViewport(editor.getCamera(), previous, next),
        );
      previous = next;
    };
    editor.on("resize", resize);
    return () => {
      editor.off("resize", resize);
    };
  }, [editor, ready]);

  useEffect(() => protectHiddenCanvasSelection(editor), [editor]);

  const referenceNavigation = useReferenceNavigation(editor, `${scope?.accountId ?? "anonymous"}:${props.projectId}`, (nodeId, instances) => {
    const node = live.current.graph.nodes.find(item => item.id === nodeId);
    const creationId = node?.payload.canvasCreationId;
    const candidates = editor.getCurrentPageShapes().filter(item => item.type === CREATION_SHAPE_TYPE
      ? item.meta.canvasNodeId === nodeId || item.props.creationId === nodeId || typeof creationId === "string" && item.props.creationId === creationId && item.meta.canvasNodeId === nodeId
      : bindings.current.get(item.id) === nodeId);
    return instances?.length ? [...candidates.filter(item => instances.includes(item.id)), ...candidates.filter(item => !instances.includes(item.id))] : candidates;
  });
  const visitReference = referenceNavigation.visit;
  // A restored draft can supply the camera before a personal view has been saved.
  useCanvasViewPreference(editor, cameraKey, ready && draft.ready, referenceNavigation.workingView, Boolean(referenceNavigation.hud));
  const assistantExecutor = useMemo(() => new AssistantCanvasExecutor({
    editor, projectId: props.projectId, accountId: scope?.accountId ?? "anonymous", revision: () => document.current?.revision ?? 0,
    flush, applyResult: (data, graph) => { live.current.onGraph(graph); project(data, graph); },
    openPanel: async (panel, actionId) => {
      if (panel === "fabrics") live.current.toolActions.onOpenFabrics();
      else { if (!creationWorkspace.current) throw new Error("创作工作区尚未就绪。"); await creationWorkspace.current.openAssistantPanel(panel, actionId); }
      const selector = panel === "objects" ? "[data-canvas-objects]" : panel === "image" ? '[data-guide="workspace-creation"]' : panel.startsWith("image-") ? `[data-canvas-image-tool="${panel.slice(6)}"], [data-canvas-panel="${panel}"]` : `[data-canvas-panel="${panel}"]`;
      await waitForCanvasPanel(selector);
    },
    checkConnection: (id, revision) => { if (!creationWorkspace.current) throw new Error("创作工作区尚未就绪。"); creationWorkspace.current.checkAssistantConnection(id, revision); },
    acceptCreation: async (saved, baseline) => { if (!creationWorkspace.current) throw new Error("创作工作区尚未就绪。"); await creationWorkspace.current.acceptAssistantCreation(saved, baseline); },
  }), [editor, props.projectId, scope?.accountId, flush, project]);
  useEffect(() => { assistantExecutor.activate(); return () => assistantExecutor.dispose(); }, [assistantExecutor]);
  useEffect(() => {
    if (!ready) return;
    const refresh = async () => {
      const data = await fetchCanvas(live.current.projectId);
      project(data, live.current.graph);
    };
    const hasUnsaved = () => sequence.current !== persisted.current || savingPacket.current !== null;
    const locate = (nodeId: string) => {
      const node = live.current.graph.nodes.find((item) => item.id === nodeId);
      const creationId = node?.payload.canvasCreationId;
      const shapes = editor
        .getCurrentPageShapes()
        .filter((item) => item.type === CREATION_SHAPE_TYPE ? item.props.creationId === nodeId || item.meta.canvasNodeId === nodeId || typeof creationId === "string" && item.props.creationId === creationId : bindings.current.get(item.id) === nodeId);
      if (shapes.length) {
        if (!locateCanvasMaterial(editor, shapes)) live.current.onOpen(nodeId);
      } else if (node?.kind === "tool") live.current.onOpen(nodeId);
      else if (
        document.current?.bindings.some(
          (binding) => binding.nodeId === nodeId && binding.removed,
        )
      || live.current.graph.nodes.some(node => node.id === nodeId && node.payload.canvasPlacement === "manual"))
        live.current.onOpen(nodeId);
      else pendingLocation.current = nodeId;
    };
    live.current.onReady({
      editor,
      openFunction: async (entryId, requestId) => {
        if (!creationWorkspace.current) throw new Error("创作工作区尚未就绪，请稍后重试。");
        await creationWorkspace.current.openAssistantPanel(entryId, requestId);
        const panel = canvasProjectFunctions.find(item => item.id === entryId)?.panel;
        const selector = entryId === "image"
          ? '[data-guide="workspace-creation"]'
          : panel ? `[data-canvas-project-panel="${panel}"]` : `[data-canvas-panel="${entryId}"]`;
        await waitForCanvasPanel(selector, 15000);
      },
      observeAssistantCanvas: () => assistantExecutor.observe(live.current.graph),
      executeAssistantCanvasAction: value => assistantExecutor.execute(value),
      prepareAssistantContext: () => {
        if (!creationWorkspace.current && editor.getOnlySelectedShape()?.type !== CREATION_SHAPE_TYPE) return Promise.resolve({ focusCreationId: null });
        if (!creationWorkspace.current) throw new Error("创作工作区尚未就绪，请稍后再发送。");
        return creationWorkspace.current.prepareAssistantContext();
      },
      flushLayout: flush,
      prepareToLeave: async () => {
        try {
          await flush();
        } catch (error) {
          setLeaveBlocked(true);
          throw error;
        }
      },
      hasUnsaved,
      hasUnprotectedChanges: () => hasUnsaved() && !isEqual(retainedLayout.current,
        canvasLayout(stripCanvasTransientDrafts(object(getSnapshot(editor.store))))),
      flush,
      refresh,
      applyResult: (data, graph) => { project(data, graph); },
      locate,
      visitReference,
      resolveReferences: (ids, instances) => resolveReferenceInstances(ids, instances, bindings.current),
      selectionInstances: () => {
        const instances: Record<string, string[]> = {};
        for (const shape of selectedMaterialShapes(editor)) {
          const id = placementNodeId(shape, bindings.current, live.current.graph);
          if (id) (instances[id] ??= []).push(shape.id);
        }
        return instances;
      },
      removePlacement: (nodeId) => {
        const selected = editor
          .getSelectedShapes()
          .filter((shape) => bindings.current.get(shape.id) === nodeId);
        editor.deleteShapes(
          selected.length
            ? selected.map((shape) => shape.id)
            : editor
                .getCurrentPageShapes()
                .filter((shape) => bindings.current.get(shape.id) === nodeId)
                .slice(0, 1)
                .map((shape) => shape.id),
        );
      },
    });
    return () => live.current.onReady(null);
  }, [assistantExecutor, editor, flush, project, ready, visitReference]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshLayout = async (retryDelay: number) => {
      try {
        const data = await fetchCanvas(props.projectId, controller.signal);
        if (!controller.signal.aborted) project(data, props.graph);
      } catch (error) {
        if (controller.signal.aborted || isRejectedCanvasCommand(error) || error instanceof CanvasApiError && error.status === 409) return;
        retryTimer = setTimeout(() => void refreshLayout(Math.min(retryDelay * 2, 30_000)), retryDelay);
      }
    };
    void refreshLayout(2_000);
    return () => {
      controller.abort();
      clearTimeout(retryTimer);
    };
  }, [project, props.graph, props.projectId, ready]);
  useEffect(() => {
    editor.updateInstanceState({ isReadonly: !ready || !canEdit });
    if (!ready) return;
    live.current.onEditor(editor);
    editor.updateViewportScreenBounds(editor.getContainer());
    return () => live.current.onEditor(null);
  }, [editor, canEdit, ready]);
  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout>;
    const unlisten = editor.store.listen(
      ({ changes }) => {
        // tldraw automatically selects newly created groups/frames and the
        // children of an ungroup. These are layout gestures, not sketch imports.
        const isContainer = (record: { typeName: string; type?: string }) =>
          record.typeName === "shape" &&
          ["group", "frame", "fashion-frame"].includes(record.type ?? "");
        for (const record of Object.values(changes.added))
          if (isContainer(record))
            layoutSelections.current.add(record.id as TLShapeId);
        const removedContainers = new Set(
          Object.values(changes.removed)
            .filter(isContainer)
            .map((record) => record.id),
        );
        for (const [before, after] of Object.values(changes.updated))
          if (
            before.typeName === "shape" &&
            after.typeName === "shape" &&
            before.parentId !== after.parentId &&
            removedContainers.has(before.parentId)
          )
            layoutSelections.current.add(after.id);
        sequence.current++;
        clearTimeout(timer);
        timer = setTimeout(() => {
          setDraftValue(stripCanvasTransientDrafts(object(getSnapshot(editor.store))));
          void flush().catch(() => undefined);
        }, 700);
      },
      { source: "user", scope: "document" },
    );
    return () => {
      clearTimeout(timer);
      unlisten();
    };
  }, [editor, flush, ready]);

  const selectionKey = useValue(
    "canvas-selection",
    () => JSON.stringify([
      editor.getSelectedShapeIds(),
      selectedMaterialShapes(editor).map(shape => [shape.id, placementNodeId(shape, bindings.current, props.graph)]),
    ]),
    [editor, props.graph],
  );
  const selectionIdle = useValue(
    "canvas-selection-idle",
    () => !editor.isIn("select") || editor.isIn("select.idle"),
    [editor],
  );
  const { watchAssistantSelection } = props;
  useLayoutEffect(() => {
    if (!ready || !selectionIdle) return;
    const layoutOnly = editor.getSelectedShapeIds().some(id => layoutSelections.current.has(id));
    layoutSelections.current.clear();
    const publish = (allowDrawings: boolean, error?: string) => {
      const shapes = selectedMaterialShapes(editor);
      const graph = live.current.graph;
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      const instances = new Map<string, string[]>();
      const unprepared: TLShape[] = [];
      let firstNodeId: string | null = null;
      for (const shape of shapes) {
        const id = placementNodeId(shape, bindings.current, graph);
        if (id) {
          firstNodeId ??= id;
          const node = nodes.get(id);
          if (node && node.type !== "media" && node.status !== "proposed") {
            const placements = instances.get(id);
            if (placements) placements.push(shape.id);
            else instances.set(id, [shape.id]);
          }
        } else if (!editor.getIsReadonly()) {
          const content = materialContent(shape, editor);
          if ((shape.type === "draw" && allowDrawings) || (content && (content.materialType !== "reference_text" || String(content.payload.text ?? "").trim())))
            unprepared.push(shape);
        }
      }
      const nodeIds = [...instances.keys()];
      live.current.onSelection(firstNodeId, {
        nodeIds,
        instances: Object.fromEntries(instances),
        unresolvedCount: unprepared.length,
        ...(error ? { error } : {}),
      });
      return { unprepared, total: nodeIds.length + unprepared.length, single: shapes.length === 1 };
    };
    const current = publish(!layoutOnly);
    if (!current.unprepared.length || current.total > MAX_ASSISTANT_REFERENCES || (!watchAssistantSelection && !current.single)) return;
    let canceled = false;
    const timer = setTimeout(() => {
      // A grouping gesture can select its container before tldraw publishes the layout change.
      const layoutChanged = editor.getSelectedShapeIds().some(id => layoutSelections.current.has(id));
      const drawings = !layoutOnly && !layoutChanged;
      const { unprepared } = layoutChanged ? publish(drawings) : current;
      if (!unprepared.length) return;
      for (const shape of unprepared) if (shape.type === "draw") captureTargets.current.add(shape.id);
      void flush().then(() => {
        if (!canceled) publish(drawings);
      }).catch((cause: unknown) => {
        if (canceled) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        publish(drawings, "所选素材还未保存。保存完成后就能引用。");
      });
    }, 160);
    return () => {
      clearTimeout(timer);
      canceled = true;
    };
  }, [editor, flush, ready, retrySave, selectionIdle, selectionKey, watchAssistantSelection]);

  const open = useCallback((shapeId: TLShapeId) => {
    const shape = editor.getShape(shapeId);
    if (!shape || editor.isShapeHidden(shape)) return;
    const nodeId = placementNodeId(shape, bindings.current, live.current.graph) ?? bindings.current.get(shapeId);
    const imagePlacement = shape.type === "fashion-image" && !editor.getIsReadonly() &&
      !editor.isShapeOrAncestorLocked(shape) ? shapeId : undefined;
    if (nodeId) live.current.onOpen(nodeId, imagePlacement);
  }, [editor]);
  // Shape utilities render in the editor's React tree; expose the current detail handler.
  useEffect(() => {
    const onDouble = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("button,textarea,input,[data-image-caption]")) return;
      const id = editor.getOnlySelectedShapeId();
      if (id) open(id);
    };
    const container = editor.getContainer();
    container.addEventListener("dblclick", onDouble);
    return () => container.removeEventListener("dblclick", onDouble);
  }, [editor, open]);
  const downloadDraft = () => {
    const snapshot = stripCanvasTransientDrafts(object(getSnapshot(editor.store)));
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot)], { type: "application/json" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `白板草稿-${props.projectId}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const recoverConflict = async () => {
    if (recoveringConflict) return;
    setRecoveringConflict(true);
    setConflictRecoveryFailed(false);
    try {
      const [data, graph] = await Promise.all([fetchCanvas(props.projectId), fetchWorkflow(props.projectId)]);
      await queue.current.catch(() => undefined);
      downloadDraft();
      const latest = document.current && document.current.revision > data.revision ? document.current : data;
      project(latest, graph, true);
      persisted.current = sequence.current;
      retainedLayout.current = undefined;
      setSaveProblem(null);
      setLeaveBlocked(false);
      live.current.onGraph(graph);
    } catch {
      setConflictRecoveryFailed(true);
    } finally {
      setRecoveringConflict(false);
    }
  };
  const needsConflictChoice = saveProblem?.kind === "conflict";
  const cannotOpenLatest = needsConflictChoice && conflictRecoveryFailed;
  const canDownloadDraft = saveProblem?.draftAtRisk || saveProblem?.kind === "rejected" || cannotOpenLatest;
  let saveNotice: string | null = null;
  if (cannotOpenLatest) saveNotice = "暂时无法载入项目中的版本。可以先下载当前改动。";
  else if (saveProblem?.draftAtRisk) saveNotice = "请先保持画布打开，关闭页面可能会丢失最新改动。";
  else if (needsConflictChoice) saveNotice = "画布的改动需要核对。可以备份本页内容，再打开项目中的版本。";
  else if (saveProblem?.kind === "rejected") saveNotice = "当前改动无法保存到项目。可以先下载一份副本。";
  else if (leaveBlocked) saveNotice = "这次操作需要先保存画布。保存完成后可以继续。";

  return (
    <>
      <CreationWorkspace ref={creationWorkspace} key={`${scope?.accountId ?? "anonymous"}:${props.projectId}`} projectId={props.projectId} graph={props.graph} ready={ready} canEdit={canEdit} actions={props.toolActions} onGraph={props.onGraph} onError={props.onError} flush={flush} applyUploadReceipt={applyUploadReceipt} refreshCanvas={async () => { const data = await fetchCanvas(props.projectId); project(data, live.current.graph); }} onVisitReference={visitReference}><CanvasTools
        projectId={props.projectId}
        actions={props.toolActions}
        ready={ready}
        canEdit={canEdit}
      /></CreationWorkspace>
      {referenceNavigation.hud}
      {!ready ? (
        <section
          className={styles.loadState}
          role={loadFailed ? "alert" : "status"}
        >
          <h2>{loadFailed ? "暂时无法打开白板" : "正在打开白板"}</h2>
          {loadFailed ? (
            <button
              type="button"
              onClick={() => setLoadAttempt((value) => value + 1)}
            >
              重试载入白板
            </button>
          ) : <p>正在恢复素材和上次保存的内容。</p>}
        </section>
      ) : null}
      <CanvasSaveStatus
        className={styles.status}
        label={saveNotice ?? (ready && !canEdit ? "只读" : null)}
        actionable={Boolean(saveNotice)}
      >
        {canDownloadDraft ? (
          <button type="button" onClick={downloadDraft}>
            下载副本
          </button>
        ) : null}
        {needsConflictChoice ? (
          <button type="button" disabled={recoveringConflict} onClick={() => void recoverConflict()}>
            {recoveringConflict ? "正在载入…" : "导出草稿并载入最新"}
          </button>
        ) : null}
      </CanvasSaveStatus>
    </>
  );
}
