import { useRef, useState } from "react";
import { artworkNameSchema, type ArtworkImageIdentity, type CanvasDocumentView } from "@fashion/shared";
import { artworkDisplayTitle } from "../image-display-title";
import { CanvasApiError, runCanvasCommand } from "./canvas-api";
import { fetchWorkflow, type WorkflowGraph, type WorkflowNode } from "./workflow-api";

export interface ArtworkRenameTarget {
  image: WorkflowNode;
  identity: ArtworkImageIdentity;
}

export interface ArtworkRenameOptions extends ArtworkRenameTarget {
  projectId: string;
  onGraphRefresh: (graph: WorkflowGraph, canvas?: CanvasDocumentView) => void;
  onClose: () => void;
}

export function useArtworkRename({ projectId, image, identity, onGraphRefresh, onClose }: ArtworkRenameOptions) {
  const initialName = artworkDisplayTitle(image);
  const [expectedTitle, setExpectedTitle] = useState(image.title);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const locked = useRef(false);
  const previousRequest = useRef<{ title: string; expectedTitle: string; mutationId: string } | null>(null);

  async function save() {
    if (locked.current) return;
    const parsed = artworkNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "请输入作品名。");
      return;
    }
    const title = parsed.data;
    if (!previousRequest.current && title === initialName) {
      onClose();
      return;
    }
    const previous = previousRequest.current;
    const mutationId = previous?.title === title && previous.expectedTitle === expectedTitle ? previous.mutationId : crypto.randomUUID();
    previousRequest.current = { title, expectedTitle, mutationId };
    locked.current = true;
    setSaving(true);
    setError("");
    try {
      const { graph, canvas } = await runCanvasCommand(projectId, { type: "rename_image", ...identity, nodeId: image.id, title, expectedTitle, mutationId });
      onGraphRefresh(graph, canvas);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "作品名未保存，请重试。");
      if (cause instanceof CanvasApiError && cause.status === 409) {
        const latest = await fetchWorkflow(projectId).catch(() => null);
        const updated = latest?.nodes.find(node => node.id === image.id && (
          "assetId" in identity ? node.payload.assetId === identity.assetId : node.payload.fileAssetId === identity.fileId
        ));
        if (latest && updated && updated.title !== expectedTitle) {
          onGraphRefresh(latest);
          setExpectedTitle(updated.title);
          setError(`当前作品名已变为「${artworkDisplayTitle(updated)}」。再次保存可使用你输入的名称。`);
        }
      }
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }

  function changeName(value: string) {
    setName(value);
    setError("");
  }

  function cancel() {
    if (!locked.current) onClose();
  }

  return { name, error, saving, changeName, save, cancel };
}
