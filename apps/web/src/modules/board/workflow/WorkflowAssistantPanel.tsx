"use client";
import { assistantCanvasEnvelopeSchema, type AssistantCanvasEnvelope, type AssistantCanvasObservation, missingReferenceMark, renumberDiscussion } from "@fashion/shared";
import { clearProjectIntake } from "../../projects/project-intake";
import { AssistantActionFeedback } from "./AssistantActionFeedback";
import { canvasActionFeedback, followsUserRequest } from "./assistant-action-feedback";
import { assistantTranscript, assistantTaskState } from "./assistant-transcript";
import { AssistantTaskMessage } from "./AssistantTaskMessage";
import messageStyles from "./assistant-message.module.css";
import type { AssistantCreationContext } from "./assistant-creation-context";

import { AssistantHeader, AssistantHistoryMenu } from "./AssistantHeader";
import { AssistantIconButton } from "./AssistantIconButton";
import { PromptEnhancementControl } from "./PromptEnhancementControl";
import { ThoughtLine } from "../../../components/ThoughtLine";
import { VoicePill } from "../../../components/VoicePill";
import { insertDictation, type DictationAnchor } from "../../../components/browser-voice";
import redesign from "./assistant-redesign.module.css";
import { AssistantMentionInput } from "./AssistantMentionInput";
import { AssistantStarters } from "./AssistantStarters";
import { AssistantDelegationsPanel } from "./AssistantDelegationsPanel";
import { executionRecoveryCopy } from "./execution-recovery-copy";
import { AssistantReferencePreview, referenceLabel, referenceTypeLabel } from "./AssistantReferencePreview";
import { Button, Notice, Skeleton, Menu, Tooltip, Dialog } from "../../../components/ui";
import { TooltipButton, WarmTooltipGroup } from "../../../components/WarmTooltip";
import { StreamingReply, useAssistantStream, assistantPhaseLabel } from "../../../components/StreamingReply";
import type { AssistantStreamEvent } from "@fashion/shared";
import prose from "../../../components/reading.module.css";
import { useConversationViewport } from "../../../components/use-conversation-viewport";
import { useDraftScope, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { useAssistantImageUploads } from "./use-assistant-image-uploads";
import { AssistantImageUploadTray } from "./AssistantImageUploadTray";
import { AssistantReferenceViewer, type ReferencePlacementActions } from "./AssistantReferenceViewer";
import { AssistantResultGallery } from "./AssistantResultGallery";
import { AssistantResultViewer } from "./AssistantResultViewer";
import { AssistantStopGeneration } from "./AssistantStopGeneration";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { resultImageNode } from "./assistant-result-data";
import { workflowExecutionResultSchema, workflowExecutionProgressSchema, type WorkflowResultImage } from "@fashion/shared";
import type { AssistantImageImportResult } from "./assistant-image-uploads";
import uploadStyles from "./assistant-image-uploads.module.css";
import { userFacingError } from "../../../components/user-facing-error";
import { useSerialPolling } from "../../use-serial-polling";
import { useAuth } from "../../auth/AuthProvider";

import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AssistantReferencePicker,
  MAX_ASSISTANT_REFERENCES,
} from "./AssistantReferencePicker";
import { DesignRequirementsDrawer } from "./DesignRequirementsDrawer";
import { mergeMessages, executionObservationKey } from "./conversation-messages";
import {
  appendDraftReferences,
  retainReferenceInstances,
  resolveDraftReferences,
  removeReferenceMentions,
  syncCanvasDraftReferences,
  type CanvasDraftSelection,
  type CanvasReferenceSelection,
  type ReferenceInstances,
} from "./discussion-references";
import ui from "./assistant-context.module.css";
import { ProposalReview } from "./ProposalReview";
import { acceptAndExecuteProposal } from "./proposal-execution";
import {
  createAgentConversation,
  cancelAssistantReply,
  fetchWorkflowConversationContext,
  listAgentConversations,
  getAgentConversation,
  listWorkflowMessages,
  sendWorkflowMessage,
  updateWorkflowConversationContext,
  MAX_AGENT_MESSAGE_LENGTH,
  type WorkflowConversationContext,
  type WorkflowConversationSummary,
  type WorkflowMessageView,
  type WorkflowContextCorrection,
} from "../agent/agent-api";
import {
  decideWorkflowProposal,
  fetchWorkflowToolCatalog,
  updateWorkflowAgentSettings,
  type WorkflowGraph,
  type WorkflowProposal,
} from "./workflow-api";
import { nodeImageUrl } from "./workflow-graph";
import styles from "./workflow-canvas.module.css";

export interface WorkflowAssistantDraftRequest {
  readonly nonce: number;
  readonly prompt: string;
  readonly nodeIds?: readonly string[];
  readonly notice?: string;
  readonly focusInput?: boolean;
  readonly onConsumed?: () => void;
}

interface Props {
  readonly graph: WorkflowGraph;
  readonly projectId: string;
  readonly focusedCreationId?: string | null;
  readonly onGraphChange: (graph: WorkflowGraph) => void;
  readonly onLocate: (nodeId: string) => void;
  readonly onVisitReference?: (nodeId: string, instances?: readonly string[]) => boolean;
  readonly onOpenResult: (nodeId: string) => void;
  readonly focusRequest?: number;
  readonly canvasSelection: CanvasDraftSelection | null;
  readonly onBeforeSend?: (ids: readonly string[], instances: ReferenceInstances) => Promise<CanvasReferenceSelection & Partial<AssistantCreationContext>>;
  readonly onBeforeEnhance?: (ids: readonly string[], instances: ReferenceInstances) => Promise<CanvasReferenceSelection>;
  readonly onExecuteCanvasAction?: ((value: AssistantCanvasEnvelope) => Promise<WorkflowMessageView>) | undefined;
  readonly onExecution?: () => void;
  readonly canUploadReferences?: boolean;
  readonly canManageAssistant?: boolean;
  readonly onPrepareImageImport?: (signal: AbortSignal) => Promise<void>;
  readonly onImageImported?: (result: AssistantImageImportResult, signal: AbortSignal) => Promise<void>;
  readonly referencePlacement?: ReferencePlacementActions;
  readonly onOpenGeneratedFiles?: () => void;
  readonly starterPrompt?: string | null;
  readonly assistantDraftRequest?: WorkflowAssistantDraftRequest | null;
}

type ConversationDraft = {
  prompt: string;
  referencedIds: readonly string[];
  adjustment: WorkflowProposal | null;
  referenceInstances?: ReferenceInstances;
  canvasReferenceIds?: readonly string[];
};
const emptyConversationDraft = JSON.stringify({ prompt: "", referencedIds: [], adjustment: null });
const emptyReferenceInstances: ReferenceInstances = {};
function conversationDraftSnapshot({ prompt, referencedIds, adjustment, referenceInstances, canvasReferenceIds }: ConversationDraft): ConversationDraft {
  const instances = retainReferenceInstances(referenceInstances ?? {}, referencedIds);
  const selectedIds = canvasReferenceIds?.filter(id => referencedIds.includes(id));
  return {
    prompt, referencedIds, adjustment,
    ...(Object.keys(instances).length ? { referenceInstances: instances } : {}),
    ...(selectedIds?.length ? { canvasReferenceIds: selectedIds } : {}),
  };
}
type LocalSubmission = { conversationId: string; clientRequestId: string; content: string; phase: "sending" | "uncertain" };
const messageDisplayKey = (conversationId: string, message: Pick<WorkflowMessageView, "role" | "clientRequestId" | "id">) =>
  message.role === "user" && message.clientRequestId ? `request:${conversationId}:${message.clientRequestId}` : message.id;

function navigateReferences(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented || event.nativeEvent.isComposing ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) ||
    !(event.target instanceof HTMLButtonElement) ||
    !event.target.hasAttribute("data-reference-preview")
  ) return;

  const previews = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-reference-preview]:enabled"));
  const index = previews.indexOf(event.target);
  if (index < 0 || previews.length < 2) return;
  event.preventDefault();
  event.stopPropagation();
  const next = event.key === "Home" ? 0
    : event.key === "End" ? previews.length - 1
    : index + (event.key === "ArrowRight" ? 1 : -1);
  previews[next]?.focus();
}

