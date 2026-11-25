import type {
  CanvasCreation,
  CanvasCreationDraft,
  CreationInputBinding,
  CreationResultView,
} from "@fashion/shared";
import type { WorkflowGraph } from "./workflow-api";
import { nodeImageUrl } from "./workflow-graph";
import { creationReferenceNumbers, isNumberedImage, numberCreationDraft } from "@fashion/shared";

export function referenceNumbersFor(inputs: readonly CreationInputBinding[], graph: WorkflowGraph, creations: readonly CanvasCreation[]) {
  return creationReferenceNumbers(inputs, input => isNumberedImage(input,
    graph.nodes.find(node => node.id === input.nodeId)?.payload ?? {}, creations.find(item => item.id === input.creationId)?.module));
}

export function removeRejectedConnection(draft: CanvasCreationDraft, inputId: string, graph: WorkflowGraph, creations: readonly CanvasCreation[]) {
  const inputs = draft.inputs.filter(input => input.id !== inputId);
  if (inputs.length === draft.inputs.length) return draft;
  return numberCreationDraft(
    { ...draft, inputs, basedOnInputId: draft.basedOnInputId === inputId ? null : draft.basedOnInputId },
    referenceNumbersFor(inputs, graph, creations),
    draft.promptReferences ?? referenceNumbersFor(draft.inputs, graph, creations),
  );
}

/** Frozen references retain their asset; upstream bindings display the current real result. */
export function creationReferenceView(
  binding: CreationInputBinding,
  graph: WorkflowGraph,
  creations: readonly CanvasCreation[],
): CreationResultView {
  const node = graph.nodes.find((item) => item.id === binding.nodeId);
  const creation = creations.find((item) => item.id === binding.creationId);
  const result = binding.nodeId && creation ? creation.runs.flatMap(run => run.results).find(result => result.nodeId === binding.nodeId) : binding.assetId
    ? creation?.runs
        .flatMap((run) => run.results)
        .find((item) => item.assetId === binding.assetId)
    : creation?.currentResult;
  if (result) return result;
  const assetId =
    binding.assetId ??
    (typeof node?.payload.assetId === "string" ? node.payload.assetId : null);
  return {
    nodeId:
      binding.assetId && node?.payload.assetId !== binding.assetId
        ? ""
        : (node?.id ?? binding.creationId ?? ""),
    assetId,
    title: node?.title ?? creation?.title ?? "引用素材",
    imageUrl:
      binding.assetId && node?.payload.assetId !== binding.assetId
        ? `/api/design-assets/${encodeURIComponent(binding.assetId)}/content`
        : node
          ? nodeImageUrl(node)
          : assetId
            ? `/api/design-assets/${encodeURIComponent(assetId)}/content`
            : null,
    text:
      typeof node?.payload.text === "string"
        ? node.payload.text
        : creation && !creation.currentResult
          ? "这项创作尚无可用结果。"
          : null,
    width: typeof node?.payload.width === "number" ? node.payload.width : null,
    height:
      typeof node?.payload.height === "number" ? node.payload.height : null,
  };
}
