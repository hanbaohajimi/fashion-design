export type WorkflowConnectionPort = "reference" | "source";

const referenceTypes = new Set([
  "reference_text", "reference_image", "swatch", "sketch", "fabric", "legacy", "candidate",
]);
const imageTypes = new Set(["candidate", "reference_image", "sketch"]);

/** The same input contract is used by the canvas and API. Order expresses preference. */
export function workflowInputPorts(materialType: string, toolType: string): readonly WorkflowConnectionPort[] {
  if (toolType === "transform_image") return imageTypes.has(materialType) ? ["source"] : [];
  if (toolType === "edit_design" && imageTypes.has(materialType)) return ["source", "reference"];
  if (toolType === "restore_version" && imageTypes.has(materialType)) return ["source", "reference"];
  if (toolType === "generate_text" || toolType === "generate_design" || toolType === "edit_design" || toolType === "restore_version") {
    return referenceTypes.has(materialType) ? ["reference"] : [];
  }
  return [];
}

export function isWorkflowInputPort(
  assetType: string,
  toolType: string,
  port: string,
): boolean {
  return workflowInputPorts(assetType, toolType).some(
    (value) => value === port,
  );
}

interface InputEdge {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly targetPort: string;
}

/** Validate the final graph, excluding the edge being replaced. */
export function workflowInputConnectionError(
  assetType: string,
  toolType: string,
  proposed: InputEdge,
  edges: readonly InputEdge[],
): string | null {
  if (!isWorkflowInputPort(assetType, toolType, proposed.targetPort))
    return "这类素材不能作为该工具的输入";
  let targetHasSource = false;
  let targetHasOutputs = false;
  for (const edge of edges) {
    if (edge.sourceNodeId === proposed.targetNodeId) targetHasOutputs = true;
    if (edge.targetNodeId !== proposed.targetNodeId) continue;
    if (edge.sourceNodeId === proposed.sourceNodeId && edge.targetPort === proposed.targetPort)
      return "这条连接已存在";
    if (edge.targetPort === "source") targetHasSource = true;
  }
  if (proposed.targetPort === "source" && targetHasSource)
    return "原图只能连接一个，请选择已有连线后更换原图";
  if (proposed.sourceNodeId === proposed.targetNodeId)
    return "这条连接会形成循环，请从新分支继续";
  if (!targetHasOutputs) return null;
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = outgoing.get(edge.sourceNodeId);
    if (targets) targets.push(edge.targetNodeId);
    else outgoing.set(edge.sourceNodeId, [edge.targetNodeId]);
  }
  const stack = [proposed.targetNodeId];
  const visited = new Set<string>();
  while (stack.length) {
    const id = stack.pop();
    if (!id) continue;
    if (id === proposed.sourceNodeId)
      return "这条连接会形成循环，请从新分支继续";
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of outgoing.get(id) ?? []) stack.push(target);
  }
  return null;
}