export function WorkflowAssistantPanel({
  graph,
  projectId,
  focusedCreationId,
  onGraphChange,
  onLocate,
  onVisitReference,
  starterPrompt = null,
  onOpenResult,
  focusRequest = 0,
  canvasSelection,
  onBeforeSend,
  onBeforeEnhance,
  onExecuteCanvasAction,
  onExecution,
  canUploadReferences = false,
  canManageAssistant = true,
  onPrepareImageImport,
  onImageImported,
  referencePlacement,
  onOpenGeneratedFiles,
  assistantDraftRequest = null,
}: Props) {
  const inputId = useId();
  const { session } = useAuth();
  const draftScope = useDraftScope();
  const imageInput = useRef<HTMLInputElement>(null);
  const [voiceFeedback, setVoiceFeedback] = useState<HTMLDivElement | null>(null);
  const voiceAnchor = useRef<DictationAnchor>({ value: "", start: 0, end: 0 });
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [enhancementFeedback, setEnhancementFeedback] = useState<HTMLDivElement | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [imagesDragging, setImagesDragging] = useState(false);
  const [previewReferenceId, setPreviewReferenceId] = useState<string | null>(null);
  const [resultPreview, setResultPreview] = useState<{ images: readonly WorkflowResultImage[]; compare: boolean } | null>(null);
  const draftStore = useRef(new Map<string, ConversationDraft>());
  const [conversations, setConversations] = useState<
    readonly WorkflowConversationSummary[]
  >([]);
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<readonly WorkflowMessageView[]>([]);
  const presented = useMemo(() => assistantTranscript(messages, conversationId), [messages, conversationId]);
  const streaming = useAssistantStream(conversationId);
  const receiveStream = (targetId: string, event: AssistantStreamEvent) => {
    if (activeId.current !== targetId) return;
    streaming.receive(event);
    if (event.type === "accepted") setSending(false);
    if ("turn" in event) {
      const turn = event.turn as unknown as { userMessage: WorkflowMessageView; assistantMessage: WorkflowMessageView };
      setMessages((current) => mergeMessages(current, [turn.userMessage, turn.assistantMessage]));
    }
  };
  const [localSubmission, setLocalSubmission] = useState<LocalSubmission | null>(null);
  const acknowledgedRequests = useRef(new Set<string>());
  const freshMessages = useRef(new Set<string>());
  const canvasAttempts = useRef(new Set<string>());
  const canvasFlights = useRef(new Set<string>());
  const [canvasBusy, setCanvasBusy] = useState<Record<string, boolean>>({});
  const [canvasErrors, setCanvasErrors] = useState<Record<string, string>>({});
  const canvasPackets = useRef(new Map<string, AssistantCanvasObservation>());
  const { conversationView, composerSurface, followMessages, followedConversation, newMessages, awayFromLatest, setNewMessages, stopScroll, scrollToLatest, preserveReading, viewportProps } = useConversationViewport(`${session?.user.id ?? "guest"}:${projectId}:${conversationId}`);
  const [cursor, setCursor] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const olderRequest = useRef<AbortController | null>(null);
  const messagePages = useRef(new Map<string, { messages: readonly WorkflowMessageView[]; cursor: string | null }>());
  const [conversationCursor, setConversationCursor] = useState<string | null>(null);
  const [conversationPageLoading, setConversationPageLoading] = useState(false);
  const [conversationPageError, setConversationPageError] = useState<string | null>(null);
  const conversationPageRequest = useRef<AbortController | null>(null);
  const conversationResolution = useRef<AbortController | null>(null);
  const [context, setContext] = useState<WorkflowConversationContext | null>(
    null,
  );
  const [adjustment, setAdjustment] = useState<WorkflowProposal | null>(null);
  const [executionErrors, setExecutionErrors] = useState<
    Record<string, string>
  >({});
  const [submittingProposal, setSubmittingProposal] = useState<string | null>(
    null,
  );
  const executionFlight = useRef(false);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const focusedRequest = useRef(0);
  const [agentVersion, setAgentVersion] = useState<1 | 2 | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [referencedIds, setReferencedIds] = useState<readonly string[]>([]);
  const [referenceInstances, setReferenceInstances] = useState<ReferenceInstances>({});
  const [canvasReferenceIds, setCanvasReferenceIds] = useState<readonly string[]>([]);
  const [appliedCanvasSelection, setAppliedCanvasSelection] = useState<CanvasDraftSelection | null>(null);
  const draftValue = useMemo(() => conversationDraftSnapshot({ prompt, referencedIds, adjustment, referenceInstances, canvasReferenceIds }),
    [prompt, referencedIds, adjustment, referenceInstances, canvasReferenceIds]);
  const draftInstances = draftValue.referenceInstances ?? emptyReferenceInstances;
  useEffect(() => {
    setReferenceInstances(current => Object.keys(current).every(id => referencedIds.includes(id)) ? current : retainReferenceInstances(current, referencedIds));
    setCanvasReferenceIds(current => current.every(id => referencedIds.includes(id)) ? current : current.filter(id => referencedIds.includes(id)));
  }, [referencedIds]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const sendFlight = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [contextSaving, setContextSaving] = useState(false);
  const [requirementsOpen, setRequirementsOpen] = useState(false);
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const [resultIndexOpen, setResultIndexOpen] = useState(false);
  const settingsRef = useRef<HTMLElement>(null);
  const firstResult = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (resultIndexOpen) firstResult.current?.focus({ preventScroll: true });
  }, [resultIndexOpen]);
  const closeResultIndex = () => {
    setResultIndexOpen(false);
    settingsRef.current?.focus({ preventScroll: true });
  };
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [composerError, onError] = useState<string | null>(null);
  const [conversationError, setConversationError] = useState<string | null>(
    null,
  );
  const [conversationReload, setConversationReload] = useState(0);
  const [historyTasksOpen, setHistoryTasksOpen] = useState(false);
  const accountId = session?.user.id ?? "";
  const activeId = useRef(conversationId);
  const starterPromptPending = useRef(Boolean(starterPrompt));
  const initializedMessages = useRef("");
  const messageEpoch = useRef(0);
  const contextEpoch = useRef(0);
  const requestIds = useRef(new Map<string, string>());
  useEffect(() => {
    const view = conversationView.current;
    if (!view) return;
    let visible = true;
    const update = () => view.style.setProperty("--assistant-play-state", visible && !document.hidden ? "running" : "paused");
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => { visible = Boolean(entry?.isIntersecting); update(); });
    observer?.observe(view);
    document.addEventListener("visibilitychange", update);
    update();
    return () => { observer?.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, [conversationView]);
  const pendingMessage = useMemo(
    () => messages.find((message) =>
      message.role === "assistant" &&
      message.status === "pending" &&
      message.origin !== "background_analysis" &&
      message.origin !== "execution_result"),
    [messages],
  );
  const pendingReply = Boolean(pendingMessage);
  const collaborationReadOnly = agentVersion === 1;
  const assistantReferenceNodes = useMemo(() => graph.nodes.filter(node => node.type !== "media"), [graph.nodes]);
  const draftReferences = useMemo(() => resolveDraftReferences(assistantReferenceNodes, prompt, referencedIds), [assistantReferenceNodes, prompt, referencedIds]);
  const missingReferenceIds = useMemo(
    () => referencedIds.filter(id => !assistantReferenceNodes.some(node => node.id === id)),
    [assistantReferenceNodes, referencedIds],
  );
  const discussionIds = useMemo(
    () => draftReferences.ids.length
      ? draftReferences.ids
      : (context?.focusNodeIds ?? []).filter(id => assistantReferenceNodes.some(node => node.id === id)),
    [assistantReferenceNodes, context?.focusNodeIds, draftReferences.ids],
  );
  useEffect(() => {
    draftStore.current.set(`${projectId}:${conversationId}`, draftValue);
  }, [projectId, conversationId, draftValue]);
  const hasAuthoredDraft = Boolean(prompt.trim() || adjustment ||
    referencedIds.some(id => !canvasReferenceIds.includes(id)));
  const localDraft = usePersistentDraft<ConversationDraft>({
    value: draftValue,
    baseline: emptyConversationDraft,
    objectKey: `assistant:${conversationId || "new"}`,
    enabled: !loading,
    reportStorageFailure: hasAuthoredDraft,
    restore: (draft) => {
      setPrompt(draft.prompt);
      setReferencedIds(draft.referencedIds);
      setAdjustment(draft.adjustment);
      setReferenceInstances(draft.referenceInstances ?? {});
      setCanvasReferenceIds(draft.canvasReferenceIds ?? []);
    },
  });
  const uploadEnabled = canUploadReferences && Boolean(onPrepareImageImport && onImageImported) && !collaborationReadOnly && !loading && localDraft.ready && !sending && !contextSaving;
  const uploads = useAssistantImageUploads({ accountId: session?.user.id ?? "", projectId, editor: draftScope?.editor ?? "workspace", conversationId }, {
    enabled: uploadEnabled,
    slots: MAX_ASSISTANT_REFERENCES - draftReferences.ids.length - missingReferenceIds.length,
    checkpointDraft: () => localDraft.checkpoint(draftValue, emptyConversationDraft),
    beforeImport: async signal => {
      if (!onPrepareImageImport) throw new Error("当前白板尚未准备好，请稍后继续。");
      return onPrepareImageImport(signal);
    },
    apply: async (result, signal) => {
      if (!onImageImported) throw new Error("当前白板尚未准备好，请稍后继续。");
      await onImageImported(result, signal);
    },
    reference: async (result, signal) => {
      signal.throwIfAborted();
      if (!uploadEnabled) throw new Error("当前对话暂时不可添加引用，图片已加入项目。请稍后继续添加。");
      const next = appendDraftReferences(result.graph.nodes.filter(node => node.type !== "media"), prompt, referencedIds.filter(id => graph.nodes.some(node => node.id === id && node.type !== "media")), [result.nodeId]);
      if (next.error) throw new Error(next.error);
      const shapes = result.canvas.bindings.filter(binding => binding.nodeId === result.nodeId && !binding.removed).map(binding => binding.shapeId);
      const instances = { ...draftInstances, ...(shapes.length ? { [result.nodeId]: shapes } : {}) };
      const selectedIds = canvasReferenceIds.filter(id => id !== result.nodeId);
      setReferencedIds(next.ids); setReferenceInstances(instances);
      setCanvasReferenceIds(selectedIds);
      await localDraft.checkpoint(conversationDraftSnapshot({ ...draftValue, referencedIds: next.ids, referenceInstances: instances, canvasReferenceIds: selectedIds }), emptyConversationDraft);
      signal.throwIfAborted();
      if (draftScope) {
        const saved = await draftRepository.read<ConversationDraft>(JSON.stringify([draftScope.accountId, projectId, draftScope.editor, `assistant:${conversationId || "new"}`]));
        signal.throwIfAborted();
        if (!saved?.value.referencedIds.includes(result.nodeId)) throw new Error("图片已加入项目，引用暂未保存。请核对本机草稿后继续添加。");
      }
      onError(null);
    },
  });
  const imagesPending = Boolean(session?.user.id) && !uploads.ready || uploads.items.length > 0 || Boolean(uploads.error);
  const incomingCanvasSelection = agentVersion === 2 && canvasSelection !== appliedCanvasSelection ? canvasSelection : null;
  const nextCanvasDraft = useMemo(() => incomingCanvasSelection && syncCanvasDraftReferences(
    assistantReferenceNodes,
    { prompt, referencedIds, canvasReferenceIds, instances: draftInstances },
    discussionIds,
    incomingCanvasSelection,
    uploads.items.length,
  ), [assistantReferenceNodes, canvasReferenceIds, discussionIds, draftInstances, incomingCanvasSelection, prompt, referencedIds, uploads.items.length]);
  const canvasLimitExceeded = (nextCanvasDraft?.total ?? 0) > MAX_ASSISTANT_REFERENCES;
  const canvasSelectionPending = Boolean(incomingCanvasSelection);
  useEffect(() => {
    if (!incomingCanvasSelection || !nextCanvasDraft || incomingCanvasSelection.error || incomingCanvasSelection.unresolvedCount ||
        canvasLimitExceeded || !localDraft.ready || loading || sending || contextSaving || assistantDraftRequest ||
        voiceBusy || pickerOpen || imagesPending || (conversationId && !context)) return;
    setAppliedCanvasSelection(incomingCanvasSelection);
    setPrompt(nextCanvasDraft.prompt);
    setReferencedIds(nextCanvasDraft.referencedIds);
    setCanvasReferenceIds(nextCanvasDraft.canvasReferenceIds);
    setReferenceInstances(nextCanvasDraft.instances);
  }, [assistantDraftRequest, canvasLimitExceeded, context, contextSaving, conversationId, imagesPending, incomingCanvasSelection,
    loading, localDraft.ready, nextCanvasDraft, pickerOpen, sending, voiceBusy]);
  useEffect(() => {
    const reset = () => setImagesDragging(false);
    window.addEventListener("dragend", reset); window.addEventListener("blur", reset);
    return () => { window.removeEventListener("dragend", reset); window.removeEventListener("blur", reset); };
  }, []);
  useEffect(() => {
    if (!loading && localDraft.ready && focusRequest && focusedRequest.current !== focusRequest) {
      composerInput.current?.focus({ preventScroll: true });
      focusedRequest.current = focusRequest;
    }
  }, [focusRequest, loading, localDraft.ready]);
  const addReference = useCallback(
    (id: string) => {
      if (collaborationReadOnly) {
        onError("请先打开可编辑的设计对话再引用素材。");
        return false;
      }
      if (sending || contextSaving) {
        onError("正在提交当前内容，请完成后再添加引用。");
        return false;
      }
      if (graph.nodes.some(node => node.id === id && node.type === "media")) {
        onError("视频和音频可在白板播放，但当前助手与图片生成暂不支持分析媒体内容；请回到服装秀来源查看原文件。");
        return false;
      }
      const result = appendDraftReferences(assistantReferenceNodes, prompt, referencedIds.filter(ref => !graph.nodes.some(node => node.id === ref && node.type === "media")), [id]);
      if (result.error) { onError(result.error); return false; }
      if (result.ids.length + uploads.items.length > MAX_ASSISTANT_REFERENCES) { onError("还在准备的图片也占用引用名额，请先完成或移除部分附件。"); return false; }
      setReferencedIds(result.ids);
      setCanvasReferenceIds(current => current.filter(ref => ref !== id));
      onError(null);
      composerInput.current?.focus({ preventScroll: true });
      return true;
    },
    [assistantReferenceNodes, collaborationReadOnly, contextSaving, graph.nodes, onError, prompt, referencedIds, sending, uploads.items.length],
  );
  const consumedAssistantDraft = useRef<number | null>(null);
  useEffect(() => {
    const request = assistantDraftRequest;
    if (
      !request ||
      loading ||
      !localDraft.ready ||
      consumedAssistantDraft.current === request.nonce ||
      sending ||
      contextSaving
    )
      return;
    consumedAssistantDraft.current = request.nonce;
    if (collaborationReadOnly) {
      onError("当前对话不可编辑，请先新建设计对话再整理修订意见。");
      request.onConsumed?.();
      return;
    }
    const references = appendDraftReferences(
      graph.nodes,
      prompt,
      referencedIds,
      request.nodeIds ?? [],
    );
    if (references.error) {
      onError(references.error);
      request.onConsumed?.();
      return;
    }
    const nextPrompt = prompt.trim()
      ? `${prompt.trim()}\n\n${request.prompt.trim()}`
      : request.prompt.trim();
    if (!nextPrompt) {
      onError("修订意见为空，请先选择至少一条图片意见。");
      request.onConsumed?.();
      return;
    }
    if (nextPrompt.length > MAX_AGENT_MESSAGE_LENGTH) {
      onError("当前对话草稿已接近输入上限，请先精简原有内容，再整理修订意见。");
      request.onConsumed?.();
      return;
    }
    const nextInstances = retainReferenceInstances(draftInstances, references.ids);
    const nextCanvasIds = canvasReferenceIds.filter(id => !request.nodeIds?.includes(id));
    setPrompt(nextPrompt);
    setReferencedIds(references.ids);
    setReferenceInstances(nextInstances);
    setCanvasReferenceIds(nextCanvasIds);
    setDraftNotice(request.notice ?? "已保存图片意见并准备修订计划；核对后再发送给设计助手。");
    void localDraft
      .checkpoint(
        conversationDraftSnapshot({ ...draftValue, prompt: nextPrompt, referencedIds: references.ids, referenceInstances: nextInstances, canvasReferenceIds: nextCanvasIds }),
        emptyConversationDraft,
      )
      .catch(() => setDraftNotice("修订计划已准备，但本机暂存失败；请在离开前核对草稿。"));
    onError(null);
    if (request.focusInput !== false)
      requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
    request.onConsumed?.();
  }, [
    assistantDraftRequest,
    canvasReferenceIds,
    collaborationReadOnly,
    contextSaving,
    draftInstances,
    draftValue,
    graph.nodes,
    loading,
    localDraft,
    onError,
    prompt,
    referencedIds,
    sending,
  ]);
  useEffect(() => {
    activeId.current = conversationId;
  }, [conversationId]);
  useEffect(() => {
    let active = true;
    void fetchWorkflowToolCatalog(projectId)
      .then((catalog) => {
        if (active) setAgentVersion(catalog.agentVersion);
      })
      .catch(() => { if (active) setAgentVersion(2); });
    return () => {
      active = false;
    };
  }, [projectId]);

  const activateConversation = useCallback(
    (id: string) => {
      if (id && activeId.current === id && initializedMessages.current === id) {
        setLoading(false);
        setConversationError(null);
        return;
      }
      const draft = draftStore.current.get(`${projectId}:${id}`);
      const cached = messagePages.current.get(id);
      const seedStarter = Boolean(
        starterPromptPending.current &&
          starterPrompt &&
          !draft &&
          !(cached?.messages.length),
      );
      starterPromptPending.current = false;
      conversationResolution.current?.abort();
      olderRequest.current?.abort();
      olderRequest.current = null;
      messageEpoch.current++;
      setNewMessages(false);
      initializedMessages.current = cached ? id : "";
      contextEpoch.current += 1;
      activeId.current = id;
      const url = new URL(window.location.href);
      if (id && url.searchParams.has("conversationId") && url.searchParams.get("conversationId") !== id) {
        url.searchParams.set("conversationId", id);
        window.history.replaceState(window.history.state, "", url);
      }
      freshMessages.current.clear();
      setConversationId(id);
      setMessages(cached?.messages ?? []);
      setCursor(cached?.cursor ?? null);
      setOlderLoading(false);
      setOlderError(null);
      setContext(null);
      setAdjustment(draft?.adjustment ?? null);
      setContextError(null);
      setReferencedIds(draft?.referencedIds ?? []);
      setReferenceInstances(draft?.referenceInstances ?? {});
      setCanvasReferenceIds(draft?.canvasReferenceIds ?? []);
      setAppliedCanvasSelection(null);
      setPrompt(draft?.prompt ?? (seedStarter ? starterPrompt ?? "" : ""));
      setDraftNotice(
        seedStarter
          ? "已填入待发送的内容，可以先修改。"
          : draft &&
          (draft.prompt || draft.referencedIds.length || draft.adjustment)
          ? "已恢复此对话的未发送草稿，请核对后发送。草稿保留在本机。"
          : null,
      );
      setPickerOpen(false);
      setConversationError(null);
      setRequirementsOpen(false);
      setHistoryTasksOpen(false);
      setResultIndexOpen(false);
      setPreviewReferenceId(null);
      setResultPreview(null);
      setCorrectionError(null);
      onError(null);
      setLoading(Boolean(id) && !cached);
    },
    [projectId, setNewMessages, starterPrompt],
  );

  useEffect(() => {
    const activate = (event: Event) => {
      const id = (event as CustomEvent<{ id: string }>).detail?.id;
      if (!id) return;
      conversationResolution.current?.abort();
      const controller = new AbortController();
      conversationResolution.current = controller;
      void getAgentConversation(projectId, id, controller.signal).then(item => {
        if (controller.signal.aborted) return;
        setConversations(current => current.some(entry => entry.id === item.id) ? current.map(entry => entry.id === item.id ? item : entry) : [item, ...current]);
        activateConversation(item.id);
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) onError(userFacingError(error, "这段对话读取失败，请从历史对话重新选择。"));
      });
    };
    window.addEventListener("fashion-workflow:conversation", activate);
    return () =>
      window.removeEventListener("fashion-workflow:conversation", activate);
  }, [activateConversation, onError, projectId]);

  useEffect(() => {
    const controller = new AbortController();
    conversationResolution.current?.abort();
    conversationResolution.current = controller;
    conversationPageRequest.current?.abort();
    conversationPageRequest.current = null;
    setConversationPageLoading(false);
    setConversationPageError(null);
    setConversationError(null);
    setLoading(true);
    void listAgentConversations(projectId, undefined, controller.signal)
      .then(async (page) => {
        if (controller.signal.aborted) return;
        setConversations(page.items);
        setConversationCursor(page.nextCursor);
        const linkedId = new URLSearchParams(window.location.search).get("conversationId");
        const target = linkedId ? page.items.find(item => item.id === linkedId) ?? await getAgentConversation(projectId, linkedId, controller.signal)
          : page.items[0];
        if (controller.signal.aborted) return;
        if (target && !page.items.some(item => item.id === target.id)) setConversations(current => [target, ...current]);
        activateConversation(target?.id ?? "");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setConversationError(
            userFacingError(error, "历史对话读取失败，请重试。"),
          );
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      conversationPageRequest.current?.abort();
    };
  }, [activateConversation, projectId, conversationReload]);

  const loadConversations = useCallback(async () => {
    if (!conversationCursor || conversationPageRequest.current) return;
    const requestedCursor = conversationCursor;
    const controller = new AbortController();
    conversationPageRequest.current = controller;
    setConversationPageLoading(true);
    setConversationPageError(null);
    try {
      const page = await listAgentConversations(projectId, requestedCursor, controller.signal);
      if (controller.signal.aborted) return;
      setConversations(current => {
        const seen = new Set(current.map(item => item.id));
        const added = page.items.filter(item => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        });
        return [...current, ...added];
      });
      setConversationCursor(page.nextCursor === requestedCursor ? null : page.nextCursor);
    } catch (error) {
      if (!controller.signal.aborted) setConversationPageError(userFacingError(error, "较早对话读取失败，请重试。"));
    } finally {
      if (conversationPageRequest.current === controller) {
        conversationPageRequest.current = null;
        setConversationPageLoading(false);
      }
    }
  }, [conversationCursor, projectId]);

  useEffect(() => () => {
    conversationResolution.current?.abort();
    olderRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (!conversationId || loading || initializedMessages.current !== conversationId) return;
    messagePages.current.delete(conversationId);
    messagePages.current.set(conversationId, { messages, cursor });
    const oldest = messagePages.current.keys().next().value;
    if (messagePages.current.size > 8 && oldest) messagePages.current.delete(oldest);
  }, [conversationId, cursor, loading, messages]);

  const loadOlderMessages = async () => {
    if (!cursor || olderRequest.current) return;
    const targetId = conversationId;
    const epoch = messageEpoch.current;
    const requestedCursor = cursor;
    const controller = new AbortController();
    olderRequest.current = controller;
    preserveReading();
    setOlderLoading(true);
    setOlderError(null);
    const current = () => !controller.signal.aborted && activeId.current === targetId && messageEpoch.current === epoch;
    try {
      const page = await listWorkflowMessages(targetId, requestedCursor, controller.signal);
      if (!current()) return;
      setMessages(messages => mergeMessages(messages, page.items, true));
      setCursor(page.nextCursor === requestedCursor ? null : page.nextCursor);
    } catch (error) {
      if (current()) setOlderError(userFacingError(error, "较早消息读取失败，请重试。"));
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null;
        if (current()) setOlderLoading(false);
      }
    }
  };

  const refreshContext = useCallback(async () => {
    if (!conversationId) return;
    const epoch = contextEpoch.current;
    const result = await fetchWorkflowConversationContext(conversationId);
    if (activeId.current === conversationId && contextEpoch.current === epoch) {
      setContext(result);
      setContextError(null);
    }
  }, [conversationId]);

  useEffect(() => {
    let disposed = false;
    if (!conversationId) return;
    const epoch = ++contextEpoch.current;
    void fetchWorkflowConversationContext(conversationId)
      .then((result) => {
        if (!disposed && contextEpoch.current === epoch) {
          setContext(result);
          setContextError(null);
        }
      })
      .catch((error: unknown) => {
        if (!disposed && contextEpoch.current === epoch)
          setContextError(
            error instanceof Error ? error.message : "上下文读取失败",
          );
      });
    return () => {
      disposed = true;
    };
  }, [conversationId, graph.revision]);

  useEffect(() => {
    if (!context?.visualCoverage?.pending || contextSaving) return;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void refreshContext()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [context?.visualCoverage?.pending, contextSaving, refreshContext]);

  const messageSync = useSerialPolling(
    conversationId ?? "",
    Boolean(conversationId),
    2500,
    async (signal) => {
      if (!conversationId) return;
      try {
        const page = await listWorkflowMessages(
          conversationId,
          undefined,
          signal,
        );
        signal.throwIfAborted();
        for (const message of page.items) if (message.role === "user" && message.clientRequestId) acknowledgedRequests.current.add(message.clientRequestId);
        const initialized = initializedMessages.current === conversationId;
        setMessages((current) => {
          if (initialized) {
            const known = new Set(current.map((message) => message.id));
            for (const message of page.items) if (!known.has(message.id)) freshMessages.current.add(message.id);
          }
          return mergeMessages(current, page.items);
        });
        if (initializedMessages.current !== conversationId) {
          initializedMessages.current = conversationId;
          setCursor(page.nextCursor);
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
  );

  useEffect(() => {
    const latestContext = messages.findLast(
      (message) => message.role === "assistant" && message.context,
    )?.context;
    if (latestContext && !pendingReply)
      void refreshContext().catch(() => undefined);
  }, [messages, pendingReply, refreshContext]);

  const latestRow = presented.rows.at(-1);
  const latestMessage = latestRow?.kind === "message" ? latestRow.message : latestRow?.task.messages[0];
  const latestMessageKey = useMemo(
    () => latestMessage ? JSON.stringify([latestMessage.id, latestMessage.status, latestMessage.content]) : "",
    [latestMessage],
  );
  const proposalResults = useMemo(() => new Map(presented.rows.map(row => row.kind === "message"
    ? [row.message.id, executionObservationKey(row.message)]
    : [row.task.id, `${row.task.executionId ?? row.task.activity?.runId}:${["preparing", "queued", "running", "processing"].includes(assistantTaskState(row.task)) ? "active" : assistantTaskState(row.task)}:${row.task.result?.images.map(image => image.assetId).join(",") ?? ""}`])), [presented]);
  const latestSeen = useRef({ conversationId: "", key: "", results: new Map<string, string>() });
  useEffect(() => {
    const key = `${latestMessageKey}:${localSubmission?.clientRequestId ?? ""}`;
    const previous = latestSeen.current;
    // Newly loaded historical proposals establish a baseline, just like old text.
    const resultChanged = [...proposalResults].some(([id, value]) => previous.results.has(id) && previous.results.get(id) !== value);
    const changed = previous.conversationId === conversationId && Boolean(previous.key) && (previous.key !== key || resultChanged);
    latestSeen.current = { conversationId, key: latestMessageKey ? key : "", results: proposalResults };
    if (followMessages.current && conversationView.current) {
      if (followedConversation.current !== conversationId) {
        stopScroll();
        scrollToLatest(conversationView.current, true);
        if (messages.length) followedConversation.current = conversationId;
      } else scrollToLatest(conversationView.current);
    }
    else if (changed) setNewMessages(true);
  }, [latestMessageKey, messages.length, pendingReply, proposalResults, localSubmission, scrollToLatest, conversationId, stopScroll, conversationView, followMessages, followedConversation, setNewMessages]);

  const createConversation = useCallback(async (draft?: ConversationDraft) => {
    const created = await createAgentConversation(projectId);
    setConversations((current) => [created, ...current]);
    activateConversation(created.id);
    if (draft) {
      setPrompt(draft.prompt);
      setReferencedIds(draft.referencedIds);
      setReferenceInstances(draft.referenceInstances ?? emptyReferenceInstances);
      setCanvasReferenceIds(draft.canvasReferenceIds ?? []);
      setAppliedCanvasSelection(canvasSelection);
      setAdjustment(draft.adjustment);
      draftStore.current.delete(`${projectId}:`);
    }
    return created.id;
  }, [activateConversation, canvasSelection, projectId]);

  const reloadContextAfterTurn = (targetId: string) => {
    const epoch = ++contextEpoch.current;
    setContext(null);
    setContextError(null);
    void fetchWorkflowConversationContext(targetId)
      .then((value) => {
        if (activeId.current === targetId && contextEpoch.current === epoch) {
          setContext(value);
          setContextError(null);
        }
      })
      .catch((error: unknown) => {
        if (activeId.current === targetId && contextEpoch.current === epoch)
          setContextError(
            error instanceof Error
              ? error.message
              : "讨论对象读取失败，请重新读取",
          );
      });
  };

  const stopReply = async () => {
    if (stopping || !pendingMessage || !conversationId) return;
    const requestId = messages.find(message => message.id === pendingMessage.replyToId)?.clientRequestId ?? localSubmission?.clientRequestId;
    if (!requestId) return;
    setStopping(true);
    try {
      const result = await cancelAssistantReply(conversationId, requestId);
      if (result.status === "canceled") {
        streaming.stop(pendingMessage.id);
        setMessages(current => current.map(message => message.id === pendingMessage.id ? { ...message, status: "canceled", content: streaming.drafts[pendingMessage.id]?.text ?? message.content } : message));
      }
      messageSync.retry();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "停止结果尚未确认"); messageSync.retry(); }
    finally { setStopping(false); }
  };

  const send = async () => {
    const content = prompt.trim();
    if (
      !content || content.includes(missingReferenceMark) ||
      voiceBusy ||
      enhancing ||
      sendFlight.current ||
      sending ||
      canvasSelectionPending ||
      imagesPending ||
      uploads.queue.snapshot().items.length > 0 || Boolean(uploads.queue.snapshot().error) ||
      !localDraft.ready ||
      loading ||
      contextSaving ||
      collaborationReadOnly ||
      pendingReply ||
      conversationError ||
      missingReferenceIds.length ||
      staleAdjustment ||
      (conversationId && !context)
    )
      return;
    if (content.length > MAX_AGENT_MESSAGE_LENGTH) {
      onError(`设计需求最多 ${MAX_AGENT_MESSAGE_LENGTH} 个字符`);
      return;
    }
    const references = resolveDraftReferences(
      assistantReferenceNodes,
      content,
      referencedIds,
    );
    let refs = references.ids;
    const referenceError = references.error;
    if (referenceError) {
      onError(referenceError);
      return;
    }
    if (refs.length > MAX_ASSISTANT_REFERENCES) {
      onError("每次最多引用 16 项，请移除部分引用。");
      return;
    }
    followMessages.current = true;
    setNewMessages(false);
    sendFlight.current = true;
    setSending(true);
    // Reuse only an identical request payload below. The same words can refer
    // to a different garment, focus, or proposal on the next send.
    const proposedRequestId = crypto.randomUUID();
    let attemptedRequestId = proposedRequestId;
    setLocalSubmission({ conversationId, clientRequestId: proposedRequestId, content, phase: "sending" });
    onError(null);
    try {
      const prepared = await onBeforeSend?.(refs, draftInstances);
      if (activeId.current !== conversationId) throw new Error("会话已切换，尚未发送当前内容。");
      const focusCreationId = prepared && "focusCreationId" in prepared ? prepared.focusCreationId : focusedCreationId;
      const focusCreationRevision = prepared?.focusCreationRevision;
      if (prepared && JSON.stringify(prepared.nodeIds) !== JSON.stringify(refs)) {
        // A consumed canvas material can fork when edited. Surface its new
        // identity before sending, instead of silently changing the preview.
        setReferencedIds(prepared.nodeIds);
        setReferenceInstances(prepared.instances);
        setCanvasReferenceIds(current => current.filter(id => prepared.nodeIds.includes(id)));
        setPrompt(current => renumberDiscussion(removeReferenceMentions(current, assistantReferenceNodes, refs.filter(id => !prepared.nodeIds.includes(id))), refs, prepared.nodeIds));
        setLocalSubmission(null);
        onError("引用素材已更新，预览已同步。请核对后再次发送。");
        return;
      }
      refs = prepared?.nodeIds ?? refs;
      if (refs.length > MAX_ASSISTANT_REFERENCES)
        throw new Error("素材副本变更后超过 16 项，请重新核对引用再发送。");
      const submittedDraft = draftValue;
      const acknowledgeDraft = await localDraft.captureAcknowledgement(submittedDraft);
      const targetId = conversationId || (await createConversation(submittedDraft));
      const focus = refs.length ? refs : (context?.focusNodeIds ?? []).filter(id => graph.nodes.some(node => node.id === id && node.type !== "media"));
      const key = JSON.stringify({
        targetId,
        content,
        refs,
        focus,
        focusCreationId,
        focusCreationRevision,
        canvas: prepared?.canvasObservation ? { clientId: prepared.canvasObservation.clientId, selectedIds: prepared.canvasObservation.selectedIds } : null,
        proposalId: adjustment?.id,
      });
      const requestId = requestIds.current.get(key) ?? proposedRequestId;
      const canvasObservation = canvasPackets.current.get(requestId) ?? prepared?.canvasObservation;
      if (canvasObservation) canvasPackets.current.set(requestId, canvasObservation);
      attemptedRequestId = requestId;
      requestIds.current.set(key, requestId);
      setLocalSubmission({ conversationId: targetId, clientRequestId: requestId, content, phase: "sending" });
      let draftAcceptance: Promise<void> | null = null;
      const acceptDraft = () => {
        if (draftAcceptance) return draftAcceptance;
        if (starterPrompt) {
          try { clearProjectIntake(window.sessionStorage, projectId); }
          catch { /* The server has already accepted the message. */ }
        }
        if (JSON.stringify(draftStore.current.get(`${projectId}:${targetId}`)) === JSON.stringify(submittedDraft))
          draftStore.current.delete(`${projectId}:${targetId}`);
        if (activeId.current === targetId) {
          setPrompt(current => current === prompt ? "" : current);
          setAdjustment(current => current?.id === adjustment?.id ? null : current);
          setReferencedIds(current => JSON.stringify(current) === JSON.stringify(referencedIds) ? [] : current);
          setDraftNotice(null);
        }
        draftAcceptance = acknowledgeDraft();
        return draftAcceptance;
      };
      const turn = await sendWorkflowMessage(targetId, {
        clientRequestId: requestId,
        content,
        referencedNodeIds: refs,
        focusNodeIds: focus,
        ...(focusCreationId ? { focusCreationId, ...(focusCreationRevision !== undefined ? { focusCreationRevision } : {}) } : {}),
        ...(canvasObservation ? { canvasObservation } : {}),
        ...(adjustment ? { respondingToProposalId: adjustment.id } : {}),
      }, (event) => { receiveStream(targetId, event); if ("turn" in event) void acceptDraft(); }, streaming.signalFor(targetId));
      await acceptDraft();
      if (turn.assistantMessage.context?.executionReceipt) onExecution?.();
      requestIds.current.delete(key);
      canvasPackets.current.delete(requestId);
      acknowledgedRequests.current.add(requestId);
      if (activeId.current !== targetId) return;
      freshMessages.current.add(turn.userMessage.id);
      freshMessages.current.add(turn.assistantMessage.id);
      setMessages((current) =>
        mergeMessages(
          current.map((message) =>
            adjustment && message.proposal?.id === adjustment.id
              ? {
                  ...message,
                  proposal: { ...message.proposal, status: "superseded" },
                }
              : message,
          ),
          [turn.userMessage, turn.assistantMessage],
        ),
      );
      reloadContextAfterTurn(targetId);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setLocalSubmission((current) => current ? { ...current, phase: "uncertain" } : current);
      if (!acknowledgedRequests.current.has(attemptedRequestId)) onError(error instanceof Error ? error.message : "发送结果尚未确认，请重试");
    } finally {
      sendFlight.current = false;
      setSending(false);
    }
  };

  const updateContext = async (change: WorkflowContextCorrection) => {
    if (!context || !conversationId || collaborationReadOnly || contextSaving)
      return false;
    const epoch = ++contextEpoch.current;
    setContextSaving(true);
    setCorrectionError(null);
    try {
      const result = await updateWorkflowConversationContext(conversationId, {
        baseRevision: context.revision,
        ...(context.summaryRevision !== undefined
          ? { summaryRevision: context.summaryRevision }
          : {}),
        mutationId: crypto.randomUUID(),
        ...change,
      });
      if (activeId.current !== conversationId || contextEpoch.current !== epoch)
        return false;
      setContext(result);
      setContextError(null);
      return true;
    } catch (error) {
      if (activeId.current === conversationId && contextEpoch.current === epoch) {
        if (change.focusNodeIds !== undefined) {
          onError(userFacingError(error, "讨论素材保存失败，请重试。"));
        } else {
          setCorrectionError(userFacingError(error, "修改未保存，请重试。"));
        }
        void refreshContext().catch(() => undefined);
      }
      return false;
    } finally {
      setContextSaving(false);
    }
  };

  const retryPackets = useRef(new Map<string, string>());
  const retryMessage = async (assistant: WorkflowMessageView) => {
    const user = messages.find(
      (message) =>
        message.id === assistant.replyToId && message.role === "user",
    );
    if (
      !user?.clientRequestId ||
      !conversationId ||
      sending ||
      contextSaving ||
      pendingReply
    )
      return;
    if (sendFlight.current) return;
    sendFlight.current = true;
    setSending(true);
    onError(null);
    const targetId = conversationId;
    const retryId = retryPackets.current.get(assistant.id) ?? crypto.randomUUID();
    retryPackets.current.set(assistant.id, retryId);
    try {
      const turn = await sendWorkflowMessage(targetId, {
        clientRequestId: retryId,
        content: user.content,
        referencedNodeIds: user.context?.referencedNodeIds ?? [],
        ...(user.context?.focusCreationId ? { focusCreationId: user.context.focusCreationId } : {}),
        ...(typeof user.context?.focusCreationRevision === "number" ? { focusCreationRevision: user.context.focusCreationRevision } : {}),
        ...(Array.isArray(user.context?.focusNodeIds)
          ? { focusNodeIds: user.context.focusNodeIds }
          : {}),
        ...(user.context?.respondingToProposalId
          ? { respondingToProposalId: user.context.respondingToProposalId }
          : {}),
      }, (event) => receiveStream(targetId, event), streaming.signalFor(targetId));
      if (turn.assistantMessage.status !== "pending") retryPackets.current.delete(assistant.id);
      if (activeId.current === targetId) {
        setMessages((current) =>
          mergeMessages(current, [turn.userMessage, turn.assistantMessage]),
        );
        reloadContextAfterTurn(targetId);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : "回复重试失败");
    } finally {
      sendFlight.current = false;
      setSending(false);
    }
  };

  const decide = async (
    proposal: WorkflowProposal,
    decision: "accept" | "reject",
  ) => {
    if (executionFlight.current || sending || collaborationReadOnly) return;
    executionFlight.current = true;
    setSending(true);
    setSubmittingProposal(proposal.id);
    const targetId = conversationId;
    setExecutionErrors((current) => ({ ...current, [proposal.id]: "" }));
    const markAccepted = (next: WorkflowGraph) => {
      onGraphChange(next);
      if (activeId.current === targetId) {
        setMessages((current) =>
          current.map((message) =>
            message.proposal?.id === proposal.id
              ? {
                  ...message,
                  proposal: { ...message.proposal, status: "accepted" },
                }
              : message,
          ),
        );
        if (adjustment?.id === proposal.id) setAdjustment(null);
      }
    };
    try {
      if (decision === "reject") {
        onGraphChange(
          await decideWorkflowProposal(projectId, proposal, "reject"),
        );
        if (activeId.current === targetId) {
          setMessages((current) =>
            current.map((message) =>
              message.proposal?.id === proposal.id
                ? {
                    ...message,
                    proposal: { ...message.proposal, status: "rejected" },
                  }
                : message,
            ),
          );
          if (adjustment?.id === proposal.id) setAdjustment(null);
        }
      } else {
        if (!targetId) throw new Error("请先打开这条方案所属的对话。");
        onGraphChange(
          await acceptAndExecuteProposal(
            projectId,
            proposal,
            targetId,
            markAccepted,
          ),
        );
        window.dispatchEvent(new Event("fashion-workflow:refresh"));
      }
    } catch (error) {
      setExecutionErrors((current) => ({
        ...current,
        [proposal.id]: userFacingError(
          error,
          "本次提交未完成，请重试；已保存的方案会保留。",
        ),
      }));
    } finally {
      executionFlight.current = false;
      setSending(false);
      setSubmittingProposal(null);
      messageSync.retry();
    }
  };

  const currentAdjustment = adjustment
    ? (messages.find((message) => message.proposal?.id === adjustment.id)
        ?.proposal ??
      graph.proposals?.find((proposal) => proposal.id === adjustment.id))
    : null;
  const staleAdjustment = Boolean(
    adjustment &&
    !loading &&
    (!currentAdjustment || currentAdjustment.status !== "pending"),
  );
  const previewReference = previewReferenceId ? graph.nodes.find(node => node.id === previewReferenceId) : undefined;
  const removeDraftReference = (id: string) => {
    setReferencedIds(current => current.filter(item => item !== id));
    setPrompt(value => renumberDiscussion(removeReferenceMentions(value, assistantReferenceNodes, [id]), discussionIds, discussionIds.filter(item => item !== id)));
  };
  const referenceRemovalBusy = sending || contextSaving || (!draftReferences.ids.length && pendingReply);
  const removeDiscussionReference = async (id: string) => {
    if (collaborationReadOnly || referenceRemovalBusy) return;
    if (draftReferences.ids.includes(id)) {
      removeDraftReference(id);
    } else {
      if (!context?.focusNodeIds.includes(id)) return;
      onError(null);
      const saved = await updateContext({ focusNodeIds: context.focusNodeIds.filter(item => item !== id) });
      if (!saved) return;
      setPrompt(value => renumberDiscussion(value, discussionIds, discussionIds.filter(item => item !== id)));
    }
    requestAnimationFrame(() => {
      if (activeId.current === conversationId)
        composerInput.current?.focus({ preventScroll: true });
    });
  };
  const insertReferenceNumber = (index: number) => {
    const input = composerInput.current;
    const start = input?.selectionStart ?? prompt.length, end = input?.selectionEnd ?? prompt.length;
    const token = `图${index + 1}`;
    const next = prompt.slice(0, start) + token + prompt.slice(end);
    if (next.length > MAX_AGENT_MESSAGE_LENGTH) { onError("输入已到上限，请先缩短正文。"); return; }
    setReferencedIds([...new Set([...referencedIds, ...discussionIds])]);
    setCanvasReferenceIds(current => current.filter(id => id !== discussionIds[index]));
    setPrompt(next);
    requestAnimationFrame(() => { input?.focus({ preventScroll: true }); input?.setSelectionRange(start + token.length, start + token.length); });
  };
  const retryContext = () => {
    void refreshContext().catch((error: unknown) =>
      setContextError(
        error instanceof Error ? error.message : "设计要求读取失败",
      ),
    );
  };
  const newConversation = useCallback(() => {
    setSending(true);
    onError(null);
    void createConversation()
      .catch((error: unknown) =>
        onError(userFacingError(error, "新建对话失败，请重试。")),
      )
      .finally(() => setSending(false));
  }, [createConversation]);
  const toggleAgent = () => {
    setSending(true);
    onError(null);
    const version = agentVersion === 2 ? 1 : 2;
    void updateWorkflowAgentSettings(projectId, version)
      .then(() => setAgentVersion(version))
      .catch((error: unknown) =>
        onError(userFacingError(error, "助手设置保存失败，请重试。")),
      )
      .finally(() => setSending(false));
  };

  // Draft keystrokes must not rebuild the loaded conversation tree.
  const transcriptActions = useRef({ retryMessage, decide, addReference });
  useEffect(() => { transcriptActions.current = { retryMessage, decide, addReference }; });
  const openResultImage = useCallback((image: WorkflowResultImage) => {
    const node = resultImageNode(graph, image);
    if (node) onOpenResult(node.id);
    else setResultPreview({ images: [image], compare: false });
  }, [graph, onOpenResult]);
  const continueResultImage = useCallback((image: WorkflowResultImage) => {
    const node = resultImageNode(graph, image);
    if (node) { transcriptActions.current.addReference(node.id); requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true })); }
    else onError("这张结果已移出当前画布，请从项目生成文件放回后继续修改。");
  }, [graph, onError]);
  const visitTaskOutput = useCallback((nodeId: string) => {
    if (!onVisitReference) { onLocate(nodeId); return; }
    if (!onVisitReference(nodeId)) onError("这份结果已不在画布上。可以点开图片查看原图。");
  }, [onLocate, onVisitReference]);
  const retryMessageSync = messageSync.retry;
  const refreshExecution = useCallback(() => { retryMessageSync(); window.dispatchEvent(new Event("fashion-workflow:refresh")); }, [retryMessageSync]);
  const revealExecutionResult = useCallback((executionId: string) => {
    const element = conversationView.current?.querySelector<HTMLElement>(`[data-execution-results="${CSS.escape(executionId)}"]`);
    if (!element) return;
    element.scrollIntoView({ block: "start", behavior: "auto" });
    preserveReading();
    element.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [conversationView, preserveReading]);
  const resultReceipts = useMemo(() => new Set(presented.rows.flatMap(row => row.kind === "task" && row.task.result?.images.length ? [row.task.result.executionId] : [])), [presented]);
  const resultIndex = useMemo(() => presented.rows.flatMap((row) => {
    if (row.kind !== "task" || !row.task.result?.images.length) return [];
    const result = row.task.result;
    const status = result.status === "completed"
      ? "已完成"
      : result.status === "partial_failed"
        ? "部分完成"
        : result.status === "canceled"
          ? "已取消"
          : "未完成";
    return [{
      executionId: result.executionId,
      imageCount: result.images.length,
      status,
    }];
  }), [presented]);
  const runCanvasAction = useCallback(async (envelope: AssistantCanvasEnvelope) => {
    if (!onExecuteCanvasAction || canvasFlights.current.has(envelope.id)) return;
    canvasAttempts.current.add(envelope.id); canvasFlights.current.add(envelope.id);
    setCanvasBusy(current => ({ ...current, [envelope.id]: true })); setCanvasErrors(current => ({ ...current, [envelope.id]: "" }));
    try {
      const result = await onExecuteCanvasAction(envelope);
      if (activeId.current === envelope.conversationId) setMessages(current => mergeMessages(current, [result]));
    } catch (cause) {
      if (activeId.current === envelope.conversationId) setCanvasErrors(current => ({ ...current, [envelope.id]: cause instanceof Error ? cause.message : "画布回执尚未确认，请继续核对。" }));
    } finally { canvasFlights.current.delete(envelope.id); setCanvasBusy(current => ({ ...current, [envelope.id]: false })); }
  }, [onExecuteCanvasAction]);
  useEffect(() => {
    for (const message of messages) {
      const parsed = assistantCanvasEnvelopeSchema.safeParse(message.context?.canvasAction);
      if (parsed.success && parsed.data.conversationId === conversationId && freshMessages.current.has(message.id) && parsed.data.state === "pending" && !canvasAttempts.current.has(parsed.data.id)) void runCanvasAction(parsed.data);
    }
  }, [conversationId, messages, runCanvasAction]);

  const transcript = useMemo(() => ([...presented.rows,
          ...(localSubmission && localSubmission.conversationId === conversationId && !messages.some((message) => message.role === "user" && message.clientRequestId === localSubmission.clientRequestId)
            ? [{ kind: "local" as const, submission: localSubmission }] : []),
        ]).map((row, index, rows) => {
          const previous = rows[index - 1];
          const followingRequest = previous?.kind === "message" && (row.kind === "message" ? followsUserRequest(row.message, previous.message) : row.kind === "task" && row.task.messages.some(message => followsUserRequest(message, previous.message)));
          const messageClass = `${styles.workflowMessage} ${messageStyles.message}`;
          if (row.kind === "local") return <article className={messageClass} data-role="user" data-new="true" key={`request:${conversationId}:${row.submission.clientRequestId}`}>
            <div className={messageStyles.userBubble}>{row.submission.content}</div>
            <small role="status">{row.submission.phase === "sending" ? "正在发送…" : "发送结果尚未确认，可用下方发送按钮重试。"}</small>
          </article>;
          if (row.kind === "task") return <article className={messageClass} data-role="assistant" data-following-request={followingRequest} data-message-id={row.task.id} key={row.task.id}>
            <AssistantTaskMessage task={row.task} graph={graph} projectId={projectId} disabled={sending || contextSaving || pendingReply || collaborationReadOnly}
              onRefresh={refreshExecution} onOpen={openResultImage} onContinue={continueResultImage} onCompare={images => setResultPreview({ images, compare: true })} onLocate={visitTaskOutput} />
          </article>;
          const message = row.message;
          const draft = streaming.drafts[message.id];
          const receivedText = draft?.text ?? message.content;
          const showBody = message.role !== "assistant" || message.status !== "pending" || Boolean(receivedText.trim() && !["正在理解画布与设计过程…", "正在理解你的设计需求…"].includes(receivedText));
          const canvasAction = assistantCanvasEnvelopeSchema.safeParse(message.context?.canvasAction);
          const parsedResult = message.origin === "execution_result" ? workflowExecutionResultSchema.safeParse(message.context?.executionResult) : null;
          const parsedProgress = message.origin !== "execution_result" && message.kind !== "clarify" && !message.proposal ? workflowExecutionProgressSchema.safeParse(message.context?.executionProgress) : null;
          return (
          <article
            className={messageClass}
            data-role={message.role}
            data-following-request={followingRequest}
            data-message-id={message.id}
            data-new={message.role === "user" && freshMessages.current.has(message.id)}
            key={messageDisplayKey(conversationId, message)}
          >
            {message.kind === "clarify" ? (
              <span className={styles.messageKind}>需要补充</span>
            ) : null}
            {message.origin === "background_analysis" ? (
              <span className={styles.messageKind}>结果分析 可继续输入</span>
            ) : null}
            {message.role === "assistant" && canvasAction.success ? <AssistantActionFeedback
              actionId={canvasAction.data.id}
              live={freshMessages.current.has(message.id) || canvasAttempts.current.has(canvasAction.data.id)}
              model={canvasActionFeedback(canvasAction.data, message.context?.canvasActionResult, {
                ...(canvasErrors[canvasAction.data.id] ? { error: userFacingError(canvasErrors[canvasAction.data.id], "暂时无法核实保存结果，请继续确认。") } : {}),
                awaitingConfirmation: !canvasBusy[canvasAction.data.id] && !freshMessages.current.has(message.id),
              })}
            >
              {onExecuteCanvasAction && ["pending", "applying"].includes(canvasAction.data.state) && !canvasBusy[canvasAction.data.id] && (!freshMessages.current.has(message.id) || canvasErrors[canvasAction.data.id]) ? <Button variant="ghost" size="small" onClick={() => void runCanvasAction(canvasAction.data)}>继续确认画布操作</Button> : null}
            </AssistantActionFeedback> : showBody ? <div
              data-revealed={message.role === "assistant" && message.status !== "pending" && freshMessages.current.has(message.id) && !streaming.drafts[message.id]}
              className={
                message.role === "user"
                  ? messageStyles.userBubble
                  : `${styles.assistantReply} ${prose.prose} ${messageStyles.body}`
              }
            >
              {message.role === "assistant" ? (
                <StreamingReply content={message.context?.executionReceipt ? executionRecoveryCopy(message.content) : message.content} draft={streaming.drafts[message.id]} />
              ) : (
                message.content
              )}
            </div> : null}
            {message.role === "assistant" && !canvasAction.success ? (
              <ThoughtLine status={message.status} label={assistantPhaseLabel(draft)} startedAt={message.createdAt} updatedAt={message.updatedAt} attemptId={draft?.attemptId} />
            ) : null}
            {message.status === "canceled" ? <small role="status">已停止回复，以上内容尚未完成校验。</small> : null}
            {message.error && message.status !== "canceled" && !canvasAction.success ? (
              <small role="alert">
                {userFacingError(
                  message.error.message,
                  "本轮处理未完成，可以重试",
                )}
              </small>
            ) : null}
            {message.role === "assistant" &&
            message.status === "failed" &&
            message.error?.code !== "WORKFLOW_BUDGET_EXHAUSTED" &&
            messages.some(
              (user) => user.id === message.replyToId && user.clientRequestId,
            ) ? (
              <button
                className={styles.actionSecondary}
                disabled={sending || contextSaving || pendingReply}
                onClick={() => void transcriptActions.current.retryMessage(message)}
                type="button"
              >
                重试这条回复
              </button>
            ) : null}
            {parsedResult?.success && parsedResult.data.executionId === message.executionId ? <AssistantResultGallery result={parsedResult.data} graph={graph} disabled={sending || contextSaving || pendingReply || collaborationReadOnly} onOpen={openResultImage} onContinue={continueResultImage} onCompare={images => setResultPreview({ images, compare: true })} /> : null}
            {parsedProgress?.success && parsedProgress.data.executionId === message.executionId && parsedProgress.data.cancelTaskIds.length ? <AssistantStopGeneration key={parsedProgress.data.executionId} taskIds={parsedProgress.data.cancelTaskIds} onRefresh={refreshExecution} disabled={collaborationReadOnly} /> : null}
            {message.proposal ? (
              <ProposalReview
                proposal={message.proposal}
                projectId={projectId}
                onRefresh={refreshExecution}
                onOpenImage={openResultImage}
                onContinueImage={continueResultImage}
                onCompare={images => setResultPreview({ images, compare: true })}
                onRevealResult={message.proposal.execution?.progress && resultReceipts.has(message.proposal.execution.progress.executionId) ? () => revealExecutionResult(message.proposal?.execution?.progress?.executionId ?? "") : undefined}
                graph={graph}
                submitting={submittingProposal === message.proposal.id}
                disabled={sending || pendingReply || collaborationReadOnly}
                error={executionErrors[message.proposal.id]}
                onAccept={() => {
                  if (message.proposal) void transcriptActions.current.decide(message.proposal, "accept");
                }}
                onReject={() => {
                  if (message.proposal) void transcriptActions.current.decide(message.proposal, "reject");
                }}
                onAdjust={() => {
                  if (!message.proposal) return;
                  setAdjustment(message.proposal);
                  setReferencedIds(message.proposal.referencedNodeIds);
                  setCanvasReferenceIds([]);
                  setReferenceInstances({});
                  composerInput.current?.focus({ preventScroll: true });
                }}
                onOpenResult={onOpenResult}
                onContinue={(id) => transcriptActions.current.addReference(id)}
              />
            ) : null}
          </article>
        ); }), [onExecuteCanvasAction, canvasBusy, canvasErrors, runCanvasAction, presented, messages, localSubmission, conversationId, streaming.drafts, graph, sending, contextSaving, pendingReply, collaborationReadOnly, submittingProposal, executionErrors, visitTaskOutput, onOpenResult, openResultImage, continueResultImage, projectId, refreshExecution, resultReceipts, revealExecutionResult]);

  const nearLimit = prompt.length >= MAX_AGENT_MESSAGE_LENGTH - 100;
  const headerBusy = loading || sending || contextSaving;
  const composerNotice = composerError ? (
    <Notice tone="error" onClose={() => onError(null)}>{composerError}</Notice>
  ) : null;
  // Keep unrelated controls out of the per-keystroke render path. The draft
  // itself stays synchronous for mentions, uploads, persistence and sending.
  const header = useMemo(() => (
    <AssistantHeader
      busy={headerBusy}
      onNew={newConversation}
      settingsRef={settingsRef}
      history={
        <AssistantHistoryMenu
          conversations={conversations}
          currentId={conversationId}
          busy={headerBusy}
          hasMore={Boolean(conversationCursor)}
          pageLoading={conversationPageLoading}
          pageError={conversationPageError}
          onLoad={loadConversations}
          onSelect={activateConversation}
        />
      }
    >
      <button type="button" onClick={() => setRequirementsOpen(true)}><WorkspaceIcon name="requirements" />设计要求</button>
      {resultIndex.length ? <button type="button" onClick={() => setResultIndexOpen(value => !value)}><WorkspaceIcon name="results" />本轮结果 ({resultIndex.length})</button> : null}
      <button type="button" onClick={() => setHistoryTasksOpen(true)}><WorkspaceIcon name="history" />历史任务</button>
    </AssistantHeader>
  ), [activateConversation, conversationCursor, conversationId, conversationPageError,
    conversationPageLoading, conversations, headerBusy, loadConversations, newConversation, resultIndex.length]);
  const hasDraft = Boolean(prompt);
  const hasReferences = draftReferences.ids.length > 0;
  const showWelcome = !loading && !conversationError && messages.length === 0 &&
    localSubmission?.conversationId !== conversationId;
  const welcome = useMemo(() => showWelcome ? (
    <div className={`${styles.assistantWelcome} ${redesign.welcome}`}>
      <h3>
        {graph.nodes.some((node) => node.type === "candidate")
            ? "从已有方案继续设计"
            : "先说说你想做的服装"}
      </h3>
      <AssistantStarters
        disabled={collaborationReadOnly || !localDraft.ready || headerBusy}
        hasDraft={hasDraft}
        hasReferences={hasReferences}
        onChoose={value => {
          setPrompt(value);
          composerInput.current?.focus({ preventScroll: true });
        }}
        onUpload={uploadEnabled ? () => imageInput.current?.click() : undefined}
      />
    </div>
  ) : null, [collaborationReadOnly, graph.nodes, hasDraft, hasReferences, headerBusy, localDraft.ready, showWelcome, uploadEnabled]);
  const addMaterial = useMemo(() => (
    <div className={redesign.toolsLeft} inert={voiceBusy}>
    <Menu label="添加素材" tooltip className={redesign.iconMenu} guideAnchor="workspace-reference" trigger={<WorkspaceIcon name="add" />}>
      {canUploadReferences ? <button type="button" disabled={!uploadEnabled || !uploads.ready} onClick={() => imageInput.current?.click()}><WorkspaceIcon name="image" />上传图片</button> : null}
      <button type="button" data-assistant-reference-trigger disabled={headerBusy || !localDraft.ready} onClick={() => setPickerOpen(true)}><WorkspaceIcon name="variation" />添加引用</button>
    </Menu>
    </div>
  ), [canUploadReferences, headerBusy, localDraft.ready, uploadEnabled, uploads.ready, voiceBusy]);

  return (
    <WarmTooltipGroup><div className={`${styles.assistantBody} ${redesign.body}`}>
      {header}
      {resultIndexOpen && resultIndex.length > 0 ? (
        <section
          className={ui.resultIndex}
          aria-label="本轮执行结果"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            closeResultIndex();
          }}
        >
          <header className={ui.resultIndexHeader}>
            <strong>本轮结果</strong>
            <TooltipButton
              aria-label="关闭本轮结果"
              className={ui.panelClose}
              onClick={closeResultIndex}
              type="button"
            >
              <WorkspaceIcon name="close" />
            </TooltipButton>
          </header>
          <div className={ui.resultIndexList}>
            {resultIndex.map((result, index) => (
              <button
                ref={index === 0 ? firstResult : undefined}
                className={ui.resultIndexItem}
                key={result.executionId}
                onClick={() => {
                  setResultIndexOpen(false);
                  revealExecutionResult(result.executionId);
                }}
                type="button"
              >
                <strong>第 {index + 1} 次执行</strong>
                <small>{result.status}</small>
                <small>{result.imageCount} 张图片</small>
                <WorkspaceIcon name="chevron" />
              </button>
            ))}
          </div>
        </section>
      ) : null}
      <Dialog open={historyTasksOpen} label="历史任务" className={redesign.assistantDialog} onClose={() => setHistoryTasksOpen(false)}>
        <div className={redesign.dialogContent}>
          <h2>历史任务</h2>
          <div className={redesign.taskContent}>
            {historyTasksOpen ? <AssistantDelegationsPanel canEdit={canManageAssistant} allowCreate={false} conversationId={conversationId} onClose={() => setHistoryTasksOpen(false)} projectId={projectId}
              onOpenConversation={id => { setHistoryTasksOpen(false); if (id !== conversationId) window.dispatchEvent(new CustomEvent("fashion-workflow:conversation", { detail: { id } })); }} /> : null}
          </div>
        </div>
      </Dialog>
      <div className={`${styles.conversationViewport} ${redesign.viewport}`}>
      <div
        ref={conversationView}
        {...viewportProps}
        aria-label="设计对话"
        aria-live="polite"
        tabIndex={0}
        className={`${styles.assistantConversation} ${redesign.thread}`}
        data-empty={!loading && messages.length === 0}
      >
        {conversationError ? (
          <Notice tone="error">
            {conversationError}
            <Button onClick={() => setConversationReload((value) => value + 1)}>
              重新读取对话
            </Button>
          </Notice>
        ) : null}
        {loading ? (
          <div className={styles.chatEmpty}>
            <Skeleton label="正在恢复设计对话…" />
            <Skeleton label="正在读取历史消息" />
          </div>
        ) : welcome}
        {olderError ? <p role="alert">{olderError}</p> : null}
        {cursor ? (
          <button
            className={styles.historyAction}
            disabled={loading || olderLoading}
            onClick={() => void loadOlderMessages()}
            type="button"
          >
            {olderLoading ? "正在读取更早消息…" : olderError ? "重试读取消息" : "读取更早消息"}
          </button>
        ) : null}
        {transcript}
      </div>
      {newMessages || awayFromLatest ? (
        <button
          className={styles.newMessages}
          onClick={() => {
            followMessages.current = true;
            setNewMessages(false);
            if (conversationView.current) {
              scrollToLatest(conversationView.current);
              conversationView.current.focus({ preventScroll: true });
            }
          }}
          type="button"
        >
          {newMessages ? "查看新消息" : "回到最新消息"}
        </button>
      ) : null}
      </div>
      <div
        ref={composerSurface}
        className={`${styles.composer} ${redesign.composer}`}
        data-guide="workspace-assistant"
        data-guide-variant={agentVersion === 1 ? "paused" : "input"}
        data-assistant-image-drop
        onDragEnterCapture={event => { if (Array.from(event.dataTransfer.types).includes("Files") && uploadEnabled) setImagesDragging(true); }}
        onDragOverCapture={event => { if (Array.from(event.dataTransfer.types).includes("Files")) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = uploadEnabled ? "copy" : "none"; } }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setImagesDragging(false); }}
        onDropCapture={event => {
          if (!Array.from(event.dataTransfer.types).includes("Files")) return;
          event.preventDefault(); event.stopPropagation(); setImagesDragging(false);
          void uploads.queue.add(Array.from(event.dataTransfer.files));
        }}
        onPasteCapture={event => {
          const files = Array.from(event.clipboardData.files); if (!files.length) return;
          event.preventDefault(); event.stopPropagation();
          const text = event.clipboardData.getData("text/plain"), input = composerInput.current;
          if (text && input && !input.disabled && event.target === input) {
            const start = input.selectionStart, end = input.selectionEnd;
            const next = prompt.slice(0, start) + text + prompt.slice(end);
            if (next.length <= MAX_AGENT_MESSAGE_LENGTH) { setPrompt(next); requestAnimationFrame(() => input.setSelectionRange(start + text.length, start + text.length)); }
            else onError("粘贴文字超出输入上限，原正文仍保留。");
          }
          void uploads.queue.add(files);
        }}
      >
        {agentVersion === 1 ? (
          <div className={styles.assistantPaused}>
            {composerNotice}
            <p>本项目设计助手已暂停，已有任务继续运行。</p>
            {canManageAssistant ? <Button disabled={sending} onClick={toggleAgent}>恢复设计助手</Button> : null}
          </div>
        ) : (
          <>
            <div className={redesign.references} data-composer-references>
            {composerNotice}
            <div ref={setVoiceFeedback} />
            <div ref={setEnhancementFeedback} />
            {imagesDragging && uploadEnabled ? <p className={uploadStyles.dropHint}>松开添加参考图片</p> : null}
            <AssistantImageUploadTray ready={uploads.ready} items={uploads.items} error={uploads.error} queue={uploads.queue} disabled={!uploadEnabled} />
            {draftNotice ? (
              <div className={ui.draftNotice} role="status">
                <span>{draftNotice}</span>
                <Button
                  size="small"
                  variant="ghost"
                  onClick={() => setDraftNotice(null)}
                >
                  知道了
                </Button>
              </div>
            ) : null}
            <div className={ui.discussion} aria-label="正在讨论" data-has-references={discussionIds.length > 0}>
              {discussionIds.length > 0 ? (
                <>
                  <div className={ui.discussionReferences} data-discussion-references onKeyDown={navigateReferences}>
                    {discussionIds.map((id, index) => {
                      const node = graph.nodes.find(item => item.id === id);
                      const label = node ? referenceLabel(node, graph.nodes) : "已移除节点";
                      return (
                      <span
                        className={ui.referenceChip}
                        data-assistant-reference-id={id}
                        key={id}
                      >
                        <Tooltip closeOnClick className={redesign.imageTooltip} content={node && nodeImageUrl(node) ? <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={nodeImageUrl(node) ?? undefined} alt={`引用 ${index + 1}：${label}`} /><span>双击定位到画布</span>
                        </> : `引用 ${index + 1}：${label}`}><button
                          className={ui.referenceLocate}
                          data-reference-preview={id}
                          aria-label={label}
                          aria-describedby={`${inputId}-reference-${index}`}
                          disabled={!node}
                          onClick={event => { if (!node || !nodeImageUrl(node) || event.detail === 0 || matchMedia("(hover: none), (pointer: coarse), (max-width: 767px)").matches) setPreviewReferenceId(id); }}
                          onDoubleClick={async event => {
                            event.preventDefault();
                            event.stopPropagation();
                            const trigger = event.currentTarget;
                            // 定位后可能立即刷新，先完成本机草稿的防抖写入。存储失败仍允许查看引用。
                            if (onVisitReference && draftScope && !loading && localDraft.ready) {
                              await localDraft.checkpoint(draftValue, emptyConversationDraft);
                            }
                            if (!trigger.isConnected || trigger.closest("[hidden],[inert]") || activeId.current !== conversationId) return;
                            if (!onVisitReference?.(id, draftInstances[id])) setPreviewReferenceId(id);
                          }}
                          onContextMenu={event => { event.preventDefault(); setPreviewReferenceId(id); }}
                          onKeyDown={event => {
                            if ((event.key === "Delete" || event.key === "Backspace") && !collaborationReadOnly && !referenceRemovalBusy) {
                              event.preventDefault();
                              event.stopPropagation();
                              void removeDiscussionReference(id);
                            }
                          }}
                          type="button"
                        >
            {node && node.type !== "media" ? <AssistantReferencePreview node={node} compact /> : null}
                          <span className={redesign.referenceNumber} data-reference-index={index + 1} aria-hidden="true">{index + 1}</span>
                          <span className={`${ui.referenceCaption} ${redesign.referenceCaption}`} id={`${inputId}-reference-${index}`}>
                            <span>{label}</span>
                            {node ? <small>{referenceTypeLabel(node)}</small> : null}
                            <span>引用 {index + 1}。{discussionIds.length > 1 ? "左右方向键切换引用。" : ""}悬停预览，双击定位，Enter 查看大图。{collaborationReadOnly ? "" : "Delete 移除。"}</span>
                          </span>
                        </button></Tooltip>
                        {node ? <TooltipButton title={`插入图${index + 1}引用`} type="button" className={redesign.referenceMention} aria-label={`插入图${index + 1}引用`} disabled={sending || contextSaving || collaborationReadOnly} onClick={() => insertReferenceNumber(index)}><WorkspaceIcon name="mention" /></TooltipButton> : null}
                        {!collaborationReadOnly ? (
                          <TooltipButton
                            title={`移除引用 ${node ? label : id}`}
                            className={redesign.referenceRemove}
                            disabled={referenceRemovalBusy}
                            aria-label={`移除引用 ${node ? label : id}`}
                            onClick={() => void removeDiscussionReference(id)}
                            type="button"
                          >
                            <WorkspaceIcon name="close" />
                          </TooltipButton>
                        ) : null}
                      </span>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </div>
            {contextError ? (
              <p role="alert">
                {userFacingError(
                  contextError,
                  "讨论对象读取失败，请重新读取后发送。",
                )}
                <button type="button" onClick={retryContext}>
                  重新读取
                </button>
              </p>
            ) : null}
            {missingReferenceIds.length ? (
              <div className={ui.draftNotice} role="alert">
                <span>
                  {missingReferenceIds.length}{" "}
                  项引用已被移除，请清除失效引用并核对正文后再发送。
                </span>
                <Button
                  size="small"
                  onClick={() => {
                    const next = referencedIds.filter(id => !missingReferenceIds.includes(id));
                    setPrompt(value => renumberDiscussion(value, referencedIds, next));
                    setReferencedIds(next);
                  }}
                >
                  清除失效引用
                </Button>
              </div>
            ) : null}
            {prompt.includes(missingReferenceMark) ? <p role="status">请选中正文中的“{missingReferenceMark}”插入新的图号，或删除标记后发送。</p> : null}
            {draftReferences.error ? (
              <p role="status">{draftReferences.error}</p>
            ) : null}
            {canvasLimitExceeded && nextCanvasDraft ? (
              <p className={ui.helper} role="status">
                当前引用 {nextCanvasDraft.total} 项，最多 {MAX_ASSISTANT_REFERENCES} 项。请缩小画布选区或移除部分已有引用。
              </p>
            ) : incomingCanvasSelection?.error ? (
              <p role="alert">{userFacingError(incomingCanvasSelection.error, "所选素材尚未保存，请重试保存。")}</p>
            ) : incomingCanvasSelection?.unresolvedCount ? (
              <p className={ui.helper} role="status">正在准备所选素材…</p>
            ) : null}
            {!canvasLimitExceeded && draftReferences.ids.length >= MAX_ASSISTANT_REFERENCES ? (
              <p className={ui.helper} role="status">
                已引用 {draftReferences.ids.length} 项，最多 16
                项，请移除后再添加。
              </p>
            ) : null}
            {adjustment ? (
              <div className={styles.adjustmentContext}>
                <span>
                  {staleAdjustment
                    ? "这条确认要求已失效或无法核实，请取消后重新描述需求。"
                    : "正在修改确认卡中的要求"}
                </span>
                <button type="button" onClick={() => setAdjustment(null)}>
                  取消修改
                </button>
              </div>
            ) : null}
            </div>
            <label className={redesign.inputLabel} htmlFor={inputId}>
              描述设计需求
            </label>
            <AssistantMentionInput
              id={inputId}
              aria-describedby={agentVersion === 2 ? `${inputId}-hint` : undefined}
              ref={composerInput}
              contextKey={`${projectId}:${conversationId}`}
              nodes={assistantReferenceNodes}
              referencedIds={referencedIds}
              onAddReference={addReference}
              disabled={loading || !localDraft.ready || sending || contextSaving}
              maxLength={MAX_AGENT_MESSAGE_LENGTH}
              onValueChange={setPrompt}
              onSend={() => void send()}
              placeholder={
                adjustment
                  ? "例如：保留版型，将面料改为亚麻，生成 2 张。"
                  : "描述你的想法，或 @ 引用素材"
              }
              rows={3}
              value={prompt}
            />
          </>
        )}
        {agentVersion === 2 && !collaborationReadOnly ? <div className={redesign.tools} data-voice-active={voiceBusy || undefined}>
          {canUploadReferences ? <input ref={imageInput} hidden multiple type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" aria-label="选择助手参考图片" onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void uploads.queue.add(files);
          }} /> : null}
          {addMaterial}
          <span className={redesign.toolsSpacer}>
            <span
              className={redesign.inputHint}
              id={`${inputId}-hint`}
              data-at-limit={nearLimit ? prompt.length >= MAX_AGENT_MESSAGE_LENGTH : undefined}
            >
              {nearLimit ? (
                <>{prompt.length} / {MAX_AGENT_MESSAGE_LENGTH}</>
              ) : (
                "Shift + Enter 换行"
              )}
            </span>
          </span>
          <PromptEnhancementControl scopeKey={`${accountId}:${projectId}:${conversationId}`} projectId={projectId} value={prompt} referenceIds={draftReferences.ids} instances={draftInstances} feedbackHost={enhancementFeedback}
            disabled={voiceBusy || loading || !localDraft.ready || sending || contextSaving || canvasSelectionPending || imagesPending || Boolean(draftReferences.error) || missingReferenceIds.length > 0} onPrepare={onBeforeEnhance} onBusy={setEnhancing}
            onChange={value => { setPrompt(value); requestAnimationFrame(() => { composerInput.current?.focus({ preventScroll: true }); composerInput.current?.setSelectionRange(value.length, value.length); }); }} />
          <VoicePill scopeKey={`${accountId}:${projectId}:${conversationId}`} disabled={enhancing || loading || !localDraft.ready || sending || contextSaving} feedbackHost={voiceFeedback} onPhaseChange={setVoiceBusy}
            onStart={() => { const field = composerInput.current; voiceAnchor.current = { value: field?.value ?? prompt, start: field?.selectionStart ?? prompt.length, end: field?.selectionEnd ?? prompt.length }; }}
            onCommit={text => {
              const result = insertDictation(composerInput.current?.value ?? prompt, voiceAnchor.current, text, MAX_AGENT_MESSAGE_LENGTH);
              if (!result) return "语音文字超出输入上限，已保留识别结果。精简草稿后可再次加入。";
              setPrompt(result.value);
              requestAnimationFrame(() => { composerInput.current?.focus({ preventScroll: true }); composerInput.current?.setSelectionRange(result.caret, result.caret); });
              return null;
            }} />

          {pendingReply ? <AssistantIconButton primary icon="stop" label={stopping ? "正在停止回复" : "停止回复"} busy={stopping} disabled={stopping} onClick={() => void stopReply()} /> :
            <AssistantIconButton primary icon="send" label={sending ? "发送中…" : adjustment ? "发送修改要求" : "发送需求"} busy={sending}
              disabled={enhancing || voiceBusy || loading || sending || canvasSelectionPending || imagesPending || !localDraft.ready || contextSaving || !prompt.trim() || prompt.includes(missingReferenceMark) || Boolean(conversationError) || Boolean(draftReferences.error) || missingReferenceIds.length > 0 || draftReferences.ids.length > MAX_ASSISTANT_REFERENCES || staleAdjustment || (Boolean(conversationId) && !context)}
              onClick={() => void send()} />}
        </div> : null}
      </div>
        {resultPreview ? <AssistantResultViewer images={resultPreview.images} compare={resultPreview.compare} graph={graph} disabled={sending || contextSaving || pendingReply || collaborationReadOnly} onClose={() => setResultPreview(null)} onOpen={openResultImage} onContinue={continueResultImage} onOpenFiles={onOpenGeneratedFiles} /> : null}
        {previewReference ? <AssistantReferenceViewer
          key={previewReference.id}
          node={previewReference}
          projectId={projectId}
          actions={previewReference.type === "reference_image" ? referencePlacement : undefined}
          onLocate={previewReference.type !== "reference_image" && referencePlacement?.isPlaced(previewReference.id) ? () => onLocate(previewReference.id) : undefined}
          onRemove={draftReferences.ids.includes(previewReference.id) && !collaborationReadOnly ? () => removeDraftReference(previewReference.id) : undefined}
          removeDisabled={sending || contextSaving}
          onInsert={discussionIds.includes(previewReference.id) ? () => insertReferenceNumber(discussionIds.indexOf(previewReference.id)) : undefined}
          insertLabel={`插入图${discussionIds.indexOf(previewReference.id) + 1}引用`}
          removedFocusSelector="#workflow-design-assistant [data-discussion-references] [data-reference-preview], #workflow-design-assistant [data-guide='workspace-reference']"
          onClose={() => setPreviewReferenceId(null)}
        /> : null}
        <AssistantReferencePicker
          open={pickerOpen}
          graph={graph}
          selectedIds={draftReferences.ids}
          onApply={(ids) => {
            if (resolveDraftReferences(graph.nodes.filter(node => node.type !== "media"), prompt, ids.filter(id => graph.nodes.some(node => node.id === id && node.type !== "media"))).ids.length + missingReferenceIds.length + uploads.items.length > MAX_ASSISTANT_REFERENCES) { onError("待添加图片和所选引用合并后超过 16 项，请先减少部分内容。"); return; }
            setReferencedIds([...new Set([...missingReferenceIds, ...ids])]);
            setCanvasReferenceIds([]);
            setPrompt((value) =>
              renumberDiscussion(removeReferenceMentions(
                value,
                assistantReferenceNodes,
                draftReferences.ids.filter((id) => !ids.includes(id)),
              ), discussionIds, ids),
            );
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
        <DesignRequirementsDrawer
          open={requirementsOpen}
          key={conversationId}
          hasDraftReferences={draftReferences.ids.length > 0}
          context={context}
          error={correctionError ?? contextError}
          graph={graph}
          saving={
            collaborationReadOnly || contextSaving || sending || pendingReply
          }
          onLocate={(id) => {
            onLocate(id);
            setRequirementsOpen(false);
          }}
          onUpdate={updateContext}
          onRetry={retryContext}
          onClose={() => setRequirementsOpen(false)}
        />
    </div></WarmTooltipGroup>
  );
}
