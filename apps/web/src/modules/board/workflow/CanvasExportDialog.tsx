"use client";

import { useState } from "react";
import { useValue, type Editor, type TLShapeId } from "tldraw";
import { Button, ChoiceSelect, Dialog, DialogBody, DialogFooter, DialogHeading, RadioGroup } from "../../../components/ui";
import { visibleCanvasShapes } from "./canvas-visibility";

export function CanvasExportDialog({ editor, onClose, onExport }: {
  editor: Editor; onClose: () => void; onExport: (ids: TLShapeId[]) => void;
}) {
  const [scope, setScope] = useState("page");
  const [chosenFrame, setChosenFrame] = useState("");
  const { frames, frameId, selected, objects } = useValue("canvas-export-scope", () => {
    const all = visibleCanvasShapes(editor);
    const frames = all.flatMap(shape => shape.type === "frame" || shape.type === "fashion-frame"
      ? [{ id: shape.id, label: (shape.type === "frame" ? shape.props.name : shape.props.title) || "未命名画框" }] : []);
    const selection = editor.getSelectedShapeIds();
    const selected = visibleCanvasShapes(editor, selection);
    const first = selection[0] && editor.getShape(selection[0]);
    const enclosing = first && [first, ...editor.getShapeAncestors(first).reverse()].find(shape => frames.some(frame => frame.id === shape.id));
    const frameId = frames.find(frame => frame.id === chosenFrame)?.id ?? enclosing?.id ?? frames[0]?.id;
    const objects = scope === "selection" ? selected : scope === "frame" ? (frameId ? visibleCanvasShapes(editor, [frameId]) : []) : all;
    return { frames, frameId, selected, objects };
  }, [editor, scope, chosenFrame]);
  return <Dialog open label="导出画布 PNG" onClose={onClose} returnFocusSelector='[data-guide="workspace-functions"]'>
    <DialogHeading title="导出画布 PNG" onClose={onClose} />
    <DialogBody>
      <RadioGroup aria-label="导出范围" value={scope} onValueChange={setScope} options={[
        { value: "page", label: "整张画布" }, { value: "selection", label: "所选对象", disabled: !selected.length },
        { value: "frame", label: "画框", disabled: !frames.length },
      ]} />
      {scope === "frame" && frames.length > 0 ? <ChoiceSelect aria-label="导出的画框" value={frameId ?? ""} onValueChange={setChosenFrame}
        options={frames.map(frame => ({ value: frame.id, label: frame.label }))} /> : null}
      <p role="status">将下载 {objects.length} 个可见对象到本机。</p>
    </DialogBody>
    <DialogFooter><Button onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={!objects.length} onClick={() => onExport(objects.map(shape => shape.id))}>下载 PNG</Button>
    </DialogFooter>
  </Dialog>;
}
