"use client";

import { useCallback, useRef, useState } from "react";
import { readSwatchColors } from "@fashion/shared";
import { useDraftScope, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { completeUpload, putOriginal, signImageUpload, waitForThumbnail } from "../file-upload-api";
import { isMaskCanvasDraft, type MaskCanvasDraft, type MaskCanvasHandle, type MaskCanvasState } from "../generation/MaskCanvas";
import type { ImageSize } from "./ImageViewer";
import type { useCanvasCommand } from "./use-canvas-command";
import { fetchWorkflow, type WorkflowNode } from "./workflow-api";
import { isWorkflowImageAsset } from "./workflow-graph";
import { useWorkspaceDraft } from "./workspace-drafts";
import { previousBrushDraft, useImageMarkup, type MarkupTool } from "./use-image-markup";

const MAX_MASK_DIMENSION = 2048;
const ERASE_PROMPT = "移除蒙版内的对象，自然补全背景，保留未涂抹区域的服装、纹理与光线。";
const emptyMask: MaskCanvasState = { coverage: 0, strokeCount: 0 };
// Use the existing draft shape so that prompts, brush settings and color references can be recovered.
const defaultOptions = { prompts: { inpaint: "", variation: "" }, preserve: "", paletteId: "", brushRatio: 0.06 };
const optionsBaseline = JSON.stringify(defaultOptions);

export type MaskedImageMode = "inpaint" | "erase";

function generationDimension(value: number) {
  return Math.min(MAX_MASK_DIMENSION, Math.max(256, Math.round(value / 8) * 8));
}

export function useMaskedImageEdit({
  assetId, projectId, size, swatches, command, locked, initialMarkupTool,
}: {
  assetId: string;
  projectId: string;
  size: ImageSize | null;
  swatches: readonly WorkflowNode[];
  command: ReturnType<typeof useCanvasCommand>;
  locked: boolean;
  initialMarkupTool?: MarkupTool | undefined;
}) {
  const [options, setOptions] = useState(defaultOptions);
  const markup = useImageMarkup(assetId, size, initialMarkupTool);
  const scope = useDraftScope();
  const [maskState, setMaskState] = useState(emptyMask);
  const [maskEpoch, setMaskEpoch] = useState(0);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const mask = useRef<MaskCanvasHandle>(null);
  const maskDraft = maskState.strokeCount ? maskState.draft ?? null : null;
  const optionsPersistence = usePersistentDraft({
    value: options, baseline: optionsBaseline, objectKey: `image-tools:${assetId}`, restore: setOptions,
  });
  const maskPersistence = usePersistentDraft<MaskCanvasDraft | null>({
    value: maskDraft,
    baseline: "null",
    objectKey: `image-erase-mask:${assetId}`,
    enabled: Boolean(size),
    migrate: () => previousBrushDraft(scope, assetId, size, false),
    restore: draft => {
      if (draft !== null && !isMaskCanvasDraft(draft)) {
        setRecoveryError("保存的选区暂时无法读取，请重新涂选区域。");
        return;
      }
      setRecoveryError(null);
      setMaskState(draft ? { coverage: 0, strokeCount: draft.strokes.length, draft } : emptyMask);
      setMaskEpoch(value => value + 1);
    },
  });
  const imageTooLarge = Boolean(size && Math.max(size.width, size.height) > MAX_MASK_DIMENSION);
  const canvasSize = !imageTooLarge && maskPersistence.ready && optionsPersistence.ready ? size : null;
  const matchesImage = Boolean(canvasSize && maskDraft && canvasSize.width === maskDraft.width && canvasSize.height === maskDraft.height);
  const updateMask = useCallback((next: MaskCanvasState) => {
    if (next.strokeCount) setRecoveryError(null);
    setMaskState(previous => {
      // Keep a recovered mask for a different source size until the user paints a new selection.
      if (!next.strokeCount && previous.strokeCount && previous.draft && next.draft
        && (previous.draft.width !== next.draft.width || previous.draft.height !== next.draft.height)) return previous;
      return next;
    });
  }, []);
  const { brushRatio, paletteId, prompts: { inpaint: prompt } } = options;
  const palettes = swatches.flatMap(node => {
    const colors = readSwatchColors(node.payload, node.title);
    return colors.length ? [{ id: node.id, title: node.title, colors }] : [];
  });
  const pendingPatch = command.pending !== null;
  useWorkspaceDraft("inpaint", { prompt, paletteId, brushRatio, marks: markup.marks, mask: maskDraft, pendingPatch },
    Boolean(prompt || paletteId || markup.marks.length || maskDraft || pendingPatch), locked);

  const submit = async (mode: MaskedImageMode | "view") => {
    const erasing = mode === "erase";
    const instruction = erasing ? ERASE_PROMPT : prompt.trim();
    try {
      let request = await command.getPending();
      if (!request) {
        if (!size || !markup.ready || !optionsPersistence.ready) throw new Error("原图尚未就绪");
        if (!instruction) throw new Error("请填写修改要求");
        const palette = palettes.find(entry => entry.id === paletteId);
        let parameters: Record<string, unknown> = {
          taskType: "i2i",
          ...(mode === "inpaint" && markup.marks.length ? { intent: "markup", annotations: markup.marks } : {}),
          ...(palette ? { referenceInputs: [{ nodeId: palette.id }] } : {}),
        };
        if (erasing) {
          const canvas = mask.current;
          if (!canvas || !matchesImage) throw new Error("请先涂抹要擦除的物件");
          setStage("正在准备选区…");
          const blob = await canvas.exportPng();
          setStage("正在上传选区…");
          const file = new File([blob], "擦除蒙版.png", { type: "image/png" });
          const signed = await signImageUpload(projectId, file);
          const processing = signed.upload
            ? await putOriginal(signed.upload, file)
                .catch((cause: unknown) => { throw new Error("选区上传失败，涂抹范围和说明已保留，请重试。", { cause }); })
                .then(() => completeUpload(signed.file.id))
            : signed.file;
          const reference = await waitForThumbnail(signed.file.id, processing);
          parameters = { taskType: "inpaint", intent: "erase", mask: { fileAssetId: reference.id } };
        }
        const latest = await fetchWorkflow(projectId);
        const source = latest.nodes.find(node => isWorkflowImageAsset(node) && node.payload.assetId === assetId);
        if (!source) throw new Error("找不到当前图片节点，无法建立修改分支");

        const scale = Math.min(MAX_MASK_DIMENSION / Math.max(size.width, size.height),
          Math.max(1, 256 / Math.min(size.width, size.height)));
        request = {
          type: "run_tool",
          toolKey: "edit_design",
          title: erasing ? "擦除选区" : `局部修改 ${instruction.slice(0, 42)}`,
          mutationId: crypto.randomUUID(),
          parameters: {
            ...parameters,
            prompt: instruction,
            width: generationDimension(size.width * scale),
            height: generationDimension(size.height * scale),
          },
          inputs: [{ nodeId: source.id, port: "source" }, ...(!erasing && palette ? [{ nodeId: palette.id, port: "reference" as const }] : [])],
        };
      }
      setStage("正在提交任务…");
      return await command.execute(request);
    } finally {
      setStage(null);
    }
  };

  return {
    mask, maskEpoch, canvasSize, updateMask, markup, markupReady: Boolean(size && markup.ready && optionsPersistence.ready),
    initialDraft: matchesImage ? maskDraft ?? undefined : undefined,
    hasSelection: matchesImage, coverage: maskState.coverage,
    clearErase: () => {
      void maskPersistence.acknowledge(maskDraft);
      setMaskState(emptyMask); setRecoveryError(null); setMaskEpoch(value => value + 1);
    },
    stage, prompt, brushRatio, paletteId, palettes,
    problem: imageTooLarge ? `原图尺寸超过选区工具上限 ${MAX_MASK_DIMENSION} × ${MAX_MASK_DIMENSION}`
      : recoveryError ?? (canvasSize && maskDraft && !matchesImage ? "原图尺寸与保存的选区不同，请重新涂选区域。" : null),
    setBrushRatio: (value: number) => setOptions(previous => ({ ...previous, brushRatio: value })),
    setPrompt: (value: string) => setOptions(previous => ({ ...previous, prompts: { ...previous.prompts, inpaint: value } })),
    setPaletteId: (value: string) => setOptions(previous => ({ ...previous, paletteId: value })),
    checkpoint: (requireSaved = false) => Promise.all([
      optionsPersistence.checkpoint(options, optionsBaseline, requireSaved),
      maskPersistence.checkpoint(maskDraft, "null", requireSaved),
      markup.checkpoint(requireSaved),
    ]),
    submit,
  };
}
