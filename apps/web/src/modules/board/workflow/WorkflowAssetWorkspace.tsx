"use client";
import { DraftConflictNotices, useDraftScope, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { draftRepository } from "../../../components/drafts/draft-repository";

import { Button, IconButton, Menu, Select } from "../../../components/ui";
/* Private images must use the authenticated content endpoint without image optimization. */
/* eslint-disable @next/next/no-img-element */
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  type Ref,
  useRef,
  useState,
} from "react";
import {
  imagePointCommentsSchema,
  imageOutpaintSchema,
  imageTransformSchema,
  hasImageAdjustments,
  imageAdjustmentsSchema,
  originalImageAdjustments,
  type CanvasDocumentView,
  type ImageAdjustments,
  type ImageAnnotation,
  type ImageComment,
  type ImageFeedback,
} from "@fashion/shared";
import { ImageViewer, type ImageRect, type ImageSize } from "./ImageViewer";
import { ImageCommentsPanel, type ImageCommentDraft } from "./ImageCommentsPanel";
import { createImageFeedbackHandoff } from "./image-feedback-handoff";
import { ImageOrientationControls } from "./ImageOrientationControls";
import { ImageAdjustmentControls } from "./ImageAdjustmentControls";
import { ImageOutpaintControls } from "./ImageOutpaintControls";
import { emptyOutpaintDraft, initialOutpaintFrame, outpaintBaseline, outpaintProblem, readOutpaintDraft, type OutpaintDraft } from "./image-outpaint";
import { WorkflowDesignProcess } from "./WorkflowDesignProcess";
import { WorkflowDialog } from "./WorkflowDialog";
import { ArtworkNameInput } from "./ArtworkNameInput";
import { artworkDisplayTitle } from "../image-display-title";
import processStyles from "./design-process.module.css";
import { imageToolEntryMode, type ImageToolEntryRequest } from "./image-tool-entry";
import type { AssetRestoreResult } from "./use-asset-restore";
import { hasOrientationChange, imageOrientationSchema, originalOrientation, type ImageOrientation } from "./image-orientation";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { MaskCanvas } from "../generation/MaskCanvas";
import { ImageBrushSize, ImageEditComposer } from "./MaskedImageEditControls";
import { ImageEditingToolbar, imageToolbarTools as tools } from "./ImageEditingToolbar";
import { ImageAspectPreview } from "./ImageAspectPreview";
import { imageAspectPresets, readAspectRun, rememberAspectRun, type ImageAspectPreset, type ImageAspectRun } from "./image-aspect";
import { ImageMarkupSurface } from "./ImageMarkupSurface";
import { ImagePointComments, useImagePointComments } from "./ImagePointComments";
import markupStyles from "./image-markup.module.css";
import type { MarkupTool } from "./use-image-markup";
import { noViewportInsets } from "./use-image-viewport";
import { useMaskedImageEdit } from "./use-masked-image-edit";
import { ImageVersionHistory } from "./ImageVersionHistory";
import { useWorkspaceDraft } from "./workspace-drafts";
import {
  executeWorkflowNode,
  fetchWorkflow,
  type WorkflowGraph,
  type WorkflowNode,
} from "./workflow-api";
import { useCanvasCommand } from "./use-canvas-command";
import { isWorkflowImageAsset } from "./workflow-graph";
import {
  imageRequest,
  imageBlob,
  saveBlob,
  ImageRequestError,
} from "./image-workspace-api";
import styles from "./image-workspace.module.css";
import { TooltipButton, WarmTooltipGroup } from "../../../components/WarmTooltip";

type Mode =
  | "view"
  | "annotate"
  | "comment"
  | "pin_comment"
  | "remove_background"
  | "erase"
  | "resize"
  | "orient"
  | "adjust"
  | "inpaint"
  | "history";
export interface ImageWorkspaceTool { mode: Mode; markupTool: MarkupTool; resizeKind: OutpaintDraft["kind"] }
export interface WorkflowAssetWorkspaceProps {
  initialTool?: ImageWorkspaceTool | undefined;
  visitedThisOpening?: boolean;
  embedded?: boolean;
  projectId: string;
  assetId: string;
  current: WorkflowNode;
  open: boolean;
  onClose: () => void;
  onGraphRefresh: (graph: WorkflowGraph, canvas?: CanvasDocumentView) => void;
  onPrepareAssistantFeedback?: (request: {
    assetId: string;
    title: string;
    revision: number;
    prompt: string;
    commentIds: readonly string[];
  }) => void | Promise<void>;
  tasks?: readonly WorkflowNode[];
  edges?: WorkflowGraph["edges"];
  candidates?: readonly WorkflowNode[];
  swatches?: readonly WorkflowNode[];
  onSelectAsset?: (id: string, tool?: ImageWorkspaceTool) => void;
  onRestoredAsset?: (result: AssetRestoreResult) => void;
  entryRequest?: ImageToolEntryRequest | undefined;
  active?: boolean;
  canEdit?: boolean;
  draftAction?: { label: string; disabled: boolean; discard: () => Promise<void> } | undefined;
}
const empty: ImageFeedback = { revision: 0, annotations: [], comments: [] };
const SUBMISSION_NOTICE_DURATION = 4_000;
const GALLERY_SELECTION_DELAY = 150;
type WorkspaceNotice = { message: string; temporary?: true };
interface ImageFeedbackDraft {
  feedback: ImageFeedback;
  comment: string;
  mode: Mode;
  point?: ImageCommentDraft["point"];
  editingComment?: string;
  selected?: string[];
  commentAnnotationIds?: string[];
}

type OutputSize = ImageSize & { axis: keyof ImageSize };
interface ImageResizeDraft {
  crop: ImageRect | null;
  cropTarget: OutputSize | null;
  resizeTarget: OutputSize | null;
  lockRatio: boolean;
}
const emptyResizeDraft: ImageResizeDraft = {
  crop: null,
  cropTarget: null,
  resizeTarget: null,
  lockRatio: true,
};
const resizeBaseline = JSON.stringify(emptyResizeDraft);

// The fitted percentage changes with every preview angle. Only this control
// needs the measurement, not the workspace that produced the preview.
function ImageZoomControls({ ref, zoom, onZoom, showHint, showMenu }: {
  ref: Ref<(percent: number) => void>;
  zoom: number | null;
  onZoom: (zoom: number | null) => void;
  showHint: boolean;
  showMenu: boolean;
}) {
  const [fitPercent, setFitPercent] = useState(100);
  useImperativeHandle(ref, () => setFitPercent, []);
  const fitted = zoom === null;
  const options = useMemo(() => [25, 50, 100, 150, 200, null].map(percent =>
    <button key={percent ?? "fit"} role="menuitemradio" aria-checked={zoom === percent}
      aria-keyshortcuts={percent === null ? "F" : undefined} onClick={() => onZoom(percent)}>
      <span>{percent === null ? "适合窗口" : `${percent}%`}</span>
      {percent === null ? <kbd aria-hidden="true">F</kbd> : null}
      {zoom === percent ? <WorkspaceIcon name="check" /> : null}
    </button>), [onZoom, zoom]);
  return <>
    {showHint && zoom !== null && zoom > fitPercent + 1 ? (
      <span className={styles.fitHint}><kbd>F</kbd>适合窗口</span>
    ) : null}
    {showMenu ? <Menu label="缩放比例" itemsRole="menu" className={styles.headerMenu}
      popupClassName={styles.zoomChoices} tooltip={fitted ? "已适合窗口" : "缩放比例 · 按 F 适合窗口"}
      trigger={<>{fitted ? <WorkspaceIcon name="expand" /> : null}<span>{Math.round(zoom ?? fitPercent)}%</span><WorkspaceIcon name="chevron" /></>}>
      {options}
    </Menu> : null}
  </>;
}

function ImageDimensionInput({ label, value, min, max, disabled, onChange }: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={text ?? value ?? ""}
        disabled={disabled}
        onChange={event => setText(event.currentTarget.value)}
        onBlur={event => {
          const next = event.currentTarget.valueAsNumber;
          if (!disabled && text !== null && Number.isFinite(next)) onChange(Math.round(next));
          setText(null);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape" && text !== null) {
            event.preventDefault();
            setText(null);
          }
        }}
      />
    </label>
  );
}

