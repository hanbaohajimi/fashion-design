"use client";

import { useState } from "react";
import { useValue, type Editor, type TLShapeId } from "tldraw";
import { Button, Dialog, DialogBody, DialogFooter, DialogHeading, Notice, RadioGroup } from "../../../components/ui";
import { visibleCanvasShapes } from "./canvas-visibility";

export function CanvasExportDialog({ editor, busy, error, onClose, onExport }: {
  editor: Editor;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onExport: (ids: TLShapeId[]) => void;
}) {
  const [scope, setScope] = useState("page");
  const { selected, objects } = useValue("canvas-export-scope", () => {
    const selected = visibleCanvasShapes(editor, editor.getSelectedShapeIds());
    return { selected, objects: scope === "selection" ? selected : visibleCanvasShapes(editor) };
  }, [editor, scope]);
  return <Dialog open label="导出画布 PNG" busy={busy} onClose={onClose} returnFocusSelector='[data-guide="workspace-functions"]'>
    <DialogHeading title="导出画布 PNG" busy={busy} onClose={onClose} />
    <DialogBody>
      <RadioGroup aria-label="导出范围" value={scope} onValueChange={setScope} options={[
        { value: "page", label: "整张画布", disabled: busy }, { value: "selection", label: "所选对象", disabled: busy || !selected.length },
      ]} />
      {objects.length ? <p role="status">将下载 {objects.length} 个可见对象到本机。</p> : <Notice tone="error">
        {scope === "selection" ? "所选对象已不可见。可以切换到整张画布。" : "当前没有可导出的可见对象。请先显示或添加需要导出的内容。"}
      </Notice>}
      {error && objects.length ? <Notice tone="error">{error}</Notice> : null}
    </DialogBody>
    <DialogFooter><Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={busy || !objects.length} loading={busy} onClick={() => onExport(objects.map(shape => shape.id))}>{busy ? "正在导出…" : "下载 PNG"}</Button>
    </DialogFooter>
  </Dialog>;
}
