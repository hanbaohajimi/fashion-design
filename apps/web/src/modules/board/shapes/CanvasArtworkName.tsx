import { useRef, useState, type PointerEvent } from "react";
import { useEditor, useValue, type TLShapeId } from "tldraw";
import { ArtworkNameInput } from "../workflow/ArtworkNameInput";
import { useCanvasInteraction } from "../workflow/canvas-interaction-context";
import type { ArtworkRenameTarget } from "../workflow/use-artwork-rename";
import styles from "./canvas-image-surface.module.css";
import nameStyles from "./canvas-node-name.module.css";

export function CanvasArtworkName({ shapeId, nodeId, label }: {
  shapeId: TLShapeId;
  nodeId?: string | undefined;
  label: string;
}) {
  const editor = useEditor();
  const rename = useCanvasInteraction()?.artworkRename;
  const target = nodeId ? rename?.targets.get(nodeId) : undefined;
  const hasTarget = Boolean(target);
  const canRename = useValue(`image-name-${shapeId}`, () => {
    if (!hasTarget || editor.getIsReadonly() || editor.getCurrentToolId() !== "select") return false;
    const shape = editor.getShape(shapeId);
    return Boolean(shape && !editor.isShapeHidden(shape) && !editor.isShapeOrAncestorLocked(shape));
  }, [editor, hasTarget, shapeId]);
  const [editing, setEditing] = useState<ArtworkRenameTarget | null>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  if (editing && (!canRename || editing.image.id !== nodeId)) setEditing(null);

  if (editing && canRename && rename) {
    return <ArtworkNameInput {...editing} projectId={rename.projectId} onGraphRefresh={rename.onGraphRefresh}
      onClose={() => setEditing(null)} returnFocusRef={nameButton} />;
  }
  if (!canRename) return <span className={nameStyles.name} title={label}>{label}</span>;

  const isPanning = () => editor.inputs.keys.has("Space") || editor.inputs.getIsPanning();
  const keepNameClick = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button === 0 && !isPanning()) event.stopPropagation();
  };
  const start = () => {
    if (target && !isPanning()) setEditing(target);
  };
  return (
    <button ref={nameButton} type="button" className={`${nameStyles.name} ${styles.renameName}`}
      aria-label={`重命名作品 ${label}`} onPointerDown={keepNameClick} onPointerUp={keepNameClick}
      onDoubleClick={start} onClick={event => { if (event.detail === 0) start(); }}>
      {label}
    </button>
  );
}