export function WorkflowAssetWorkspace(props: WorkflowAssetWorkspaceProps) {
  const scope = useDraftScope();
  return props.open ? <ImageWorkspace key={JSON.stringify([scope?.accountId, props.projectId, props.assetId])} {...props} /> : null;
}
function ImageWorkspace({
  assetId,
  current,
  projectId,
  onClose,
  onGraphRefresh,
  onPrepareAssistantFeedback,
  candidates = [],
  swatches = [],
  tasks = [],
  edges = [],
  onSelectAsset,
  onRestoredAsset,
  entryRequest,
  active = true,
  visitedThisOpening = true,
  initialTool,
  canEdit = true,
  draftAction,
}: WorkflowAssetWorkspaceProps) {
  const draftScope = useDraftScope();
  const aspectKey = draftScope ? `fashion:image-reframe:${JSON.stringify([draftScope.accountId, projectId, assetId])}` : "";
  const [aspectRun, setAspectRun] = useState<ImageAspectRun | null>(() => readAspectRun(aspectKey));
  const trackAspect = useCallback((run: ImageAspectRun | null) => {
    rememberAspectRun(aspectKey, run);
    setAspectRun(run);
  }, [aspectKey]);
  const [storedMode, setMode] = useState<Mode>(initialTool?.mode ?? "view");
  const pointComments = useImagePointComments(assetId);
  const choseTool = useRef(Boolean(initialTool));
  const mode = canEdit || ["view", "history"].includes(storedMode) ? storedMode : "view";
  const maskMode = mode === "inpaint" || mode === "erase" ? mode : null;
  const [zoom, setZoom] = useState<number | null>(100);
  const fitControl = useRef<((percent: number) => void) | null>(null);
  const reportFit = useCallback((percent: number) => fitControl.current?.(percent), []);
  const [viewportSession, setViewportSession] = useState(0);
  const [wasVisited, setWasVisited] = useState(visitedThisOpening);
  const [size, setSize] = useState<ImageSize | null>(null);
  const [feedback, setFeedback] = useState<ImageFeedback>(empty);
  const [baseline, setBaseline] = useState(JSON.stringify(empty));
  const [feedbackLoaded, setFeedbackLoaded] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackEpoch, setFeedbackEpoch] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [undo, setUndo] = useState<ImageAnnotation[][]>([]);
  const [redo, setRedo] = useState<ImageAnnotation[][]>([]);
  const [pen, setPen] = useState<{
    kind: ImageAnnotation["kind"];
    color: string;
    width: number;
    text: string;
  }>({ kind: "pen", color: "#e74c3c", width: 5, text: "" });
  const [comment, setComment] = useState("");
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [commentAnnotationIds, setCommentAnnotationIds] = useState<string[]>([]);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const [actionBusy, setBusy] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  const switchTarget = useRef<string | null>(null);
  const savingSwitch = useRef(false);
  const lastSelection = useRef(0);
  const busy = actionBusy || historyBusy || switching;
  const actionLock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<WorkspaceNotice | null>(null);
  useEffect(() => {
    if (!notice?.temporary) return;
    const timeout = window.setTimeout(() => {
      setNotice(current => current === notice ? null : current);
    }, SUBMISSION_NOTICE_DURATION);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const seenVersionsKey = draftScope
    ? `fashion:image-versions-seen:${JSON.stringify([draftScope.accountId, projectId, assetId])}`
    : "";
  const [seenVersions, setSeenVersions] = useState<ReadonlySet<string>>(() => {
    try {
      const stored: unknown = seenVersionsKey ? JSON.parse(localStorage.getItem(seenVersionsKey) ?? "[]") : [];
      return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
    } catch {
      return new Set<string>();
    }
  });
  const [processOpen, setProcessOpen] = useState(false);
  const [namingImage, setNamingImage] = useState<WorkflowNode | null>(null);
  const renameOpen = active && canEdit && namingImage !== null;
  if (namingImage && !renameOpen) setNamingImage(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const [outpaintDraft, setOutpaintDraft] = useState<OutpaintDraft>(() => ({ ...emptyOutpaintDraft, kind: initialTool?.resizeKind ?? emptyOutpaintDraft.kind }));
  const resizeKind = outpaintDraft.kind;
  const setResizeKind = useCallback((kind: OutpaintDraft["kind"]) => setOutpaintDraft(value => ({ ...value, kind })), []);
  const [orientation, setOrientation] = useState<ImageOrientation>(originalOrientation);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [adjustments, setAdjustments] = useState<ImageAdjustments>({ ...originalImageAdjustments });
  const adjustmentsDirty = hasImageAdjustments(adjustments);
  const adjustmentPersistence = usePersistentDraft({
    value: adjustments, baseline: JSON.stringify(originalImageAdjustments),
    objectKey: `image-adjustments:${assetId}`,
    restore: value => { const parsed = imageAdjustmentsSchema.safeParse(value); if (parsed.success) setAdjustments(parsed.data); },
  });
  const orientationDirty = hasOrientationChange(orientation);
  const orientationPersistence = usePersistentDraft({
    value: orientation,
    baseline: JSON.stringify(originalOrientation),
    objectKey: `image-orientation:${assetId}`,
    restore: value => {
      const parsed = imageOrientationSchema.safeParse(value);
      if (parsed.success) setOrientation(parsed.data);
    },
  });
  const [resizeDraft, setResizeDraft] = useState<ImageResizeDraft>(emptyResizeDraft);
  const resizePersistence = usePersistentDraft({
    value: resizeDraft,
    baseline: resizeBaseline,
    objectKey: `image-resize:${assetId}`,
    restore: setResizeDraft,
  });
  const [cropRatio, setCropRatio] = useState("free");
  const crop = size ? resizeDraft.crop ?? { left: 0, top: 0, ...size } : null;
  const { lockRatio } = resizeDraft;
  const cropMode = resizeKind === "crop";
  const sourceSize = cropMode ? crop : size;
  const targetKey = cropMode ? "cropTarget" : "resizeTarget";
  const customSize = resizeDraft[targetKey];
  let target: ImageSize | null = sourceSize;
  if (customSize && sourceSize) {
    const { width, height, axis } = customSize;
    target = { width, height };
    if (lockRatio) {
      const other = axis === "width" ? "height" : "width";
      target[other] = Math.round(target[axis] * sourceSize[other] / sourceSize[axis]);
    }
  }
  const setCrop = (region: ImageRect) => {
    setCropRatio("free");
    setResizeDraft(draft => ({
      ...draft,
      crop: size && region.left === 0 && region.top === 0 && region.width === size.width && region.height === size.height ? null : region,
    }));
  };
  const applyCropRatio = (ratio: number) => {
    if (!size) return;
    const width = Math.max(1, Math.floor(Math.min(size.width, size.height * ratio)));
    const height = Math.max(1, Math.min(size.height, Math.round(width / ratio)));
    setCrop({ left: Math.floor((size.width - width) / 2), top: Math.floor((size.height - height) / 2), width, height });
    setCropRatio(String(ratio));
  };
  const cropLimits = size && crop ? {
    left: size.width - crop.width,
    top: size.height - crop.height,
    width: size.width - crop.left,
    height: size.height - crop.top,
  } : null;
  const resizeDirty = Boolean(resizeDraft.crop || resizeDraft.cropTarget || resizeDraft.resizeTarget);
  const frame = outpaintDraft.frame ?? initialOutpaintFrame(size ?? { width: 768, height: 1024 });
  const setFrame = (value: typeof frame) => setOutpaintDraft(draft => ({ ...draft, frame: value }));
  const expandPrompt = outpaintDraft.prompt;
  const outpaintPersistence = usePersistentDraft({
    value: outpaintDraft, baseline: outpaintBaseline, objectKey: `image-outpaint:${assetId}`,
    restore: value => {
      const draft = readOutpaintDraft(value);
      if (draft) setOutpaintDraft(initialTool?.mode === "resize" ? { ...draft, kind: initialTool.resizeKind } : draft);
    },
  });
  const outpaintDirty = outpaintDraft.frame !== null || outpaintDraft.prompt !== emptyOutpaintDraft.prompt;
  const root = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const [insets, setInsets] = useState(noViewportInsets);
  const previousTool = useRef(mode);
  useLayoutEffect(() => {
    const previous = previousTool.current;
    previousTool.current = mode;
    if (!active || previous === mode) return;
    let selector: string | undefined;
    if (mode === "pin_comment" || mode === "erase") selector = '[aria-label="图片查看区域"]';
    else if (mode === "inpaint" && choseTool.current) selector = '[aria-label="图片工具"] button[aria-pressed="true"]:enabled';
    else if (mode === "view" && tools.some(tool => tool.mode === previous)) selector = `button[data-image-tool="${["adjust", "orient", "resize"].includes(previous) ? "more" : previous}"]`;
    if (selector) root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [mode, active]);
  const maskDescriptionId = useId();
  const brushCursor = useRef<HTMLSpanElement>(null);
  const durableCommand = useCanvasCommand(projectId, `image-command:${assetId}`);
  const maskedCommand = useCanvasCommand(projectId, `masked-image-command:${assetId}`);
  const hasPending = durableCommand.pending !== null;
  const pendingPointComments = durableCommand.pending?.type === "run_tool" && Array.isArray(durableCommand.pending.parameters.pointComments);
  const maskedPending = maskedCommand.pending?.type === "run_tool" ? maskedCommand.pending : null;
  const pendingMaskMode = maskedPending ? maskedPending.parameters.intent === "erase" ? "erase" : "inpaint" : null;
  const pendingEditLabel = pendingMaskMode === "erase" ? "擦除" : "局部修改";
  const toolLocked = busy || hasPending || Boolean(maskedPending);
  const maskedEdit = useMaskedImageEdit({ assetId, projectId, size, swatches, command: maskedCommand, locked: toolLocked, initialMarkupTool: initialTool?.markupTool });
  if (wasVisited !== visitedThisOpening) {
    setWasVisited(visitedThisOpening);
    if (visitedThisOpening) {
      // A fresh opening resets the camera while retaining the live editor and its undo history.
      setZoom(100);
      setViewportSession(value => value + 1);
      if (initialTool) {
        setMode(initialTool.mode);
        maskedEdit.markup.setTool(initialTool.markupTool);
        if (initialTool.mode === "resize") setOutpaintDraft(value => ({ ...value, kind: initialTool.resizeKind }));
      }
    }
  }
  const dirty = JSON.stringify(feedback) !== baseline || Boolean(comment || point || editingComment || commentAnnotationIds.length);
  const feedbackDraft = (value = feedback): ImageFeedbackDraft => ({ feedback: value, comment, mode, ...(point ? { point } : {}), ...(editingComment ? { editingComment } : {}), ...(selected.length ? { selected } : {}), ...(commentAnnotationIds.length ? { commentAnnotationIds } : {}) });
  const feedbackDraftBaseline = (value: ImageFeedback) => JSON.stringify({ feedback: value, comment: "", mode: "view" });
  // Omit empty optional fields so pre-marker drafts retain the same baseline.
  const feedbackPersistence = usePersistentDraft<ImageFeedbackDraft>({ value: feedbackDraft(), baseline: feedbackDraftBaseline(JSON.parse(baseline) as ImageFeedback), enabled: feedbackLoaded, objectKey: `image:${assetId}`, restore: draft => {
    setFeedback(draft.feedback);
    setComment(draft.comment);
    setPoint(draft.point ?? null);
    setEditingComment(draft.feedback.comments.some(c => c.id === draft.editingComment) ? draft.editingComment ?? null : null);
    setSelected((draft.selected ?? []).filter(id => draft.feedback.comments.some(c => c.id === id)));
    setCommentAnnotationIds((draft.commentAnnotationIds ?? []).filter(id => draft.feedback.annotations.some(a => a.id === id)));
    if (!choseTool.current && !initialTool) {
      setMode(tools.some(tool => tool.mode === draft.mode) || ["comment", "annotate", "history"].includes(draft.mode) ? draft.mode : "view");
    }
  } });
  const consumedEntryRequest = useRef<number | undefined>(undefined);
  const entryReady = (feedbackLoaded && feedbackPersistence.ready || Boolean(feedbackError))
    && orientationPersistence.ready && adjustmentPersistence.ready && outpaintPersistence.ready && resizePersistence.ready;
  const getPendingEntryCommand = durableCommand.getPending;
  const getPendingMaskedCommand = maskedCommand.getPending;
  const entryScopeKey = draftScope ? JSON.stringify([draftScope.accountId, draftScope.projectId, draftScope.editor]) : null;
  useEffect(() => {
    if (!entryRequest || entryRequest.assetId !== assetId || entryRequest.nonce === consumedEntryRequest.current) return;
    if (!active) { consumedEntryRequest.current = entryRequest.nonce; return; }
    if (!entryReady || busy) return;
    let canceled = false;
    void (async () => {
      const scope = entryScopeKey ? JSON.parse(entryScopeKey) as string[] : null;
      const [normal, masked, restore] = await Promise.all([
        getPendingEntryCommand(),
        getPendingMaskedCommand(),
        scope ? draftRepository.read(JSON.stringify([...scope, `asset-restore:${assetId}`])) : undefined,
      ]);
      if (canceled) return;
      consumedEntryRequest.current = entryRequest.nonce;
      choseTool.current = true;
      if (entryRequest.action !== "history" && (!canEdit || hasPending || normal || masked || restore)) {
        setError(null);
        setNotice({ message: !canEdit ? "当前图片仅可查看。" : "上次操作尚未确认，请先继续原操作；编辑草稿仍保留。" });
        if (canEdit && restore) setMode("history");
        else if (canEdit && normal?.type === "run_tool" && Array.isArray(normal.parameters.pointComments)) setMode("pin_comment");
        else if (canEdit && masked?.type === "run_tool") {
          setMode(masked.parameters.intent === "erase" ? "erase" : "inpaint");
        }
        return;
      }
      const next = imageToolEntryMode(entryRequest.action);
      setMode(next); setComparingOriginal(false); setError(null);
      if (entryRequest.action === "crop" || entryRequest.action === "outpaint") {
        setOutpaintDraft(value => ({ ...value, kind: entryRequest.action as "crop" | "outpaint" }));
      }
      if (next === "resize") setZoom(null);
    })().catch(() => { if (!canceled) { consumedEntryRequest.current = entryRequest.nonce; setError("暂时无法核对上次操作，请保留草稿后重新打开工具。"); } });
    return () => { canceled = true; };
  }, [entryRequest, assetId, active, entryReady, busy, canEdit, hasPending, getPendingEntryCommand, getPendingMaskedCommand, entryScopeKey]);
  useWorkspaceDraft(
    "image-workspace",
    { feedback, comment, mode, orientation, adjustments, point, editingComment, selected, commentAnnotationIds, outpaintDraft, resizeDraft, pointComments: pointComments.completed },
    dirty || orientationDirty || adjustmentsDirty || outpaintDirty || resizeDirty || Boolean(maskedPending || pointComments.completed.length || pendingPointComments),
    toolLocked,
  );
  const checkpointImage = (requireSaved = false, saved?: ImageFeedback) => Promise.all([
    feedbackPersistence.checkpoint(feedbackDraft(saved), feedbackDraftBaseline(saved ?? JSON.parse(baseline) as ImageFeedback), requireSaved),
    orientationPersistence.checkpoint(orientation, JSON.stringify(originalOrientation), requireSaved),
    adjustmentPersistence.checkpoint(adjustments, JSON.stringify(originalImageAdjustments), requireSaved),
    outpaintPersistence.checkpoint(outpaintDraft, outpaintBaseline, requireSaved),
    resizePersistence.checkpoint(resizeDraft, resizeBaseline, requireSaved),
    maskedEdit.checkpoint(requireSaved),
    pointComments.checkpoint(requireSaved),
  ]);
  const closeWorkspace = (saved?: ImageFeedback) => { void checkpointImage(false, saved).then(onClose); };
  const selectSibling = async (id: string) => {
    if (!onSelectAsset || actionBusy || historyBusy) return;
    switchTarget.current = id;
    lastSelection.current = performance.now();
    setSwitchFailed(false);
    if (savingSwitch.current || id === assetId) return;
    savingSwitch.current = true;
    setSwitching(true);
    try {
      if (canEdit) await checkpointImage(true);
      // A fast disk write can finish between two clicks. Open only the final selection.
      while (switchTarget.current && switchTarget.current !== assetId) {
        const remaining = lastSelection.current + GALLERY_SELECTION_DELAY - performance.now();
        if (remaining <= 0) break;
        await new Promise(resolve => window.setTimeout(resolve, remaining));
      }
      const target = switchTarget.current;
      if (target && target !== assetId && root.current?.checkVisibility()) {
        onSelectAsset(target, { mode, markupTool: maskedEdit.markup.tool, resizeKind });
      }
    } catch {
      setSwitchFailed(Boolean(switchTarget.current && switchTarget.current !== assetId));
    } finally {
      savingSwitch.current = false;
      setSwitching(false);
    }
  };
  const groupId = current.payload.executionId;
  const siblings = groupId
    ? candidates.filter((node) => node.type === "candidate" && node.payload.executionId === groupId)
    : [current];
  const derived = [...new Map(candidates.filter(node => node.payload.parentAssetId === assetId && typeof node.payload.assetId === "string" && node.payload.assetId !== assetId).map(node => [String(node.payload.assetId), node])).values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const sourceAssetId = candidates.find(node => node.payload.assetId === current.payload.parentAssetId)?.payload.assetId;
  const latestUnseen = derived.find(node => !seenVersions.has(String(node.payload.assetId)));
  const openVersion = useCallback((id: string, acknowledged: readonly string[]) => {
    if (!onSelectAsset) return;
    const seen = new Set([...seenVersions, ...acknowledged]);
    setSeenVersions(seen);
    if (seenVersionsKey) {
      try { localStorage.setItem(seenVersionsKey, JSON.stringify([...seen])); }
      catch { /* The current editor still remembers the acknowledgement. */ }
    }
    onSelectAsset(id);
  }, [onSelectAsset, seenVersions, seenVersionsKey]);
  const openEditResult = () => {
    if (latestUnseen) openVersion(String(latestUnseen.payload.assetId), derived.map(node => String(node.payload.assetId)));
  };
  const aspectOutputNode = aspectRun?.nodeId
    ? edges.find(edge => edge.sourceNodeId === aspectRun.nodeId && candidates.some(node => node.id === edge.targetNodeId))?.targetNodeId
    : undefined;
  const aspectOutput = aspectOutputNode ? candidates.find(node => node.id === aspectOutputNode)?.payload.assetId : undefined;
  useEffect(() => {
    if (!active || processOpen || renameOpen || !onSelectAsset || typeof aspectOutput !== "string") return;
    // Let the canvas commit the output node before opening its editor. Leaving the preview cancels the handoff.
    const frame = requestAnimationFrame(() => {
      trackAspect(null);
      openVersion(aspectOutput, [aspectOutput]);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, processOpen, renameOpen, aspectOutput, onSelectAsset, openVersion, trackAspect]);
  const title = artworkDisplayTitle(current);
  const startNameEdit = () => {
    if (active && canEdit && !busy) setNamingImage(current);
  };
  const siblingIndex = siblings.findIndex((node) => node.payload.assetId === assetId);
  const canSwipe = mode === "view" && !dirty && !orientationDirty && !adjustmentsDirty && !outpaintDirty && !resizeDirty && !toolLocked && !aspectRun && siblings.length >= 3;
  const siblingUrl = (index: number) => { const id = siblings[index]?.payload.assetId; return typeof id === "string" ? `/api/design-assets/${encodeURIComponent(id)}/content` : undefined; };
  const base = `/api/design-assets/${encodeURIComponent(assetId)}`;
  const setImageSize = useCallback((next: ImageSize) => {
    setSize((previous) => {
      if (previous?.width === next.width && previous.height === next.height)
        return previous;
      return next;
    });
  }, []);
  useEffect(() => {
    let active = true;
    void imageRequest<ImageFeedback>(`${base}/feedback`)
      .then((value) => {
        if (!active) return;
        setFeedback(value);
        setBaseline(JSON.stringify(value));
        setFeedbackError(null);
        setFeedbackLoaded(true);
      })
      .catch((cause: unknown) => {
        if (active)
          setFeedbackError(cause instanceof Error ? cause.message : "标注读取失败");
      });
    return () => {
      active = false;
    };
  }, [base, feedbackEpoch]);
  useEffect(() => {
    if (active) root.current?.querySelector<HTMLElement>('[aria-label="图片查看区域"]')?.focus({ preventScroll: true });
    else switchTarget.current = null;
  }, [active]);
  const act = async (action: () => Promise<void>) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试");
      if (cause instanceof ImageRequestError && cause.status === 409)
        setConflict(true);
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };
  const save = async () => {
    if (!canEdit) throw new Error("当前图片仅可查看，无法保存修改。");
    if (!feedbackLoaded) throw new Error("标注尚未加载，请先重试读取");
    const value = await imageRequest<ImageFeedback>(
      `${base}/feedback`,
      "PUT",
      feedback,
    );
    setFeedback(value);
    setBaseline(JSON.stringify(value));
    setConflict(false);
    await feedbackPersistence.checkpoint(feedbackDraft(value), feedbackDraftBaseline(value));
    return value;
  };
  const annotations = (next: ImageAnnotation[]) => {
    setUndo((history) => [...history.slice(-49), feedback.annotations]);
    setRedo([]);
    setFeedback((value) => ({ ...value, annotations: next }));
  };
  const changeMode = (next: Mode) => {
    if (busy) return;
    if (!["view", "history"].includes(next)) {
      if (!canEdit) return;
      if (hasPending || pendingMaskMode) {
        setNotice({ message: "上次操作尚未确认，请先继续原操作；编辑草稿仍保留。" });
        if (pendingMaskMode) setMode(pendingMaskMode);
        else if (pendingPointComments) setMode("pin_comment");
        return;
      }
    }
    choseTool.current = true;
    if (next === "inpaint") maskedEdit.markup.setTool("pen");
    setMode(next);
    setError(null);
    setComparingOriginal(false);
    if (next === "resize") setZoom(null);
  };
  const exitImageTool = () => {
    if (busy) return;
    if (mode === "pin_comment" && !pendingPointComments) pointComments.clear();
    if (mode === "erase" && !pendingMaskMode) maskedEdit.clearErase();
    setMode("view");
  };
  const submit = async (params?: Record<string, unknown>, transform = false, titleOverride?: string) => {
    if (!canEdit) throw new Error("当前图片仅可查看，无法提交修改。");
    let request = await durableCommand.getPending();
    if (params) {
      if (request || await getPendingMaskedCommand())
        throw new Error("上一次提交尚未确认，请先重试原操作");
      if (!size) throw new Error("原图尚未加载");
      const graph = await fetchWorkflow(projectId);
      const source = graph.nodes.find(
        (node) => isWorkflowImageAsset(node) && node.payload.assetId === assetId,
      );
      if (!source) throw new Error("图片来源节点不存在");
      const key = transform ? "transform_image" : "edit_design";
      const toolTitle = transform
        ? params.adjustments ? "调整图片色彩与明暗" : (params.rotate !== undefined || params.flipHorizontal !== undefined || params.flipVertical !== undefined ? "旋转与翻转图片" : "调整图片尺寸")
        : params.intent === "outpaint"
          ? "AI 扩图"
          : params.intent === "feedback"
            ? params.pointComments ? "按图上评论修改" : "按意见修改"
            : "移除背景";
      request = {
        type: "run_tool",
        mutationId: crypto.randomUUID(),
        toolKey: key,
        title: titleOverride ?? toolTitle,
        parameters: params,
        inputs: [
          { nodeId: source.id, port: "source" },
        ],
      };
    }
    if (request?.type !== "run_tool") throw new Error("没有可恢复的图片操作");
    const { parameters } = request;
    const preset = parameters.intent === "reframe"
      ? imageAspectPresets.find(item => item.width === parameters.width && item.height === parameters.height)
      : undefined;
    if (preset && !params) trackAspect({ preset, nodeId: null });
    const result = await durableCommand.execute(request).catch((cause: unknown) => {
      if (preset) trackAspect(null);
      throw cause;
    });
    if (preset) trackAspect({ preset, nodeId: result.nodeId });
    if (request.parameters.pointComments) {
      const sent = imagePointCommentsSchema.parse(request.parameters.pointComments);
      await pointComments.acknowledge(sent);
    }
    if (request.toolKey === "transform_image") {
      const operation = request.parameters;
      if (operation.rotate !== undefined || operation.flipHorizontal !== undefined || operation.flipVertical !== undefined) {
        setOrientation(originalOrientation);
        setComparingOriginal(false);
        await orientationPersistence.checkpoint(originalOrientation, JSON.stringify(originalOrientation));
      } else if (operation.adjustments) {
        setAdjustments({ ...originalImageAdjustments });
        setComparingOriginal(false);
        await adjustmentPersistence.checkpoint({ ...originalImageAdjustments }, JSON.stringify(originalImageAdjustments));
      } else {
        const next = operation.crop
          ? { ...resizeDraft, crop: null, cropTarget: null }
          : { ...resizeDraft, resizeTarget: null };
        setResizeDraft(next);
        setCropRatio("free");
        await resizePersistence.checkpoint(next, resizeBaseline);
      }
    }
    setMode("view");
    if (!preset) setNotice({ message: "任务已提交，完成后会展示新版本", temporary: true });
    onGraphRefresh(result.graph);
  };
  const submitMaskedEdit = async () => {
    if (!canEdit || (!maskMode && mode !== "view")) return;
    if (await getPendingEntryCommand()) throw new Error("上一次提交尚未确认，请先重试原操作");
    await maskedEdit.checkpoint();
    const result = await maskedEdit.submit(maskMode ?? "view");
    if (mode === "erase") maskedEdit.clearErase();
    setMode("view");
    setNotice({ message: "任务已提交，完成后会展示新版本", temporary: true });
    onGraphRefresh(result.graph);
  };
  const generationParams = () => ({
    taskType: "i2i",
    count: 1,
    width: Math.min(
      2048,
      Math.max(256, Math.round((size?.width ?? 768) / 8) * 8),
    ),
    height: Math.min(
      2048,
      Math.max(256, Math.round((size?.height ?? 1024) / 8) * 8),
    ),
  });
  const hasReviewHistory = Boolean(feedback.revision || feedback.annotations.length || feedback.comments.length || comment || point || editingComment || commentAnnotationIds.length);
  const download = async () => {
    const blob = await imageBlob(assetId);
    const format = /^image\/([a-z0-9]+)$/u.exec(blob.type)?.[1];
    const extension = format === "jpeg" ? "jpg" : format ?? "png";
    saveBlob(blob, `${title}.${extension}`);
  };
  const commentsLocked = !canEdit || toolLocked || !feedbackLoaded || !feedbackPersistence.ready;
  const pointCommentsLocked = !canEdit || toolLocked || !pointComments.ready || !size;
  const sendPointComments = async () => {
    if (pendingPointComments) return submit();
    if (pointCommentsLocked || !pointComments.completed.length) return;
    await pointComments.checkpoint();
    await submit({ ...generationParams(), intent: "feedback", prompt: "按图中编号逐条修改，保留其余设计。",
      pointComments: pointComments.completed });
  };
  const resizeLocked = toolLocked || !size || !resizePersistence.ready;
  const clearComment = () => {
    setComment(""); setPoint(null); setEditingComment(null); setCommentAnnotationIds([]);
  };
  const editComment = (id: string) => {
    if (commentsLocked || editingComment === id) return;
    const original = feedback.comments.find(c => c.id === editingComment);
    const changed = original
      ? comment !== original.text || JSON.stringify(point) !== JSON.stringify(original.point) || JSON.stringify(commentAnnotationIds) !== JSON.stringify(original.annotationIds)
      : Boolean(comment || point || commentAnnotationIds.length);
    if (changed) {
      setNotice({ message: "先添加、更新或取消当前评论，再编辑其他意见。" });
      commentInput.current?.focus();
      return;
    }
    const value = feedback.comments.find(c => c.id === id);
    if (!value) return;
    setComment(value.text); setPoint(value.point); setEditingComment(id); setCommentAnnotationIds(value.annotationIds);
    setMode("comment");
    requestAnimationFrame(() => commentInput.current?.focus());
  };
  const addComment = () => {
    if (commentsLocked || !comment.trim() || (!editingComment && feedback.comments.length >= 100)) return;
    const value: ImageComment = {
      id: editingComment ?? crypto.randomUUID(),
      text: comment.trim(),
      point,
      annotationIds: commentAnnotationIds.filter(id => feedback.annotations.some(a => a.id === id)),
    };
    setFeedback((old) => ({
      ...old,
      comments: editingComment
        ? old.comments.map((c) => (c.id === editingComment ? value : c))
        : [...old.comments, value],
    }));
    setSelected((old) => [...new Set([...old, value.id])]);
    clearComment();
  };
  const prepareAssistantFeedback = async (saved: ImageFeedback) => {
    if (!onPrepareAssistantFeedback) return;
    const comments = saved.comments.filter((value) => selected.includes(value.id));
    const handoff = createImageFeedbackHandoff({
      title,
      revision: saved.revision,
      comments,
      annotations: saved.annotations,
    });
    await onPrepareAssistantFeedback({
      assetId,
      title,
      revision: saved.revision,
      prompt: handoff.prompt,
      commentIds: handoff.commentIds,
    });
  };
  const historyOpen = mode === "history";
  const hasSiblings = siblings.length > 1;
  const fitted = zoom === null;
  useLayoutEffect(() => {
    if (!active || !root.current) return;
    const workspace = root.current;
    const measure = () => {
      const height = workspace.clientHeight;
      if (!height) return;
      let top = header.current ? header.current.offsetTop + header.current.offsetHeight : 0;
      let bottom = 0;
      const origin = workspace.getBoundingClientRect().top;
      for (const control of dock.current?.children ?? []) {
        const rect = control.getBoundingClientRect();
        if (rect.top + rect.height / 2 < origin + height / 2) top = Math.max(top, rect.bottom - origin);
        else bottom = Math.max(bottom, origin + height - rect.top);
      }
      const next = { top, bottom, right: 0, left: rail.current?.childElementCount ? rail.current.offsetLeft + rail.current.offsetWidth : 0 };
      const selected = rail.current?.querySelector<HTMLElement>('button[aria-current="true"]');
      const list = selected?.parentElement;
      if (selected && list && list.scrollHeight > list.clientHeight) {
        const item = selected.getBoundingClientRect(), bounds = list.getBoundingClientRect();
        if (item.bottom > bounds.bottom - 1) list.scrollTop += Math.ceil(item.bottom - bounds.bottom + 1);
        else if (item.top < bounds.top + 1) list.scrollTop += Math.floor(item.top - bounds.top - 1);
      }
      setInsets(old => old.top === next.top && old.bottom === next.bottom && old.left === next.left ? old : next);
    };
    const observer = new ResizeObserver(measure);
    for (const element of [workspace, header.current, dock.current, rail.current]) if (element) observer.observe(element);
    const toolbar = dock.current?.querySelector("nav");
    const movement = new MutationObserver(measure);
    if (fitted && toolbar) movement.observe(toolbar, { attributes: true, attributeFilter: ["style"] });
    measure();
    return () => { observer.disconnect(); movement.disconnect(); };
  }, [active, mode, canEdit, hasSiblings, aspectRun, fitted]);
  const removeBackground = () => void act(() => submit({ ...generationParams(), intent: "remove_background",
    prompt: "精确提取原图服装或人物主体，移除整个背景，输出透明 PNG。保留服装纹理、色彩、轮廓和主体细节。" }));
  const resizeAspect = (preset: ImageAspectPreset) => {
    if (!canEdit || toolLocked || !size) return;
    void act(async () => {
      trackAspect({ preset, nodeId: null });
      try {
        await maskedEdit.checkpoint();
        await submit({ taskType: "i2i", intent: "reframe", count: 1, width: preset.width, height: preset.height,
          prompt: `将原图重新构图为 ${preset.ratio} 画幅。保持服装的款式、比例、材质、颜色和细节，按新画幅自然安排主体与背景。` }, false, `调整画幅 ${preset.ratio}`);
      } catch (cause) {
        trackAspect(null);
        throw cause;
      }
    });
  };
  // The close action must checkpoint the most recent edit even when the
  // surrounding controls haven't changed since the drag began.
  const topbarActions = useRef({ startNameEdit, act, download, closeWorkspace });
  useLayoutEffect(() => { topbarActions.current = { startNameEdit, act, download, closeWorkspace }; });
  const topbar = useMemo(() => (
    <header ref={header} className={styles.topbar}>
      <div className={styles.nameBar} data-editing-name={renameOpen || undefined}>
        <WorkspaceIcon name="image" />
        {renameOpen ? (
          <ArtworkNameInput projectId={projectId} image={namingImage} identity={{ assetId }}
            onGraphRefresh={onGraphRefresh} onClose={() => setNamingImage(null)} returnFocusRef={nameButton} />
        ) : canEdit ? (
          <button ref={nameButton} type="button" className={styles.artworkName} data-image-artwork-name
            aria-label={`作品名：${title}`} disabled={busy} onDoubleClick={() => topbarActions.current.startNameEdit()}
            onClick={event => { if (event.detail === 0) topbarActions.current.startNameEdit(); }}>
            {title}
          </button>
        ) : <span className={styles.artworkName} data-image-artwork-name>{title}</span>}
        {size && !renameOpen ? <span className={styles.nameDimensions}>{size.width} × {size.height} px</span> : null}
        <Menu label="图片信息" tooltip align="start" className={styles.imageInfoMenu}
          trigger={<WorkspaceIcon name="chevron" />}>
          <div className={styles.currentImage}>
            <h2>{title}</h2>
            <span>{size ? `${size.width} × ${size.height}` : "正在加载原图"}</span>
            {!canEdit ? <span>仅查看</span> : null}
          </div>
          {canEdit ? <button type="button" disabled={busy} onClick={() => topbarActions.current.startNameEdit()}>重命名作品</button> : null}
          {draftAction ? <button disabled={busy || draftAction.disabled} onClick={() => void topbarActions.current.act(draftAction.discard)}>{draftAction.label}</button> : null}
        </Menu>
      </div>
      <div className={styles.topActions}>
        <ImageZoomControls ref={fitControl} zoom={zoom} onZoom={setZoom}
          showHint={mode === "view" && !aspectRun && Boolean(size)} showMenu={!aspectRun && !historyOpen} />
        <IconButton className={styles.download} label="下载图片" disabled={busy || Boolean(aspectRun)} onClick={() => void topbarActions.current.act(topbarActions.current.download)}>
          <WorkspaceIcon name="download_image" />
        </IconButton>
        <Button aria-haspopup="dialog" disabled={busy} onClick={() => setProcessOpen(true)}>
          <WorkspaceIcon name="connections" />设计过程
        </Button>
        <IconButton className={styles.closeWorkspace} disabled={busy} label="关闭图片工作区" onClick={() => topbarActions.current.closeWorkspace()}>
          <WorkspaceIcon name="close" />
        </IconButton>
      </div>
    </header>
  ), [aspectRun, assetId, busy, canEdit, draftAction, historyOpen, mode, namingImage,
    onGraphRefresh, projectId, renameOpen, size, title, zoom]);
  const resizeMethodControl = useMemo(() => mode === "resize" ? <label>调整方式
    <Select value={resizeKind} disabled={toolLocked || !outpaintPersistence.ready || !resizePersistence.ready}
      onChange={event => { setResizeKind(event.target.value as typeof resizeKind); setZoom(null); }}>
      <option value="resize">缩放尺寸</option>
      <option value="crop">裁剪</option>
      <option value="outpaint">AI 扩图</option>
    </Select>
  </label> : null, [mode, outpaintPersistence.ready, resizeKind, resizePersistence.ready, setResizeKind, toolLocked]);
  const inlineTool = mode === "orient" || mode === "adjust" || mode === "resize" || mode === "remove_background";
  const inlineControls = inlineTool ? (
    <div className={markupStyles.toolStrip} role="toolbar" aria-label="图片工具参数" data-tool={mode}>
      {mode === "orient" ? <ImageOrientationControls
        value={orientation}
        onChange={value => { setOrientation(value); if (value.rotate !== orientation.rotate) setZoom(null); }}
        size={size}
        busy={busy}
        pending={toolLocked || !orientationPersistence.ready}
        comparing={comparingOriginal}
        onCompare={setComparingOriginal}
        onSave={params => void act(() => submit(params, true))}
      /> : null}
      {mode === "adjust" ? <ImageAdjustmentControls
        value={adjustments} onChange={setAdjustments} size={size} locked={toolLocked || !adjustmentPersistence.ready}
        comparing={comparingOriginal} onCompare={setComparingOriginal}
        onSave={params => void act(() => submit(params, true))}
      /> : null}
      {mode === "remove_background" ? <>
        <span>透明背景 PNG</span>
        <button type="button" className={markupStyles.apply} aria-label="移除背景并生成新版本"
          disabled={toolLocked || !size} onClick={removeBackground}>移除背景</button>
      </> : null}
      {mode === "resize" ? (
        <>
          {resizeKind !== "outpaint" ? resizeMethodControl : null}
          {resizeKind === "outpaint" ? (
            <ImageOutpaintControls frame={frame} size={size} prompt={expandPrompt}
              methodControl={resizeMethodControl}
              locked={toolLocked || !outpaintPersistence.ready} busy={busy}
              onFrame={setFrame} onPrompt={prompt => setOutpaintDraft(value => ({ ...value, prompt }))}
              onSubmit={() => void act(async () => {
                const problem = outpaintProblem(frame, size);
                if (problem) throw new Error(problem);
                const parsed = imageOutpaintSchema.parse(frame);
                await outpaintPersistence.checkpoint(outpaintDraft, outpaintBaseline);
                await submit({ ...generationParams(), width: parsed.width, height: parsed.height,
                  intent: "outpaint", outpaint: parsed, prompt: expandPrompt.trim() || "自然扩展背景，保留原图主体" });
              })} />
          ) : (
            <>
              {cropMode ? (
                <>
                  <label>
                    裁剪比例
                    <Select
                      value={cropRatio}
                      disabled={resizeLocked}
                      onChange={(e) => {
                        const value = e.target.value;
                        setCropRatio(value);
                        if (!size || value === "free") return;
                        applyCropRatio(Number(value));
                      }}
                    >
                      <option value="free">自由比例</option>
                      <option value="1">1:1</option>
                      <option value={3 / 4}>3:4</option>
                      <option value={9 / 16}>9:16</option>
                      <option value={4 / 3}>4:3</option>
                      <option value={16 / 9}>16:9</option>
                    </Select>
                  </label>
                  <div className={markupStyles.dimensions}>
                    {(["left", "top", "width", "height"] as const).map(key => {
                      const min = key === "left" || key === "top" ? 0 : 1;
                      return (
                        <ImageDimensionInput
                          key={key}
                          label={{ left: "裁剪左边距", top: "裁剪上边距", width: "裁剪宽度", height: "裁剪高度" }[key]}
                          value={crop?.[key]}
                          min={min}
                          max={cropLimits?.[key] ?? min}
                          disabled={resizeLocked}
                          onChange={value => {
                            if (!crop || !cropLimits) return;
                            setCrop({ ...crop, [key]: Math.max(min, Math.min(cropLimits[key], value)) });
                          }}
                        />
                      );
                    })}
                  </div>
                </>
              ) : null}
              <label>
                <input
                  type="checkbox"
                  checked={lockRatio}
                  disabled={resizeLocked}
                  onChange={e => {
                    const checked = e.currentTarget.checked;
                    setResizeDraft(draft => ({
                      ...draft,
                      lockRatio: checked,
                      ...(customSize && target ? { [targetKey]: { ...target, axis: customSize.axis } } : {}),
                    }));
                  }}
                />
                锁定比例
              </label>
              <div className={markupStyles.dimensions}>
                {(["width", "height"] as const).map(key => (
                  <ImageDimensionInput
                    key={`${targetKey}:${key}`}
                    label={key === "width" ? "输出宽度" : "输出高度"}
                    min={16}
                    max={8192}
                    value={target?.[key]}
                    disabled={resizeLocked}
                    onChange={value => {
                      if (!target) return;
                      setResizeDraft(draft => ({
                        ...draft,
                        [targetKey]: { ...target, [key]: value, axis: key },
                      }));
                    }}
                  />
                ))}
              </div>
            </>
          )}
          {resizeKind !== "outpaint" ? (
            <button
              className={markupStyles.apply}
              disabled={resizeLocked}
              onClick={() =>
                void act(async () => {
                  if (!target) throw new Error("原图尚未加载");
                  const parsed = imageTransformSchema.safeParse({
                    width: target.width,
                    height: target.height,
                    ...(cropMode && crop ? { crop } : {}),
                  });
                  if (!parsed.success)
                    throw new Error(
                      parsed.error.issues[0]?.message ?? "图片尺寸不合法",
                    );
                  await submit(parsed.data, true);
                })
              }
            >
              {busy ? "正在提交…" : "保存为新版本"}
            </button>
          ) : null}
        </>
      ) : null}
      <TooltipButton className={markupStyles.stripClose} type="button" disabled={busy} aria-label="收起工具" title="收起工具"
        onClick={exitImageTool}><WorkspaceIcon name="close" /></TooltipButton>
    </div>
  ) : null;
  return (
    <WarmTooltipGroup><section
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="图片工作区"
      data-canvas-image-tool={mode === "resize" ? resizeKind : mode}
      data-image-editing={mode !== "view" || busy}
      className={styles.workspace}
      onKeyDown={(event) => {
        if (!active || processOpen || (renameOpen && event.key !== "Tab")) return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          if (!busy) {
            if (mode === "view") closeWorkspace();
            else exitImageTool();
          }
        }
        if (event.key === "Tab") {
          const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'summary[role="button"], button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
            ),
          ].filter((element) => element.checkVisibility());
          const first = buttons[0];
          const last = buttons.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
        if (
          event.target instanceof HTMLElement &&
          event.target.closest('input,textarea,select,[contenteditable="true"]')
        )
          return;
        if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.altKey && !event.metaKey && !historyOpen && !aspectRun) {
          event.preventDefault();
          setZoom(null);
          return;
        }
        if (mode === "inpaint" && !toolLocked && (event.ctrlKey || event.metaKey) && !event.altKey) {
          const key = event.key.toLowerCase();
          if (key === "z" || key === "y") {
            event.preventDefault(); event.stopPropagation();
            if (key === "y" || event.shiftKey) maskedEdit.markup.redo(); else maskedEdit.markup.undo();
          }
        }
        if (
          !aspectRun && mode === "view" &&
          (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
          const index = siblings.findIndex(
            (n) => n.payload.assetId === assetId,
          );
          const next = siblings[index + (event.key === "ArrowRight" ? 1 : -1)];
          if (next && onSelectAsset) {
            event.preventDefault();
            void selectSibling(String(next.payload.assetId));
          }
        }
      }}
    >
      {topbar}
      <div className={styles.notices}>
        {switchFailed ? <div className={styles.notice} role="alert">草稿保存失败，当前图片仍然打开。
          <button onClick={() => { if (switchTarget.current) void selectSibling(switchTarget.current); }}>重试切图</button>
          <DraftConflictNotices objectSuffix={`:${assetId}`} />
        </div> : null}
      {feedbackError ? (
        <div className={styles.notice} role="alert">
          {feedbackError}
          <button type="button" onClick={() => {
            setFeedbackError(null);
            setFeedbackEpoch(value => value + 1);
          }}>重新读取标注</button>
        </div>
      ) : null}
      {error || notice ? (
        <div className={styles.notice} role={error ? "alert" : "status"}>
          {error ?? notice?.message}
          <TooltipButton
            aria-label="关闭图片提示"
            onClick={() => {
              setError(null);
              setNotice(null);
            }}
          >
            ×
          </TooltipButton>
        </div>
      ) : null}
      {hasPending && !busy && !(mode === "pin_comment" && pendingPointComments) ? (
        <div className={styles.notice} role="status">
          <span>上一次提交尚未确认，重试将继续原操作。</span>
          {canEdit ? <button disabled={pendingPointComments && !pointComments.ready} onClick={() => void act(() => submit())}>重试原操作</button> : <span>当前只读，恢复编辑权限后可继续。</span>}
        </div>
      ) : null}
      {pendingMaskMode && !busy && !maskMode && !historyOpen ? (
        <div className={styles.notice} role="status">
          <span>上一次{pendingEditLabel}尚未确认。</span>
          {canEdit ? <button onClick={() => changeMode(pendingMaskMode)}>继续{pendingEditLabel}</button> : null}
        </div>
      ) : null}
      {!aspectRun && mode === "view" && onSelectAsset && latestUnseen ? (
        <div className={styles.notice} role="group" aria-label="图片编辑版本">
          <span>{`这张图已有 ${derived.length} 个编辑版本`}</span>
          <button disabled={busy} onClick={openEditResult} type="button">查看编辑结果</button>
        </div>
      ) : null}
      {conflict ? (
        <div className={styles.notice} role="alert">
          <span>远端标注已变化，本地草稿仍保留。</span>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const latest = await imageRequest<ImageFeedback>(
                  `${base}/feedback`,
                );
                setFeedback(latest);
                setBaseline(JSON.stringify(latest));
                setUndo([]);
                setRedo([]);
                setConflict(false);
              })
            }
          >
            载入最新并放弃本地标注
          </button>
        </div>
      ) : null}
      {!aspectRun && tasks
        .filter((task) => ["queued", "running", "failed"].includes(task.status))
        .map((task) => (
          <div key={task.id} className={styles.notice} role="status">
            <span>
              {task.title} {" "}
              {task.status === "failed"
                ? "处理失败，输入已保留"
                : task.status === "queued"
                  ? "排队中"
                  : "正在处理"}
            </span>
            {canEdit && task.status === "failed" ? (
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const graph = await executeWorkflowNode(projectId, task.id);
                    onGraphRefresh(graph);
                  })
                }
              >
                重试处理
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <div className={styles.body} data-reframing={Boolean(aspectRun)}>
        {aspectRun ? <ImageAspectPreview key={aspectRun.nodeId ?? "submitting"} run={aspectRun} projectId={projectId}
          status={tasks.find(task => task.id === aspectRun.nodeId)?.status} active={active} canEdit={canEdit} prompt={maskedEdit.prompt}
          onBack={() => trackAspect(null)} onRetry={() => resizeAspect(aspectRun.preset)} /> : null}
        <ImageViewer
          key={viewportSession}
          url={`${base}/content`}
          title={title}
          zoom={zoom}
          onZoom={setZoom}
          insets={insets}
          active={active && !processOpen && !renameOpen && !historyOpen && !aspectRun}
          onFitChange={reportFit}
          previousUrl={canSwipe ? siblingUrl(siblingIndex - 1) : undefined}
          nextUrl={canSwipe ? siblingUrl(siblingIndex + 1) : undefined}
          onNavigate={canSwipe ? (direction) => { const id = siblings[siblingIndex + direction]?.payload.assetId; if (typeof id === "string") void selectSibling(id); } : undefined}
          onSize={setImageSize}
          onLoadError={() => setSize(null)}
          orientation={mode === "orient" ? comparingOriginal ? originalOrientation : orientation : undefined}
          adjustments={mode === "adjust" ? comparingOriginal ? { ...originalImageAdjustments } : adjustments : undefined}
          previewLabel={mode === "orient" || mode === "adjust" ? comparingOriginal ? "原图" : "调整预览" : undefined}
          annotations={feedback.annotations}
          comments={feedback.comments}
          selectedCommentIds={selected}
          editingCommentId={editingComment}
          commentDraft={mode === "comment" && point ? { point, number: editingComment ? feedback.comments.findIndex(c => c.id === editingComment) + 1 : feedback.comments.length + 1 } : undefined}
          commentsLocked={mode === "pin_comment" ? pointCommentsLocked : commentsLocked}
          onSelectComment={editComment}
          mode={mode}
          pen={pen}
          annotationsLocked={commentsLocked || !size || feedback.annotations.length >= 100}
          onAnnotation={(a) => annotations([...feedback.annotations, a])}
          onPoint={value => {
            if (mode === "pin_comment") { if (!pointCommentsLocked) pointComments.place(value); }
            else if (!commentsLocked && (editingComment || feedback.comments.length < 100)) setPoint(value);
          }}
          frame={
            mode === "resize" && resizeKind === "outpaint" ? frame : undefined
          }
          onFrame={setFrame}
          geometryLocked={resizeLocked || (resizeKind === "outpaint" && (!outpaintPersistence.ready || Boolean(size && (size.width > 2048 || size.height > 2048))))}
          crop={mode === "resize" && cropMode ? crop ?? undefined : undefined}
          onCrop={setCrop}
          imageOverlay={mode === "pin_comment" && size ? (_, scale) => (
            <ImagePointComments editor={pointComments} scale={scale} locked={pointCommentsLocked} />
          ) : mode === "inpaint" && maskedEdit.markupReady ? (imageSize, scale) => (
            <ImageMarkupSurface markup={maskedEdit.markup} size={imageSize} scale={scale} locked={toolLocked} />
          ) : mode === "erase" && maskedEdit.canvasSize ? ({ width, height }, scale) => (
            <div className={styles.maskOverlay}
              onPointerDown={event => event.stopPropagation()}
              onPointerMoveCapture={event => {
                const cursor = brushCursor.current;
                if (!cursor || event.pointerType !== "mouse") return;
                const bounds = event.currentTarget.getBoundingClientRect();
                cursor.style.left = `${(event.clientX - bounds.left) / bounds.width * 100}%`;
                cursor.style.top = `${(event.clientY - bounds.top) / bounds.height * 100}%`;
              }}
              onWheel={event => { if (event.buttons & 1) event.stopPropagation(); }}>
              <MaskCanvas key={`${width}:${height}:${maskedEdit.maskEpoch}`} ref={maskedEdit.mask}
                label="涂选区域" descriptionId={maskDescriptionId} selectionTone="currentColor"
                height={height} width={width} brushRatio={maskedEdit.brushRatio} disabled={toolLocked}
                initialDraft={maskedEdit.initialDraft} onChange={maskedEdit.updateMask} />
              <span ref={brushCursor} className={styles.brushCursor} aria-hidden="true"
                style={{ width: Math.max(8, Math.min(width, height) * maskedEdit.brushRatio), borderWidth: 1 / scale }} />
            </div>
          ) : undefined}
        />
        {(!historyOpen && !aspectRun && (siblings.length > 1 || maskMode)) ? (
          <div ref={rail} className={styles.leftRail}>
            {siblings.length > 1 ? <nav className={styles.filmstrip} aria-label="本次生成结果">
              {siblings.map(node => <TooltipButton key={node.id} type="button" aria-label={`查看${artworkDisplayTitle(node)}`} title={artworkDisplayTitle(node)}
                aria-current={node.payload.assetId === assetId ? "true" : undefined}
                disabled={actionBusy || historyBusy} onClick={() => void selectSibling(String(node.payload.assetId))}>
                <img src={`/api/design-assets/${encodeURIComponent(String(node.payload.assetId))}/thumbnail`} alt="" loading="lazy" decoding="async" />
              </TooltipButton>)}
            </nav> : null}
            {maskMode ? <ImageBrushSize edit={maskedEdit} erasing={mode === "erase"}
              locked={toolLocked || (mode === "erase" ? !maskedEdit.canvasSize : !maskedEdit.markupReady)} /> : null}
          </div>
        ) : null}
        {mode === "annotate" || mode === "comment" ? (
          <aside className={styles.panel} aria-label="图片工具参数">
            <div className={styles.panelHeading}>
              <h2>{mode === "annotate" ? "画面标注" : "评审记录"}</h2>
              <div className={styles.topActions}>
                {mode === "comment" ? <button type="button" disabled={commentsLocked} onClick={() => changeMode("annotate")}>编辑画面标注</button> : null}
                <TooltipButton disabled={busy} onClick={() => setMode("view")} aria-label="收起工具">×</TooltipButton>
              </div>
            </div>
            {mode === "annotate" ? (
              <>
                <label>
                  标注工具
                  <Select
                    value={pen.kind}
                    disabled={commentsLocked}
                    onChange={(e) =>
                      setPen({
                        ...pen,
                        kind: e.target.value as ImageAnnotation["kind"],
                      })
                    }
                  >
                    <option value="pen">自由画笔</option>
                    <option value="rectangle">矩形</option>
                    <option value="arrow">箭头</option>
                    <option value="text">文字</option>
                  </Select>
                </label>
                <label>
                  颜色
                  <input
                    type="color"
                    disabled={commentsLocked}
                    value={pen.color}
                    onChange={(e) => setPen({ ...pen, color: e.target.value })}
                  />
                </label>
                <label>
                  粗细
                  <input
                    type="range"
                    disabled={commentsLocked}
                    min={1}
                    max={30}
                    value={pen.width}
                    onChange={(e) =>
                      setPen({ ...pen, width: Number(e.target.value) })
                    }
                  />
                </label>
                {pen.kind === "text" ? (
                  <label>
                    标注文字
                    <input
                      maxLength={500}
                      disabled={commentsLocked}
                      value={pen.text}
                      onChange={(e) => setPen({ ...pen, text: e.target.value })}
                      placeholder="输入后点击图片放置"
                    />
                  </label>
                ) : null}
                <div className={styles.row}>
                  <button
                    disabled={commentsLocked || !undo.length}
                    onClick={() => {
                      setRedo([...redo, feedback.annotations]);
                      setFeedback({
                        ...feedback,
                        annotations: undo.at(-1) ?? feedback.annotations,
                      });
                      setUndo(undo.slice(0, -1));
                    }}
                  >
                    撤销
                  </button>
                  <button
                    disabled={commentsLocked || !redo.length}
                    onClick={() => {
                      setUndo([...undo, feedback.annotations]);
                      setFeedback({
                        ...feedback,
                        annotations: redo.at(-1) ?? feedback.annotations,
                      });
                      setRedo(redo.slice(0, -1));
                    }}
                  >
                    重做
                  </button>
                </div>
                {feedback.annotations.map((a, i) => (
                  <div className={styles.row} key={a.id}>
                    <span>
                      标注 {i + 1} {a.text}
                    </span>
                    <button
                      aria-label={`删除标注 ${i + 1}`}
                      disabled={commentsLocked}
                      onClick={() =>
                        annotations(
                          feedback.annotations.filter((v) => v.id !== a.id),
                        )
                      }
                    >
                      删除
                    </button>
                  </div>
                ))}
                <button
                  className={styles.primary}
                  disabled={commentsLocked}
                  onClick={() =>
                    void act(async () => {
                      await save();
                      setNotice({ message: "标注已保存" });
                    })
                  }
                >
                  保存标注
                </button>
                <button onClick={() => changeMode("comment")}>
                  添加修改意见
                </button>
              </>
            ) : null}
            {mode === "comment" ? (
              <ImageCommentsPanel feedback={feedback}
                draft={{ text: comment, point, editingId: editingComment, annotationIds: commentAnnotationIds }}
                selected={selected} locked={commentsLocked} inputRef={commentInput}
                onDraft={value => {
                  if (value.text !== undefined) setComment(value.text);
                  if (value.point !== undefined) setPoint(value.point);
                  if (value.annotationIds !== undefined) setCommentAnnotationIds(value.annotationIds);
                }}
                onSelect={setSelected} onEdit={editComment} onAdd={addComment} onClear={clearComment}
                onDelete={id => {
                  setFeedback(old => ({ ...old, comments: old.comments.filter(c => c.id !== id) }));
                  setSelected(old => old.filter(value => value !== id));
                  if (editingComment === id) clearComment();
                }}
                onSave={() => void act(async () => { await save(); setNotice({ message: "评论已保存" }); })}
                onPrepareAssistant={onPrepareAssistantFeedback ? () => void act(async () => {
                  const saved = await save();
                  await prepareAssistantFeedback(saved);
                  closeWorkspace(saved);
                }) : undefined}
                onSubmit={() => void act(async () => {
                  const saved = await save();
                  await submit({ ...generationParams(), intent: "feedback", prompt: "按照选定的修改意见调整服装，保留未要求修改的内容。", feedbackRevision: saved.revision, commentIds: selected });
                })}
              />
            ) : null}
            {dirty ? (
              <small>
                有未保存的标注或评论，关闭工作区后仍会保留本次草稿。
              </small>
            ) : null}
          </aside>
        ) : null}
        <div className={styles.historyOverlay} hidden={!historyOpen}>
          <button className={styles.back} disabled={busy} onClick={() => setMode("view")}>
            返回图片
          </button>
          <ImageVersionHistory
            readOnly={!canEdit}
            open={historyOpen}
            title={title}
            assetId={assetId}
            projectId={projectId}
            onClose={() => setMode("view")}
            onGraphRefresh={onGraphRefresh}
            onRestoredAsset={onRestoredAsset}
            onBusyChange={setHistoryBusy}
          />
        </div>
      </div>
      {mode === "erase" ? <div id={maskDescriptionId} role="region" aria-label="擦除工具" className={maskedEdit.problem ? markupStyles.problem : styles.srOnly}>
        {maskedEdit.problem ?? "涂抹要擦除的物件，点击提交擦除。"}
      </div> : null}
      {mode === "inpaint" && maskedEdit.markup.marks.length >= 100 ? <div role="status" className={markupStyles.problem}>已达到 100 个标记，可用选择工具调整或移除标记。</div> : null}
      {canEdit && !historyOpen && !aspectRun ? <div ref={dock} className={markupStyles.toolDock}>
        <ImageEditingToolbar mode={mode} edit={maskedEdit} sourceReady={Boolean(size)} locked={toolLocked} busy={busy}
        commentCount={pointComments.completed.length} retryComments={pendingPointComments}
        canSendComments={!busy && pointComments.ready && (pendingPointComments || (!pointCommentsLocked && pointComments.completed.length > 0))}
        onSendComments={() => void act(sendPointComments)} onExitTool={exitImageTool}
        pending={Boolean(pendingMaskMode)} onMode={next => {
          if (next === "remove_background" && !toolLocked) removeBackground();
          else changeMode(next);
        }} onErase={() => void act(submitMaskedEdit)} onRatio={resizeAspect} />
        {inlineControls}
        {mode === "view" || mode === "inpaint" ? <ImageEditComposer edit={maskedEdit} busy={busy} locked={toolLocked}
          placeholder={mode === "view" ? "描述想要的修改" : undefined}
          pending={pendingMaskMode === "inpaint" && mode === "inpaint"} onSubmit={() => void act(submitMaskedEdit)} /> : null}
      </div> : null}
      {processOpen && active ? (
        <WorkflowDialog label="设计过程" className={processStyles.dialog} onClose={() => setProcessOpen(false)}>
          <WorkflowDesignProcess assetId={assetId} title={title} candidates={candidates} onClose={() => setProcessOpen(false)}
            onSource={onSelectAsset && typeof sourceAssetId === "string" ? () => {
              setProcessOpen(false);
              onSelectAsset(sourceAssetId);
            } : undefined}
            onReview={canEdit && hasReviewHistory ? () => { setProcessOpen(false); changeMode("comment"); } : undefined} />
        </WorkflowDialog>
      ) : null}
    </section></WarmTooltipGroup>
  );
}
