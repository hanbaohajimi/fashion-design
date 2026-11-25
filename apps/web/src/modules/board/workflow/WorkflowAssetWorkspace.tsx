"use client";
import { useDraftScope, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { draftRepository } from "../../../components/drafts/draft-repository";

import { Select } from "../../../components/ui";
/* Private images must use the authenticated content endpoint without image optimization. */
/* eslint-disable @next/next/no-img-element */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  imageAnnotationsSvg,
  imageOutpaintSchema,
  imageTransformSchema,
  hasImageAdjustments,
  imageAdjustmentsSchema,
  originalImageAdjustments,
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
import { ImageComparison } from "./ImageComparison";
import { DesignPathPanel } from "../generation/DesignPathPanel";
import { FittingRoomSourceActions } from "../../studio/fitting-room/FittingRoomSourceActions";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import { WorkflowDialog } from "./WorkflowDialog";
import panelStyles from "./canvas-panel.module.css";
import { imageToolEntryMode, type ImageToolEntryRequest } from "./image-tool-entry";
import type { AssetRestoreResult } from "./use-asset-restore";
import { hasOrientationChange, imageOrientationSchema, originalOrientation, type ImageOrientation } from "./image-orientation";
import { Button, IconButton } from "../../../components/ui";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { LegacyAssetTools } from "./LegacyAssetTools";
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

type Mode =
  | "view"
  | "annotate"
  | "comment"
  | "remove_background"
  | "erase"
  | "resize"
  | "orient"
  | "adjust"
  | "compare"
  | "inpaint"
  | "history";
export interface WorkflowAssetWorkspaceProps {
  embedded?: boolean;
  projectId: string;
  assetId: string;
  open: boolean;
  onClose: () => void;
  onGraphRefresh: (graph: WorkflowGraph) => void;
  onEnsureConversation?: () => Promise<string>;
  onPrepareAssistantFeedback?: (request: {
    assetId: string;
    title: string;
    revision: number;
    prompt: string;
    commentIds: readonly string[];
  }) => void | Promise<void>;
  tasks?: readonly WorkflowNode[];
  candidates?: readonly WorkflowNode[];
  onSelectAsset?: (id: string) => void;
  onRestoredAsset?: (result: AssetRestoreResult) => void;
  entryRequest?: ImageToolEntryRequest | undefined;
  active?: boolean;
  canEdit?: boolean;
  draftAction?: { label: string; disabled: boolean; discard: () => Promise<void> } | undefined;
}
const tools = [
  { mode: "annotate", label: "标注" },
  { mode: "comment", label: "添加评论" },
  { mode: "remove_background", label: "移除背景" },
  { mode: "erase", label: "擦除" },
  { mode: "resize", label: "调整大小" },
  { mode: "orient", label: "旋转与翻转" },
  { mode: "adjust", label: "色彩与明暗" },
  { mode: "inpaint", label: "局部重绘" },
] as const;
const empty: ImageFeedback = { revision: 0, annotations: [], comments: [] };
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
  return props.open ? <ImageWorkspace key={props.assetId} {...props} /> : null;
}
function ImageWorkspace({
  assetId,
  projectId,
  onClose,
  onGraphRefresh,
  onEnsureConversation,
  onPrepareAssistantFeedback,
  candidates = [],
  tasks = [],
  onSelectAsset,
  onRestoredAsset,
  entryRequest,
  active = true,
  canEdit = true,
  draftAction,
}: WorkflowAssetWorkspaceProps) {
  const draftScope = useDraftScope();
  const [storedMode, setMode] = useState<Mode>("view");
  const choseTool = useRef(false);
  const mode = canEdit || ["view", "compare", "history"].includes(storedMode) ? storedMode : "view";
  const [legacyTab, setLegacyTab] = useState<
    "inpaint" | "erase" | "history" | null
  >(null);
  const [zoom, setZoom] = useState<number | null>(null);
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
  const [legacyBusy, setLegacyBusy] = useState(false);
  const busy = actionBusy || legacyBusy;
  const actionLock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<"versions" | "export" | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [includeAnnotations, setIncludeAnnotations] = useState(false);
  const [outpaintDraft, setOutpaintDraft] = useState<OutpaintDraft>(emptyOutpaintDraft);
  const resizeKind = outpaintDraft.kind;
  const setResizeKind = (kind: OutpaintDraft["kind"]) => setOutpaintDraft(value => ({ ...value, kind }));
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
    restore: value => { const draft = readOutpaintDraft(value); if (draft) setOutpaintDraft(draft); },
  });
  const outpaintDirty = outpaintDraft.frame !== null || outpaintDraft.prompt !== emptyOutpaintDraft.prompt;
  const root = useRef<HTMLElement>(null);
  const menuAnchor = useRef<HTMLDivElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const versionsTrigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const durableCommand = useCanvasCommand(projectId, `image-command:${assetId}`);
  const maskedCommand = useCanvasCommand(projectId, `masked-image-command:${assetId}`);
  const hasPending = durableCommand.pending !== null;
  const maskedPending = maskedCommand.pending?.type === "run_tool" ? maskedCommand.pending : null;
  const pendingMaskMode = maskedPending ? maskedPending.parameters.intent === "erase" ? "erase" : "inpaint" : null;
  const toolLocked = busy || hasPending || Boolean(maskedPending);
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
    if (!choseTool.current) {
      setMode(tools.some(tool => tool.mode === draft.mode) || ["compare", "history"].includes(draft.mode) ? draft.mode : "view");
      if (draft.mode === "inpaint" || draft.mode === "erase" || draft.mode === "history") setLegacyTab(draft.mode);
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
        setNotice(!canEdit ? "当前图片仅可查看。" : "上次操作尚未确认，请先继续原操作；编辑草稿仍保留。");
        if (canEdit && restore) { setMode("history"); setLegacyTab("history"); }
        else if (canEdit && masked?.type === "run_tool") {
          const pendingMode = masked.parameters.intent === "erase" ? "erase" : "inpaint";
          setMode(pendingMode); setLegacyTab(pendingMode);
        }
        return;
      }
      const next = imageToolEntryMode(entryRequest.action);
      setMode(next); setMenu(null); setComparingOriginal(false); setError(null);
      if (["inpaint", "erase", "history"].includes(next)) setLegacyTab(next as "inpaint" | "erase" | "history");
      if (entryRequest.action === "crop" || entryRequest.action === "outpaint") {
        setOutpaintDraft(value => ({ ...value, kind: entryRequest.action as "crop" | "outpaint" }));
      }
      if (["orient", "adjust", "resize"].includes(next)) setZoom(null);
    })().catch(() => { if (!canceled) { consumedEntryRequest.current = entryRequest.nonce; setError("暂时无法核对上次操作，请保留草稿后重新打开工具。"); } });
    return () => { canceled = true; };
  }, [entryRequest, assetId, active, entryReady, busy, canEdit, hasPending, getPendingEntryCommand, getPendingMaskedCommand, entryScopeKey]);
  useWorkspaceDraft(
    "image-workspace",
    { feedback, comment, mode, orientation, adjustments, point, editingComment, selected, commentAnnotationIds, outpaintDraft, resizeDraft },
    dirty || orientationDirty || adjustmentsDirty || outpaintDirty || resizeDirty || Boolean(maskedPending),
    toolLocked,
  );
  const closeWorkspace = (saved?: ImageFeedback) => {
    void Promise.all([
      feedbackPersistence.checkpoint(feedbackDraft(saved), feedbackDraftBaseline(saved ?? JSON.parse(baseline) as ImageFeedback)),
      orientationPersistence.checkpoint(orientation, JSON.stringify(originalOrientation)),
      adjustmentPersistence.checkpoint(adjustments, JSON.stringify(originalImageAdjustments)),
      outpaintPersistence.checkpoint(outpaintDraft, outpaintBaseline),
      resizePersistence.checkpoint(resizeDraft, resizeBaseline),
    ]).then(onClose);
  };
  const current = candidates.find((node) => node.payload.assetId === assetId);
  const groupId = current?.payload.executionId;
  const siblings = groupId
    ? candidates.filter((node) => node.type === "candidate" && node.payload.executionId === groupId)
    : current
      ? [current]
      : [];
  const derived = [...new Map(candidates.filter(node => node.payload.parentAssetId === assetId && typeof node.payload.assetId === "string" && node.payload.assetId !== assetId).map(node => [String(node.payload.assetId), node])).values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const parent = candidates.find(node => node.payload.assetId === current?.payload.parentAssetId);
  const latestDerived = derived[0];
  const comparisonChoices = [...new Map([...derived, ...siblings, ...(parent ? [parent] : [])]
    .filter(node => typeof node.payload.assetId === "string" && node.payload.assetId !== assetId)
    .map(node => [String(node.payload.assetId), { id: String(node.payload.assetId), title: node.title }])).values()];
  const title = current?.title ?? "生成图片";
  const siblingIndex = siblings.findIndex((node) => node.payload.assetId === assetId);
  const canSwipe = mode === "view" && !dirty && !orientationDirty && !adjustmentsDirty && !outpaintDirty && !resizeDirty && !toolLocked && !menu && siblings.length >= 3;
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
    root.current
      ?.querySelector<HTMLButtonElement>("button")
      ?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuAnchor.current?.contains(event.target)) setMenu(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [menu]);
  useLayoutEffect(() => {
    if (menu) menuPanel.current?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu]);
  const closeMenu = () => { setMenu(null); menuTrigger.current?.focus({ preventScroll: true }); };
  const toggleMenu = (next: "versions" | "export", trigger: HTMLButtonElement) => {
    menuTrigger.current = trigger;
    setMenu(value => value === next ? null : next);
  };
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
    if (!["view", "compare", "history"].includes(next)) {
      if (!canEdit) return;
      if (hasPending || pendingMaskMode) {
        setNotice("上次操作尚未确认，请先继续原操作；编辑草稿仍保留。");
        if (pendingMaskMode) {
          setMode(pendingMaskMode);
          setLegacyTab(pendingMaskMode);
        }
        return;
      }
    }
    choseTool.current = true;
    setMode(next);
    setMenu(null);
    setError(null);
    setComparingOriginal(false);
    if (next === "orient" || next === "adjust" || next === "resize") setZoom(null);
    if (
      next === "inpaint" ||
      next === "erase" ||
      next === "history"
    )
      setLegacyTab(next);
  };
  const submit = async (params?: Record<string, unknown>, transform = false) => {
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
            ? "按意见修改"
            : "移除背景";
      const conversationId = await onEnsureConversation?.();
      request = {
        type: "run_tool",
        mutationId: crypto.randomUUID(),
        toolKey: key,
        title: toolTitle,
        parameters: params,
        inputs: [
          { nodeId: source.id, port: "source" },
        ],
        ...(conversationId ? { conversationId } : {}),
      };
    }
    if (request?.type !== "run_tool") throw new Error("没有可恢复的图片操作");
    const result = await durableCommand.execute(request);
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
    setNotice("任务已提交，完成后会展示新版本");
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
  const download = async (annotated = false) => {
    const blob = await imageBlob(assetId);
    if (!annotated) {
      saveBlob(
        blob,
        `${title}.${blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png"}`,
      );
      return;
    }
    const bitmap = await createImageBitmap(blob).catch(() => {
      throw new Error("原图解码失败，请重试下载标注图片。");
    });
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    try {
      if (!context) throw new Error("浏览器不支持图片合成");
      context.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    const svg = new Image();
    svg.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(imageAnnotationsSvg(feedback.annotations, canvas.width, canvas.height, feedback.comments.flatMap((c, i) => c.point ? [{ number: i + 1, point: c.point }] : [])))}`;
    await svg.decode();
    context.drawImage(svg, 0, 0);
    const result = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value ? resolve(value) : reject(new Error("标注图片导出失败")),
        "image/png",
      ),
    );
    saveBlob(result, `${title}-标注.png`);
  };
  const commentsLocked = !canEdit || toolLocked || !feedbackLoaded || !feedbackPersistence.ready;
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
      setNotice("先添加、更新或取消当前评论，再编辑其他意见。");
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
  const legacy =
    mode === "erase" ||
    mode === "inpaint" ||
    mode === "history";
  const resizeMethodControl = <label>调整方式
    <Select value={resizeKind} disabled={toolLocked || !outpaintPersistence.ready || !resizePersistence.ready}
      onChange={event => { setResizeKind(event.target.value as typeof resizeKind); setZoom(null); }}>
      <option value="resize">缩放尺寸</option>
      <option value="crop">裁剪</option>
      <option value="outpaint">AI 扩图</option>
    </Select>
  </label>;
  return (
    <section
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="图片工作区"
      data-canvas-image-tool={mode === "resize" ? resizeKind : mode}
      data-image-editing={mode !== "view" || busy}
      data-image-legacy={legacy && mode !== "history"}
      data-comparing={mode === "compare"}
      className={styles.workspace}
      onKeyDown={(event) => {
        if (sourceOpen) return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          if (menu) {
            event.preventDefault();
            closeMenu();
            return;
          }
          if (!busy) {
            if (mode === "view") closeWorkspace();
            else setMode("view");
          }
        }
        if (event.key === "Tab") {
          const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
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
          /INPUT|TEXTAREA|SELECT/u.test(event.target.tagName)
        )
          return;
        if (
          mode === "view" &&
          (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
          const index = siblings.findIndex(
            (n) => n.payload.assetId === assetId,
          );
          const next = siblings[index + (event.key === "ArrowRight" ? 1 : -1)];
          if (next && onSelectAsset) {
            event.preventDefault();
            onSelectAsset(String(next.payload.assetId));
          }
        }
      }}
    >
      <header className={styles.topbar}>
        <div className={styles.currentImage}>
          <h2 title={title}>{title}</h2>
          <div className={styles.imageFacts}>
            <span>{size ? `${size.width} × ${size.height}` : "正在加载原图"}</span>
            {!canEdit ? <span>仅查看</span> : null}
          </div>
        </div>
        <div className={styles.topActions} ref={menuAnchor}>
          <Button aria-haspopup="dialog" disabled={busy} onClick={() => {
            setMenu(null);
            setSourceOpen(true);
          }}>来源</Button>
          <Button ref={versionsTrigger} onClick={event => toggleMenu("versions", event.currentTarget)} aria-expanded={menu === "versions"} aria-controls={menu === "versions" ? menuId : undefined}>
            版本与对比<WorkspaceIcon name="chevron" />
          </Button>
          <Button onClick={event => toggleMenu("export", event.currentTarget)} aria-expanded={menu === "export"} aria-controls={menu === "export" ? menuId : undefined}>
            导出<WorkspaceIcon name="chevron" />
          </Button>
          {menu ? <div ref={menuPanel} id={menuId} className={styles.menu} role="group" aria-label={menu === "versions" ? "版本与对比选项" : "导出选项"}>
            {menu === "versions" ? <>
              <button disabled={busy} onClick={() => { closeMenu(); changeMode("history"); }}>版本历史</button>
              {comparisonChoices.length > 0 && onSelectAsset ? <button disabled={busy} onClick={() => { closeMenu(); changeMode("compare"); }}>对比图片</button> : null}
            </> : <>
              <button disabled={busy} onClick={() => void act(async () => { await download(includeAnnotations && (feedback.annotations.length > 0 || feedback.comments.some(comment => comment.point))); closeMenu(); })}><WorkspaceIcon name="download" />下载图片</button>
              {feedback.annotations.length > 0 || feedback.comments.some(comment => comment.point) ? <label className={styles.annotationOption}><input type="checkbox" checked={includeAnnotations} disabled={busy} onChange={event => setIncludeAnnotations(event.target.checked)} />包含标注</label> : null}
            </>}
            {menu === "export" && error ? <p className={styles.menuError} role="alert">{error}</p> : null}
          </div> : null}
          {draftAction ? <Button disabled={busy || draftAction.disabled} onClick={() => void act(draftAction.discard)}>{draftAction.label}</Button> : null}
          <IconButton className={styles.closeWorkspace} disabled={busy} label="关闭图片工作区" onClick={() => closeWorkspace()}>
            <WorkspaceIcon name="close" />
          </IconButton>
        </div>
      </header>
      {feedbackError ? (
        <div className={styles.notice} role="alert">
          {feedbackError}
          <button type="button" onClick={() => {
            setFeedbackError(null);
            setFeedbackEpoch(value => value + 1);
          }}>重新读取标注</button>
        </div>
      ) : null}
      {(error || notice) && !(error && menu === "export") ? (
        <div className={styles.notice} role={error ? "alert" : "status"}>
          {error ?? notice}
          <button
            aria-label="关闭图片提示"
            onClick={() => {
              setError(null);
              setNotice(null);
            }}
          >
            ×
          </button>
        </div>
      ) : null}
      {hasPending && !busy ? (
        <div className={styles.notice} role="status">
          <span>上一次提交尚未确认，重试将继续原操作。</span>
          {canEdit ? <button onClick={() => void act(() => submit())}>重试原操作</button> : <span>当前只读，恢复编辑权限后可继续。</span>}
        </div>
      ) : null}
      {pendingMaskMode && !busy && !legacy ? (
        <div className={styles.notice} role="status">
          <span>上一次局部修改尚未确认。</span>
          {canEdit ? <button onClick={() => changeMode(pendingMaskMode)}>继续局部修改</button> : null}
        </div>
      ) : null}
      {mode === "view" && onSelectAsset && (derived.length > 0 || parent) ? (
        <div className={styles.notice} role="group" aria-label="图片编辑版本">
          <span>{derived.length > 0 ? `这张图已有 ${derived.length} 个编辑版本` : "当前为编辑后的新版本"}</span>
          {latestDerived ? <button disabled={busy} onClick={() => onSelectAsset(String(latestDerived.payload.assetId))} type="button">查看编辑结果</button> : null}
          {parent ? <button disabled={busy} onClick={() => onSelectAsset(String(parent.payload.assetId))} type="button">返回来源图片</button> : null}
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
      {tasks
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
                    const graph = await executeWorkflowNode(
                      projectId,
                      task.id,
                      await onEnsureConversation?.(),
                    );
                    onGraphRefresh(graph);
                  })
                }
              >
                重试处理
              </button>
            ) : null}
          </div>
        ))}
      <div className={styles.body} data-comparing={mode === "compare"}>
        <ImageViewer
          url={`${base}/content`}
          title={title}
          zoom={zoom}
          onZoom={setZoom}
          previousUrl={canSwipe ? siblingUrl(siblingIndex - 1) : undefined}
          nextUrl={canSwipe ? siblingUrl(siblingIndex + 1) : undefined}
          onNavigate={canSwipe ? (direction) => { const id = siblings[siblingIndex + direction]?.payload.assetId; if (typeof id === "string") onSelectAsset?.(id); } : undefined}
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
          commentsLocked={commentsLocked}
          onSelectComment={editComment}
          mode={mode}
          pen={pen}
          annotationsLocked={commentsLocked || !size || feedback.annotations.length >= 100}
          onAnnotation={(a) => annotations([...feedback.annotations, a])}
          onPoint={value => { if (!commentsLocked && (editingComment || feedback.comments.length < 100)) setPoint(value); }}
          frame={
            mode === "resize" && resizeKind === "outpaint" ? frame : undefined
          }
          onFrame={setFrame}
          geometryLocked={resizeLocked || (resizeKind === "outpaint" && (!outpaintPersistence.ready || Boolean(size && (size.width > 2048 || size.height > 2048))))}
          crop={mode === "resize" && cropMode ? crop ?? undefined : undefined}
          onCrop={setCrop}
        />
        {mode !== "view" &&
        mode !== "compare" &&
        !legacy ? (
          <aside className={`${styles.panel} ${mode === "orient" || mode === "adjust" || (mode === "resize" && resizeKind === "outpaint") ? styles.orientationPanel : ""} ${(mode === "resize" && resizeKind === "outpaint") ? styles.outpaintPanel : ""}`} aria-label="图片工具参数">
            <div className={styles.panelHeading}>
              <h2>{mode === "resize" && resizeKind === "outpaint" ? "AI 扩图" : tools.find((t) => t.mode === mode)?.label}</h2>
              <button
                disabled={busy}
                onClick={() => setMode("view")}
                aria-label="收起工具"
              >
                ×
              </button>
            </div>
            {mode === "orient" ? <ImageOrientationControls
              value={orientation}
              onChange={value => { setOrientation(value); setZoom(null); }}
              size={size}
              busy={busy}
              pending={hasPending}
              comparing={comparingOriginal}
              onCompare={value => { setComparingOriginal(value); setZoom(null); }}
              onSave={params => void act(() => submit(params, true))}
            /> : null}
            {mode === "adjust" ? <ImageAdjustmentControls
              value={adjustments} onChange={setAdjustments} size={size} locked={busy || hasPending}
              comparing={comparingOriginal} onCompare={setComparingOriginal}
              onSave={params => void act(() => submit(params, true))}
            /> : null}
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
                      setNotice("标注已保存");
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
                onSave={() => void act(async () => { await save(); setNotice("评论已保存"); })}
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
            {mode === "remove_background" ? (
              <>
                <p>
                  由 AI 移除背景并输出透明
                  PNG，保留原图作为历史版本。主体细节可能变化。
                </p>
                <button
                  disabled={toolLocked || !size}
                  className={styles.primary}
                  onClick={() =>
                    void act(() =>
                      submit({
                        ...generationParams(),
                        intent: "remove_background",
                        prompt:
                          "精确提取原图服装或人物主体，移除整个背景，输出真正透明背景。尽量保留服装纹理、色彩、轮廓和所有主体细节。",
                      }),
                    )
                  }
                >
                  {busy ? "正在提交…" : "移除背景并生成新版本"}
                </button>
              </>
            ) : null}
            {mode === "resize" ? (
              <>
                {resizeKind !== "outpaint" ? resizeMethodControl : null}
                {resizeKind === "outpaint" ? (
                  <ImageOutpaintControls frame={frame} size={size} prompt={expandPrompt}
                    methodControl={resizeMethodControl}
                    locked={busy || hasPending || !outpaintPersistence.ready} busy={busy}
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
                              const ratio = Number(value);
                              const width = Math.max(1, Math.floor(Math.min(size.width, size.height * ratio)));
                              const height = Math.max(1, Math.floor(width / ratio));
                              setCrop({
                                left: Math.floor((size.width - width) / 2),
                                top: Math.floor((size.height - height) / 2),
                                width,
                                height,
                              });
                              setCropRatio(value);
                            }}
                          >
                            <option value="free">自由比例</option>
                            <option value="1">1:1</option>
                            <option value={3 / 4}>3:4</option>
                            <option value={4 / 3}>4:3</option>
                            <option value={16 / 9}>16:9</option>
                          </Select>
                        </label>
                        <div className={styles.dimensionGrid}>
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
                    <div className={styles.dimensionGrid}>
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
                    className={styles.primary}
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
            {dirty ? (
              <small>
                有未保存的标注或评论，关闭工作区后仍会保留本次草稿。
              </small>
            ) : null}
          </aside>
        ) : null}
        {legacyTab ? (
          <div className={styles.legacy} hidden={!legacy}>
            <button className={styles.back} disabled={busy} onClick={() => setMode("view")}>
              返回图片
            </button>
            <LegacyAssetTools
              readOnly={!canEdit}
              initialTab={legacyTab}
              embedded
              open
              assetId={assetId}
              projectId={projectId}
              onClose={() => setMode("view")}
              onGraphRefresh={onGraphRefresh}
              {...(onRestoredAsset ? { onRestoredAsset } : {})}
              onBusyChange={setLegacyBusy}
              maskedCommand={maskedCommand}
              {...(onEnsureConversation ? { onEnsureConversation } : {})}
            />
          </div>
        ) : null}
        {mode === "compare" ? <div className={styles.comparisonLayer}>
          <ImageComparison
            current={{ id: assetId, title }}
            choices={comparisonChoices}
            onClose={() => { setMode("view"); requestAnimationFrame(() => versionsTrigger.current?.focus()); }}
            {...(onSelectAsset ? { onOpen: onSelectAsset } : {})}
          />
        </div> : null}
      </div>
      {siblings.length > 1 && mode !== "compare" && (!legacy || mode === "history") ? (
        <div className={styles.galleryFooter}>
        <nav className={styles.filmstrip} aria-label="本次生成结果">
          {siblings.map((node) => (
            <button
              key={node.id}
              aria-label={`查看${node.title}`}
              aria-current={
                node.payload.assetId === assetId ? "true" : undefined
              }
              disabled={busy}
              onClick={() => onSelectAsset?.(String(node.payload.assetId))}
            >
              <img
                src={`/api/design-assets/${encodeURIComponent(String(node.payload.assetId))}/thumbnail`}
                alt={node.title}
              />
            </button>
          ))}
        </nav>
        </div>
      ) : null}
      <nav className={styles.toolbar} aria-label="图片工具" hidden={!canEdit || mode === "compare" || (legacy && mode !== "history")}>
        {tools.map((tool) => (
          <button
            key={tool.mode}
            disabled={busy}
            aria-pressed={mode === tool.mode}
            onClick={() => changeMode(mode === tool.mode ? "view" : tool.mode)}
          >
            <WorkspaceIcon name={tool.mode} />
            {tool.label}
          </button>
        ))}
      </nav>
      {sourceOpen && active ? (
        <WorkflowDialog label="图片来源" className={panelStyles.picker} onClose={() => setSourceOpen(false)}>
          <div className={panelStyles.frame}>
            <CanvasPanelHeader title="图片来源" closeLabel="关闭图片来源" onClose={() => setSourceOpen(false)} />
            <div className={panelStyles.body}>
              <DesignPathPanel assetId={assetId} embedded />
              <FittingRoomSourceActions projectId={projectId} source={{ kind: "asset", id: assetId }} canEdit={canEdit} />
            </div>
          </div>
        </WorkflowDialog>
      ) : null}
    </section>
  );
}
