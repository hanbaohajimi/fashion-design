import type { UploadedFile } from "../file-upload-api";
import { CanvasApiError, isRejectedCanvasCommand, runCanvasCommand } from "./canvas-api";
import { prepareCanvasUpload } from "./prepare-canvas-upload";
import type { CanvasUploadAttempt, CanvasUploadRow } from "./use-canvas-upload-batch";

type ImportCommand = NonNullable<CanvasUploadRow["command"]>;
export type CanvasUploadReceipt = Awaited<ReturnType<typeof runCanvasCommand>>;
type UploadTarget = {
  kind: "image" | "video" | "all";
  flush: () => Promise<void>;
  placement: (file: UploadedFile) => ImportCommand | string;
  apply: (receipt: CanvasUploadReceipt, signal: AbortSignal) => Promise<void>;
};

export async function importCanvasUpload(projectId: string, attempt: CanvasUploadAttempt, target: UploadTarget): Promise<string> {
  const { row, signal, save } = attempt;
  if (row.nodeId) return row.nodeId;
  let command = row.command;
  if (!command) {
    const file = await prepareCanvasUpload(projectId, attempt, target.kind);
    signal.throwIfAborted();
    await target.flush();
    signal.throwIfAborted();
    const placement = target.placement(file);
    if (typeof placement === "string") return placement;
    command = placement;
    save({ command });
  } else if (row.putPending) {
    await prepareCanvasUpload(projectId, attempt, target.kind);
    signal.throwIfAborted();
  }
  // Replaying the exact command only retrieves its durable receipt if it already
  // committed. Saving the pre-command canvas first would conflict with that revision.
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let receipt: CanvasUploadReceipt;
  try {
    receipt = await runCanvasCommand(projectId, command, requestSignal);
    requestSignal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CanvasApiError && error.code === "REFERENCE_IMAGE_UNAVAILABLE") save({ putPending: true });
    else if (isRejectedCanvasCommand(error) || error instanceof CanvasApiError && error.status === 409 && command.type === "place_canvas_material") {
      save({ command: undefined });
    }
    throw error;
  }
  if (!receipt.nodeId || receipt.graph?.projectId !== projectId || receipt.canvas?.projectId !== projectId ||
    !Number.isSafeInteger(receipt.canvas.revision) || !receipt.graph.nodes.some(node => node.id === receipt.nodeId)) {
    throw new Error("画布导入回执尚未确认，请继续原请求。");
  }
  await target.apply(receipt, signal);
  signal.throwIfAborted();
  save({ nodeId: receipt.nodeId });
  return receipt.nodeId;
}
