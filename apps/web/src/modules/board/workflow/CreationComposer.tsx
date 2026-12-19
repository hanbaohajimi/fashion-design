"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { canvasCreationDraftSchema, emptyCanvasCreationDraft, missingReferenceMark, numberCreationDraft, type CanvasCreation, type CanvasCreationDraft, type CreationInputBinding, type CreationResultView } from "@fashion/shared";
import { createImeGuard } from "../../../components/assistant-ime";
import { useAssistantWindow } from "../../../components/AssistantWindow";
import { fitComposerBesideAssistant, type ScreenRect } from "./creation-layout";
import { isUnacceptedCreationRun } from "./canvas-api";
import { VoicePill } from "../../../components/VoicePill";
import { insertDictation, type DictationAnchor } from "../../../components/browser-voice";
import { useDraftScope, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { draftRepository, sameDraftBaseline, serializeDraft } from "../../../components/drafts/draft-repository";
import type { WorkflowGraph, WorkflowNode } from "./workflow-api";
import { displayNodeTitle, nodeImageUrl } from "./workflow-graph";
import styles from "./creation-workspace.module.css";
import { RadioGroup, Tooltip } from "../../../components/ui";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { creationReferenceView, referenceNumbersFor } from "./creation-reference";
import { AssistantReferencePreview, referenceLabel } from "./AssistantReferencePreview";
import referenceStyles from "./assistant-redesign.module.css";
import WarmTooltip, { TooltipButton } from "../../../components/WarmTooltip";
import { CanvasAction } from "./CanvasAction";
import { CanvasUploadProgress } from "./CanvasUploadProgress";
import { useCanvasUploadBatch, type CanvasUploadAttempt, type CanvasUploadCache } from "./use-canvas-upload-batch";

const aspectOptions = [
  { value: "768:1024", label: "3:4" }, { value: "1024:1024", label: "1:1" }, { value: "1024:768", label: "4:3" },
  { value: "1536:864", label: "16:9" }, { value: "864:1536", label: "9:16" },
];
const qualityOptions = [{ value: "auto", label: "自动" }, { value: "low", label: "快速" }, { value: "medium", label: "标准" }, { value: "high", label: "高清" }];
const countOptions = [1, 2, 3, 4].map(count => ({ value: String(count), label: count + "张" }));

export function nodeInput(node: WorkflowNode): CreationInputBinding {
  return { id: crypto.randomUUID(), nodeId: node.id, ...(typeof node.payload.assetId === "string" ? { assetId: node.payload.assetId } : {}) };
}

export interface CreationComposerHandle { targetKey: string; openReferences: () => void; openUpload: () => void; focusPrompt: () => void; checkpoint: (draft: CanvasCreationDraft, baseline?: string) => Promise<void>; setRevision: (revision: number) => void; captureAssistantDraft: () => { draft: CanvasCreationDraft; revision: number | undefined }; acknowledgeAssistantDraft: (draft: CanvasCreationDraft, revision: number) => Promise<void> }
interface ResultEditing {
  key: string;
  baseline: CanvasCreationDraft;
  recoverOriginal: (() => CanvasCreationDraft | undefined) | undefined;
  onOriginalRecovered: () => void;
  regenerate: (() => Promise<void>) | undefined;
  submit: (draft: CanvasCreationDraft, execute: boolean, acknowledge: () => Promise<void>) => Promise<void>;
}

interface Props {
  ref?: Ref<CreationComposerHandle> | undefined;
  creation: CanvasCreation | undefined;
  source: WorkflowNode | undefined;
  resultEditing?: ResultEditing | undefined;
  value: CanvasCreationDraft | undefined;
  graph: WorkflowGraph;
  canEdit: boolean;
  pending: boolean;
  submitting: boolean;
  pendingSave: boolean;
  onRetrySave: () => Promise<void>;
  style: CSSProperties;
  bottomLimit?: number | undefined;
  onChange: (draft: CanvasCreationDraft) => void;
  onSave: (draft: CanvasCreationDraft, revision?: number) => Promise<void>;
  onGenerate: (draft: CanvasCreationDraft, revision?: number) => Promise<void>;
  onUpload: (attempt: CanvasUploadAttempt) => Promise<CreationInputBinding>;
  uploadCache?: CanvasUploadCache;
  onDraftState?: (state: { key: string; ready: boolean }) => void;
  creations?: readonly CanvasCreation[];
  onVisitReference?: ((nodeId: string) => boolean) | undefined;
  onPreviewReference?: (view: CreationResultView, actions: { insert: () => void; remove?: (() => void) | undefined }) => void;
}

export function CreationComposer({ ref, creation, source, resultEditing, value, graph, canEdit, pending, submitting, pendingSave, onRetrySave, style, bottomLimit, onChange, onSave, onGenerate, onUpload, uploadCache, onDraftState, creations = [], onVisitReference, onPreviewReference }: Props) {
  const [initial] = useState(() => value ?? resultEditing?.baseline ?? creation?.draft ?? (() => {
    const draft = emptyCanvasCreationDraft();
    if (source) { const input = nodeInput(source); draft.inputs.push(input); draft.basedOnInputId = nodeImageUrl(source) ? input.id : null; }
    return draft;
  })());
  const [localDraft, setLocalDraft] = useState(initial);
  const stored = value ?? localDraft;
  const numbers = referenceNumbersFor(stored.inputs, graph, creations);
  const draft = stored.promptReferences ? numberCreationDraft(stored, numbers) : stored;
  const missingReference = draft.prompt.includes(missingReferenceMark);
  const promptTooLong = draft.prompt.length > 4000;
  const currentAspect = draft.parameters.width + ":" + draft.parameters.height;
  const aspects = aspectOptions.some(option => option.value === currentAspect) ? aspectOptions
    : [{ value: currentAspect, label: draft.parameters.width + "×" + draft.parameters.height }, ...aspectOptions];
  const latestDraft = useRef(draft);
  useLayoutEffect(() => { latestDraft.current = draft; }, [draft]);
  const baseline = serializeDraft(resultEditing?.baseline ?? creation?.draft ?? initial);
  const revision = useRef(creation?.revision);
  const [otherBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [query, setQuery] = useState("");
  const [activeOption, setActiveOption] = useState(0);
  const [mention, setMention] = useState<{ start: number; end: number } | null>(null);
  const [settings, setSettings] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const surface = useRef<HTMLElement>(null);
  const floatingSurface = useAssistantWindow()?.floatingSurface;
  const [space, setSpace] = useState<{ width: number; assistant: ScreenRect } | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = surface.current;
    const dialog = floatingSurface?.current;
    if (!element || (!dialog && bottomLimit === undefined)) return;
    // Measure in the same coordinates as the artwork. Panning only changes
    // style.left and style.top and must not force a layout read each frame.
    const parent = element.offsetParent;
    const measureAssistant = () => {
      if (!dialog || !parent || dialog.hasAttribute("data-adjusting")) return;
      const box = parent.getBoundingClientRect();
      const panel = dialog.getBoundingClientRect();
      setSpace({ width: box.width, assistant: {
        x: panel.left - box.left, y: panel.top - box.top, w: panel.width, h: panel.height,
      } });
    };
    setHeight(element.offsetHeight);
    measureAssistant();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === parent) measureAssistant();
        else setHeight(entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight);
      }
    });
    resize?.observe(element);
    if (dialog && parent) resize?.observe(parent);
    const move = dialog ? new MutationObserver(measureAssistant) : null;
    if (dialog) move?.observe(dialog, { attributeFilter: ["style", "data-adjusting"] });
    return () => { resize?.disconnect(); move?.disconnect(); };
  }, [bottomLimit, floatingSurface]);
  const settingsId = useId();
  const settingsPanel = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (settings) settingsPanel.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true }); }, [settings]);
  useEffect(() => {
    if (!settings) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !settingsPanel.current?.contains(event.target) && !settingsTrigger.current?.contains(event.target)) setSettings(false); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [settings]);
  const input = useRef<HTMLTextAreaElement>(null);
  const [voiceFeedback, setVoiceFeedback] = useState<HTMLDivElement | null>(null);
  const voiceAnchor = useRef<DictationAnchor>({ value: "", start: 0, end: 0 });
  const [voiceBusy, setVoiceBusy] = useState(false);
  const draftScope = useDraftScope();
  const files = useRef<HTMLInputElement>(null);
  const ime = useRef(createImeGuard());
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!settings && !expanded) return;
    const closePanel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || voiceBusy) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (settings) { setSettings(false); settingsTrigger.current?.focus({ preventScroll: true }); }
      else { setExpanded(false); input.current?.focus({ preventScroll: true }); }
    };
    window.addEventListener("keydown", closePanel, true);
    return () => window.removeEventListener("keydown", closePanel, true);
  }, [settings, expanded, voiceBusy]);
  const change = (next: CanvasCreationDraft, restoring = false) => {
    if (serializeDraft(latestDraft.current) === baseline) revision.current = creation?.revision;
    const previous = latestDraft.current;
    const nextNumbers = referenceNumbersFor(next.inputs, graph, creations);
    const oldNumbers = restoring ? next.promptReferences : next.prompt === previous.prompt
      ? previous.promptReferences ?? referenceNumbersFor(previous.inputs, graph, creations) : {};
    next = numberCreationDraft(next, nextNumbers, oldNumbers ?? nextNumbers);
    latestDraft.current = next;
    setLocalDraft(next); onChange(next);
  };
  const migrateOriginalDraft = resultEditing?.recoverOriginal && creation && draftScope ? async () => {
    const key = JSON.stringify([draftScope.accountId, draftScope.projectId, draftScope.editor, `creation:${creation.id}`]);
    const record = await draftRepository.read<CanvasCreationDraft>(key);
    const parsed = canvasCreationDraftSchema.safeParse(record?.value);
    const original = creation.draft;
    const originalBaseline = JSON.stringify(original);
    const local = resultEditing.recoverOriginal?.();
    const recovered = local && !sameDraftBaseline(originalBaseline, JSON.stringify(local))
      ? local : record && parsed.success && sameDraftBaseline(record.baseline, originalBaseline) ? parsed.data : undefined;
    if (!recovered || sameDraftBaseline(originalBaseline, JSON.stringify(recovered))) return;
    const next = {
      ...resultEditing.baseline,
      prompt: recovered.prompt !== original.prompt ? recovered.prompt : "",
      parameters: sameDraftBaseline(JSON.stringify(recovered.parameters), JSON.stringify(original.parameters))
        ? resultEditing.baseline.parameters : recovered.parameters,
      inputs: [...resultEditing.baseline.inputs, ...recovered.inputs.filter(input =>
        !original.inputs.some(previous => previous.id === input.id) && input.nodeId !== resultEditing.baseline.inputs[0]?.nodeId,
      )],
    };
    return {
      value: numberCreationDraft(next, referenceNumbersFor(next.inputs, graph, creations),
        recovered.promptReferences ?? referenceNumbersFor(recovered.inputs, graph, creations)),
      finish: async () => {
        resultEditing.onOriginalRecovered();
        if (record && sameDraftBaseline(JSON.stringify(record.value), JSON.stringify(recovered))) {
          await draftRepository.remove(key, record.revision, record.value);
        }
      },
    };
  } : undefined;
  const recovery = usePersistentDraft({ value: draft, restore: saved => change(saved, true), baseline, objectKey: `creation:${resultEditing?.key ?? creation?.id ?? `source:${source?.id ?? "new"}`}`, enabled: canEdit, migrate: migrateOriginalDraft, reportStorageFailure: "dirty" });
  const ownResults = new Set(creation?.runs.flatMap((run) => run.results.map((result) => result.nodeId)) ?? []);
  const referenceNodes = graph.nodes.filter((node) => !ownResults.has(node.id) && node.kind === "asset" && node.type !== "legacy" && node.type !== "media" && node.status !== "proposed");
  const available = referenceNodes.filter(node => !query || `${displayNodeTitle(node)} ${node.title}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const candidates = available.slice(0, 60);
  const uploadTarget = resultEditing?.key ?? creation?.id ?? source?.id ?? "new";
  const uploads = useCanvasUploadBatch(draftScope ? JSON.stringify(["canvas-upload", draftScope.accountId, graph.projectId, "composer", uploadTarget]) : null,
    uploadCache, async attempt => {
      if (!canEdit || !recovery.ready || recovery.conflict) throw new Error("请先恢复可编辑的创作草稿");
      if (!attempt.row.command && !attempt.row.nodeId && latestDraft.current.inputs.length >= 16) {
        throw new Error("当前已有16项引用，请移除一项后继续，或跳过这个文件。");
      }
      const binding = await onUpload(attempt);
      attempt.signal.throwIfAborted();
      const current = latestDraft.current;
      if (!current.inputs.some(input => input.nodeId === binding.nodeId)) {
        if (current.inputs.length >= 16) throw new Error("素材已放入画布。请先移除一个引用，再继续导入。");
        change({ ...current, inputs: [...current.inputs, binding] });
      }
      if (draftScope) await recovery.checkpoint(latestDraft.current, baseline);
    });
  const busy = otherBusy || Boolean(uploads.active);
  const runActive = (!resultEditing || Boolean(resultEditing.regenerate)) &&
    creation?.runs.some((run) => ["preparing", "queued", "running"].includes(run.status));
  const transform = draft.operation?.toolKey === "transform_image";
  const maskedEdit = draft.operation?.parameters.taskType === "inpaint";
  const imageGeneration = Boolean(resultEditing) || !creation || creation.module === "image";
  const hasPrompt = Boolean(draft.prompt.trim());
  const regenerateResult = pending || !hasPrompt ? resultEditing?.regenerate : undefined;
  const modifyingResult = resultEditing && !regenerateResult;
  const actionLabel = transform || regenerateResult && creation?.draft.operation?.toolKey === "transform_image"
    ? "处理" : creation?.module === "text" ? "起草" : "生成";
  const hasGenerated = creation?.runs.some(run => creation.module !== "text" || run.draft.textMode !== "manual");
  const submitLabel = busy || submitting ? "正在提交" : pending ? "确认上次提交" : runActive ? `${actionLabel}中` : modifyingResult ? "修改图片" : hasGenerated ? `重新${actionLabel}` : actionLabel;
  const canSubmit = pending || !missingReference && !promptTooLong && (regenerateResult ? Boolean(creation?.draft.prompt.trim()) : hasPrompt);
  const ratio = ({ "768:1024": "3:4", "1024:1024": "1:1", "1024:768": "4:3", "1536:864": "16:9", "864:1536": "9:16" } as Record<string, string>)[`${draft.parameters.width}:${draft.parameters.height}`] ?? `${draft.parameters.width}×${draft.parameters.height}`;
  const qualityLabel = { auto: "自动", low: "快速", medium: "标准", high: "高清" }[draft.parameters.quality];
  const targetKey = creation?.id ?? source?.id ?? "";
  useImperativeHandle(ref, () => ({ targetKey, openReferences: () => { if (canEdit && !transform && !maskedEdit) { setPicker(true); setMention(null); setQuery(""); } }, openUpload: () => { if (canEdit && !transform && !maskedEdit) files.current?.click(); }, focusPrompt: () => input.current?.focus({ preventScroll: true }), checkpoint: async (value, nextBaseline) => { if (!resultEditing) await recovery.checkpoint(value, nextBaseline ?? baseline); }, setRevision: value => { revision.current = value; },
    captureAssistantDraft: () => {
      if (canEdit && !recovery.ready || recovery.conflict || flight.current || busy || voiceBusy) throw new Error("当前创作草稿尚在恢复、上传或保存，请完成后再发送给助手。");
      const captured = resultEditing && creation ? creation.draft : latestDraft.current;
      return { draft: numberCreationDraft(structuredClone(captured), referenceNumbersFor(captured.inputs, graph, creations)), revision: resultEditing ? creation?.revision : revision.current ?? creation?.revision };
    },
    acknowledgeAssistantDraft: async (value, savedRevision) => { revision.current = savedRevision; if (!resultEditing) await recovery.acknowledge(value); },
  }), [canEdit, maskedEdit, targetKey, transform, recovery, baseline, busy, voiceBusy, creation, resultEditing, graph, creations]);
  const disabled = !canEdit || busy || !recovery.ready || Boolean(recovery.conflict);
  useEffect(() => { onDraftState?.({ key: targetKey, ready: !disabled }); }, [onDraftState, targetKey, disabled]);
  const addReference = (node: WorkflowNode) => {
    const present = draft.inputs.findIndex((binding) => binding.nodeId === node.id);
    if (present < 0 && draft.inputs.length >= 16) { setError("每次最多引用16项素材"); return; }
    const next = present < 0 ? { ...draft, inputs: [...draft.inputs, nodeInput(node)] } : { ...draft };
    if (mention) {
      const token = Object.keys(referenceNumbersFor(next.inputs, graph, creations))[present < 0 ? next.inputs.length - 1 : present];
      if (!token) { setError("素材已变化，请重新选择引用。"); return; }
      next.prompt = `${draft.prompt.slice(0, mention.start)}${token}${draft.prompt.slice(mention.end)}`;
      if (next.prompt.length > 4000) { setError("输入已到上限，请先缩短正文。"); return; }
      const caret = mention.start + token.length;
      requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(caret, caret); });
    }
    change({ ...next }); setPicker(false); setMention(null); setQuery("");
  };
  const insertReference = (bindingId: string) => {
    const draft = latestDraft.current;
    const index = draft.inputs.findIndex(input => input.id === bindingId);
    if (index < 0) { setError("这项引用已被移除，请重新选择"); return; }
    const start = mention?.start ?? input.current?.selectionStart ?? draft.prompt.length;
    const end = mention?.end ?? input.current?.selectionEnd ?? draft.prompt.length;
    const token = Object.keys(referenceNumbersFor(draft.inputs, graph, creations))[index];
    if (!token) { setError("素材已变化，请重新选择引用。"); return; }
    const prompt = draft.prompt.slice(0, start) + token + draft.prompt.slice(end);
    if (prompt.length > 4000) { setError("输入已到上限，请先缩短正文。"); return; }
    change({ ...draft, prompt }); setPicker(false); setMention(null);
    requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(start + token.length, start + token.length); });
  };
  const submit = async (execute: boolean) => {
    if (flight.current || disabled || voiceBusy || execute && (!canSubmit || submitting || !pending && runActive)) return;
    flight.current = true; setBusy(true); setError(null);
    const submitted = numberCreationDraft(structuredClone(draft), numbers);
    try {
      if (execute && regenerateResult) {
        await regenerateResult();
        return;
      }
      await recovery.checkpoint(submitted, baseline);
      if (resultEditing) {
        const acknowledge = await recovery.captureAcknowledgement(submitted);
        await resultEditing.submit(submitted, execute, acknowledge);
        return;
      }
      if (execute) await onGenerate(submitted, revision.current);
      else await onSave(submitted, revision.current);
      if (mounted.current && (!execute || !pending)) { revision.current = undefined; await recovery.acknowledge(submitted); }
    } catch (cause) {
      if (mounted.current) {
        if (isUnacceptedCreationRun(cause)) revision.current = undefined;
        setError(cause instanceof Error ? cause.message : "操作失败，输入已保留");
      }
    }
    finally { flight.current = false; if (mounted.current) setBusy(false); }
  };
  const top = typeof style.top === "number" && bottomLimit !== undefined && height
    ? Math.max(0, Math.min(style.top, bottomLimit - height)) : style.top;
  const placement = expanded
    ? { ...style, top: 80, left: 20, width: "calc(100% - 40px)", height: "calc(100% - 176px)" }
    : { ...style, top };
  const fit = floatingSurface && space && typeof style.left === "number" && typeof style.width === "number" && typeof top === "number"
    ? fitComposerBesideAssistant(expanded
      ? { x: 20, y: 80, w: space.width - 40, h: height }
      : { x: style.left, y: top, w: style.width, h: height }, space.assistant, expanded)
    : null;
  return <section ref={surface} className={styles.composer} style={fit ? { ...placement, ...fit } : placement} aria-label={creation?.module === "text" ? "文本创作框" : "图片创作框"} data-expanded={expanded} data-voice-active={voiceBusy || undefined} data-guide="workspace-creation" onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape" && settings) { event.preventDefault(); setSettings(false); settingsTrigger.current?.focus({ preventScroll: true }); } else if (event.key === "Escape" && expanded) { event.preventDefault(); setExpanded(false); } }}>
    <div className={styles.composerActions}>
      <CanvasAction className={styles.referenceChip} label="上传参考" text="上传" icon="add" disabled={disabled || transform || maskedEdit} onClick={() => files.current?.click()} />
      <CanvasAction className={styles.referenceChip} label="画布参考" text="画布参考" icon="reference" disabled={disabled || transform || maskedEdit} aria-expanded={picker} onClick={() => { setPicker(!picker); setMention(null); setQuery(""); }} />
      {creation ? <CanvasAction label="保存要求" icon="save" disabled={disabled || voiceBusy || promptTooLong || Boolean(resultEditing && !hasPrompt) || serializeDraft(draft) === baseline} onClick={() => void submit(false)} /> : null}
      <span className={styles.composerExpand}><CanvasAction label={expanded ? "收起创作框" : "展开创作框"} icon={expanded ? "collapse" : "expand"} aria-expanded={expanded} onClick={() => setExpanded(value => !value)} /></span>
    </div>
    {draft.inputs.length ? <ol className={styles.referenceThumbnails} aria-label="本次输入素材">{draft.inputs.map((binding, index) => {
      const view = creationReferenceView(binding, graph, creations);
      const token = Object.keys(numbers)[index] ?? `素材${index + 1}`;
      const fixedSource = resultEditing?.baseline.basedOnInputId === binding.id;
      const remove = () => { const current = latestDraft.current; change({ ...current, inputs: current.inputs.filter(item => item.id !== binding.id), basedOnInputId: current.basedOnInputId === binding.id ? null : current.basedOnInputId }); };
      const preview = () => onPreviewReference?.(view, { insert: () => insertReference(binding.id), remove: disabled || transform || maskedEdit || fixedSource ? undefined : remove });
      return <li key={binding.id} data-creation-reference={binding.id}>
        <Tooltip closeOnClick className={referenceStyles.imageTooltip} content={view.imageUrl ? <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={view.imageUrl} alt={view.title} /><span>双击定位到画布</span>
        </> : view.title}><button className={styles.referenceThumbnail} type="button" aria-label={`${token} ${fixedSource ? "原图 " : ""}${view.title}`} onClick={event => { if (event.detail === 0 || matchMedia("(hover: none), (pointer: coarse), (max-width: 767px)").matches) preview(); }} onDoubleClick={event => { event.stopPropagation(); if (!onVisitReference?.(view.nodeId)) preview(); }} onContextMenu={event => { event.preventDefault(); preview(); }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {view.imageUrl ? <img src={view.imageUrl} alt="" /> : <WorkspaceIcon name="requirements" />}
          <span className={referenceStyles.referenceNumber}>{token.replace("图", "").replace("素材", "参")}</span>
        </button></Tooltip>
        {fixedSource ? null : <TooltipButton title={`移除${token}`} className={styles.referenceRemove} type="button" aria-label={`移除${token}`} disabled={disabled || transform || maskedEdit} onClick={remove}><WorkspaceIcon name="close" /></TooltipButton>}
        <TooltipButton title={`插入${token}引用`} className={styles.referenceMention} type="button" aria-label={`插入${token}引用`} disabled={disabled || transform} onClick={() => insertReference(binding.id)}><WorkspaceIcon name="mention" /></TooltipButton>
      </li>;
    })}</ol> : null}
    <div ref={setVoiceFeedback} className={styles.voiceFeedback} />
    <textarea ref={input} aria-label="本次创作要求" value={draft.prompt} readOnly={transform} disabled={!canEdit || !recovery.ready} maxLength={4000} placeholder={resultEditing?.regenerate ? "描述这张图要改哪里，留空按原要求重新生成…" : resultEditing ? "描述这张图要改哪里…" : creation?.module === "text" ? "描述要起草的文字，或选择参考后输入改写要求…" : "描述想创作的画面，或对参考图片提出修改要求…"}
      onCompositionStart={() => ime.current.start()} onCompositionEnd={() => ime.current.end()}
      onChange={(event) => {
        const prompt = event.currentTarget.value;
        change({ ...draft, prompt });
        const end = event.currentTarget.selectionStart;
        const found = prompt.slice(0, end).match(/(?:^|[^\w@])@([^@\s]*)$/u);
        if (found) { setMention({ start: end - (found[1]?.length ?? 0) - 1, end }); setQuery(found[1] ?? ""); setPicker(true); setActiveOption(0); }
        else if (mention) { setMention(null); setPicker(false); }
      }}
      onKeyDown={(event) => {
        if (["Control", "Meta", "Alt", "Shift"].includes(event.key)) return;
        if (ime.current.blocks(event.nativeEvent)) return;
        if (picker && mention) {
          if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); setActiveOption((index) => Math.max(0, Math.min(candidates.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))); }
          if (event.key === "Escape") { event.preventDefault(); setPicker(false); setMention(null); }
          if (["Enter", "Tab"].includes(event.key)) { event.preventDefault(); const node = candidates[activeOption]; if (node) addReference(node); }
          return;
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit(true); }
      }} />
    {promptTooLong ? <p className={styles.error} role="status">调整引用后共 {draft.prompt.length} 个字符，请缩短到 4000 个字符以内。</p> : null}
    {missingReference ? <div className={styles.referenceRepair} role="status"><span>补选素材，或删除正文中的“{missingReferenceMark}”。</span>
      <button type="button" disabled={disabled} onClick={() => {
        const start = draft.prompt.indexOf(missingReferenceMark);
        setMention({ start, end: start + missingReferenceMark.length }); setQuery(""); setActiveOption(0); setPicker(true);
      }}>补选引用</button>
    </div> : null}
    {picker ? <div className={styles.referencePicker}>
      <div><input aria-label="搜索画布素材" value={query} onChange={(event) => { setQuery(event.target.value); setActiveOption(0); }} /><TooltipButton type="button" aria-label="关闭素材选择" onClick={() => { setPicker(false); setMention(null); }}>×</TooltipButton></div>
      <div role="listbox" aria-label="可引用素材">{candidates.map((node, index) => <button type="button" role="option" aria-selected={index === activeOption} key={node.id} onClick={() => addReference(node)}><AssistantReferencePreview node={node} compact /><span>{referenceLabel(node, referenceNodes)}</span></button>)}{!candidates.length ? <p>没有匹配的素材</p> : null}</div>
    </div> : null}
    <div className={styles.composerFooter}>
      <span className={styles.creationKind}><WorkspaceIcon name={imageGeneration ? "image" : "requirements"} /><span>{resultEditing ? "图片修改" : imageGeneration ? "图片创作" : "文本起草"}</span></span>
      {imageGeneration ? <button ref={settingsTrigger} className={styles.parameterTrigger} aria-label="生成参数" type="button" disabled={transform || voiceBusy} aria-expanded={settings} aria-controls={settings ? settingsId : undefined} onClick={() => setSettings(!settings)}><WorkspaceIcon name="frame" /><span>{ratio}</span><span className={styles.qualityValue}>{qualityLabel}</span><span>{draft.parameters.count}张</span><WorkspaceIcon name="chevron" /></button> : null}
      <span className={styles.footerSpacer} />
      <VoicePill scopeKey={`${draftScope?.accountId ?? "anonymous"}:${graph.projectId}:${targetKey}`} disabled={disabled || transform} feedbackHost={voiceFeedback} onPhaseChange={setVoiceBusy}
        onStart={() => { const field = input.current; voiceAnchor.current = { value: field?.value ?? draft.prompt, start: field?.selectionStart ?? draft.prompt.length, end: field?.selectionEnd ?? draft.prompt.length }; }}
        onCommit={text => {
          const result = insertDictation(input.current?.value ?? draft.prompt, voiceAnchor.current, text, 4000);
          if (!result) return "语音文字超出输入上限，已保留识别结果。精简草稿后可再次加入。";
          change({ ...latestDraft.current, prompt: result.value });
          requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(result.caret, result.caret); });
          return null;
        }} />

      <WarmTooltip content={submitLabel} shortcut="Ctrl ↵"><button type="button" className={styles.generate} aria-label={submitLabel} aria-busy={busy || submitting || runActive || undefined} disabled={disabled || voiceBusy || submitting || !canSubmit || !pending && runActive} onClick={() => void submit(true)}><WorkspaceIcon name={busy || submitting || runActive ? "spinner" : "send"} /></button></WarmTooltip>
      <span className={styles.srOnly} role="status">{busy || submitting || runActive ? submitLabel : ""}</span>
    </div>
    {settings && imageGeneration ? <div ref={settingsPanel} id={settingsId} role="group" className={styles.settings} aria-label="生成参数" onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !settingsTrigger.current?.contains(event.relatedTarget)) setSettings(false); }}>
      <div className={styles.settingRow}><span>画面比例</span>
        <RadioGroup aria-label="画面比例" value={currentAspect} options={aspects} onValueChange={value => {
          const [width, height] = value.split(":").map(Number);
          if (width && height) change({ ...draft, parameters: { ...draft.parameters, width, height } });
        }} /></div>
      <div className={styles.settingRow}><span>质量</span><RadioGroup aria-label="质量" value={draft.parameters.quality} options={qualityOptions}
        onValueChange={quality => change({ ...draft, parameters: { ...draft.parameters, quality: quality as CanvasCreationDraft["parameters"]["quality"] } })} /></div>
      <div className={styles.settingRow}><span>数量</span><RadioGroup aria-label="数量" value={String(draft.parameters.count)} options={countOptions}
        onValueChange={count => change({ ...draft, parameters: { ...draft.parameters, count: Number(count) } })} /></div>
    </div> : null}
    {error ? <p role="alert" className={styles.error}>{error}</p> : null}
    {pendingSave && !busy ? <button type="button" onClick={() => { setBusy(true); void onRetrySave().then(() => { revision.current = undefined; setError(null); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "保存回执仍未确认")).finally(() => setBusy(false)); }}>确认上次保存，保留当前输入</button> : null}
    {uploads.rows.length > 0 && <CanvasUploadProgress batch={uploads} disabled={!canEdit || !recovery.ready || Boolean(recovery.conflict) || otherBusy} />}
    <input ref={files} type="file" aria-label="上传创作参考图" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple hidden onChange={(event) => {
      const selected = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = "";
      if (disabled) return;
      setError(null); uploads.select(selected);
    }} />
  </section>;
}
