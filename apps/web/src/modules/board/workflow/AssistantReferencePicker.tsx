"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { GridDetails } from "../../../components/GridDetails";
import { Button, Dialog, Input } from "../../../components/ui";
import { PicturePreview, type PreviewPicture } from "../../../components/interactions/picture-preview";
import type { WorkflowGraph } from "./workflow-api";
import { AssistantReferencePreview } from "./AssistantReferencePreview";
import { indexAssistantReferences, referenceExcerpt, referenceSearchWords, type ReferenceChoice } from "./assistant-reference-catalog";
import { MAX_ASSISTANT_REFERENCES } from "./discussion-references";
import ui from "./assistant-context.module.css";

export { MAX_ASSISTANT_REFERENCES } from "./discussion-references";

interface PickerProps {
  readonly open?: boolean;
  readonly graph: WorkflowGraph;
  readonly selectedIds: readonly string[];
  readonly onApply: (ids: readonly string[]) => void;
  readonly onAddMaterial: () => void;
  readonly onClose: () => void;
  readonly onAfterClose?: (() => void) | undefined;
}

const PAGE_SIZE = 40;
type Preview = { pictures: PreviewPicture[]; index: number; origin: HTMLButtonElement; keyboard: boolean };

export function AssistantReferencePicker({ open = true, onAfterClose, ...props }: PickerProps) {
  // MotionDialog mounts this content only while visible, including its closing transition.
  const [wasOpen, setWasOpen] = useState(open);
  const [session, setSession] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSession(session + 1);
  }
  return <Dialog open={open} label="添加引用" onClose={props.onClose} onAfterClose={onAfterClose}
    returnFocusSelector="#workflow-design-assistant [data-guide='workspace-reference']" className={ui.referencePicker}>
    <ReferencePickerContents key={session} {...props} />
  </Dialog>;
}

function ReferencePickerContents({ graph, selectedIds, onApply, onAddMaterial, onClose }: PickerProps) {
  const [ids, setIds] = useState(() => [...new Set(selectedIds)]);
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [assetLimit, setAssetLimit] = useState(PAGE_SIZE);
  const [toolLimit, setToolLimit] = useState(PAGE_SIZE);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const scopeSwitch = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const key = useId();

  const catalog = useMemo(() => indexAssistantReferences(graph.nodes), [graph.nodes]);
  const byId = useMemo(() => new Map(catalog.map(entry => [entry.node.id, entry])), [catalog]);
  const selected = useMemo(() => ids.flatMap(id => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  }), [ids, byId]);
  const numbers = useMemo(() => new Map(selected.map((entry, i) => [entry.node.id, i + 1])), [selected]);
  const words = useMemo(() => referenceSearchWords(query), [query]);
  const matches = useMemo(() => words.length ? catalog.filter(entry => words.every(word => entry.search.includes(word))) : catalog, [catalog, words]);
  const assets = useMemo(() => matches.filter(entry => entry.node.kind === "asset"), [matches]);
  const tools = useMemo(() => matches.filter(entry => entry.node.kind === "tool"), [matches]);
  const inspectedText = textPreview ? byId.get(textPreview) : undefined;
  if ((preview && preview.pictures.some(picture => {
    const entry = byId.get(picture.id);
    return entry?.image !== picture.src || entry?.label !== picture.name;
  })) || (textPreview && !inspectedText)) {
    setPreview(null);
    setTextPreview(null);
    setChanged(true);
  }
  useEffect(() => {
    const owner = list.current?.closest("dialog");
    if (changed && owner?.open && (document.activeElement === document.body || document.activeElement === owner)) {
      (selectedOnly ? scopeSwitch.current : searchInput.current)?.focus({ preventScroll: true });
    }
  }, [changed, selectedOnly]);

  function toggle(id: string, checked: boolean) {
    setChanged(false);
    if (selectedOnly && !checked) {
      const index = selected.findIndex(entry => entry.node.id === id);
      const next = selected[index + 1] ?? selected[index - 1];
      const focus = next && list.current?.querySelector<HTMLElement>(`[data-reference-choice="${CSS.escape(next.node.id)}"]`);
      (focus || scopeSwitch.current)?.focus({ preventScroll: true });
    }
    setIds(current => {
      const valid = current.filter(value => byId.has(value));
      if (!checked) return valid.filter(value => value !== id);
      return valid.includes(id) || valid.length >= MAX_ASSISTANT_REFERENCES ? valid : [...valid, id];
    });
  }
  function switchScope(only: boolean) {
    setSelectedOnly(only);
    if (list.current) list.current.scrollTop = 0;
  }
  function changeQuery(value: string) {
    setQuery(value); setAssetLimit(PAGE_SIZE); setToolLimit(PAGE_SIZE);
    if (list.current) list.current.scrollTop = 0;
  }
  function inspect(entry: ReferenceChoice, origin: HTMLButtonElement, keyboard: boolean) {
    setChanged(false);
    if (!entry.image) { setTextPreview(entry.node.id); return; }
    const pictures = (selectedOnly ? selected : [entry]).flatMap(choice => choice.image
      ? [{ id: choice.node.id, src: choice.image, name: choice.label }] : []);
    setPreview({ pictures, index: pictures.findIndex(picture => picture.id === entry.node.id), origin, keyboard });
  }
  function row(entry: ReferenceChoice) {
    const { node, label, type, detail } = entry;
    const number = numbers.get(node.id);
    const description = `${key}-${node.id}`;
    return <div className={ui.referenceChoice} key={node.id} data-reference-choice-row={node.id}>
      <label className={ui.referenceOption}>
        <input type="checkbox" checked={number !== undefined}
          aria-label={`${label} ${type}`}
          aria-describedby={[number !== undefined ? description + "-order" : "", detail ? description : ""].filter(Boolean).join(" ") || undefined}
          data-reference-choice={node.id}
          disabled={number === undefined && selected.length >= MAX_ASSISTANT_REFERENCES}
          onChange={event => toggle(node.id, event.target.checked)} />
        <AssistantReferencePreview node={node} lazy />
        <span className={ui.referenceCaptionText}>
          <strong title={label}>{label}</strong>
          <small>{type}{number !== undefined && <span className={ui.pickerOrdinal} id={description + "-order"}>已选第 {number} 项</span>}</small>
          {detail && <span className={ui.referenceDetail} id={description}>{referenceExcerpt(detail, selectedOnly ? [] : words)}</span>}
        </span>
      </label>
      {(entry.image || detail) && <button type="button" className={ui.inspectReference}
        data-inspect-reference={node.id} aria-label={`查看${label}`}
        onClick={event => inspect(entry, event.currentTarget, event.detail === 0)}>查看</button>}
    </div>;
  }
  const toolRows = tools.slice(0, toolLimit).map(row);
  const moreTools = tools.length > toolLimit && <Button onClick={() => setToolLimit(value => value + PAGE_SIZE)}>显示更多工具</Button>;
  return <>
    <header className={ui.drawerHeader}><h2>添加引用</h2><Button variant="ghost" onClick={onClose}>取消</Button></header>
    <div className={ui.pickerContents}>
      <div className={ui.referenceScope} role="group" aria-label="引用查看范围">
        <button type="button" aria-pressed={!selectedOnly} onClick={() => switchScope(false)}>全部对象</button>
        <button type="button" ref={scopeSwitch} aria-pressed={selectedOnly} onClick={() => switchScope(true)}>已选引用 {selected.length}</button>
      </div>
      {!selectedOnly && <label className={ui.fieldLabel}>搜索项目对象
        <Input ref={searchInput} data-autofocus value={query} onChange={event => changeQuery(event.currentTarget.value)}
          placeholder="搜索名称、类型、来源文件或正文" />
      </label>}
      <p className={ui.helper} role="status">
        {selectedOnly ? "按本次引用顺序排列" : query.trim() ? `匹配 ${matches.length} 项，` : ""}{!selectedOnly && `已选 ${selected.length} / ${MAX_ASSISTANT_REFERENCES} 项`}
        {selected.length >= MAX_ASSISTANT_REFERENCES && "，请先取消一项再添加。"}
        {changed && "预览素材已更新，请重新核对。"}
      </p>
      <div className={ui.referenceList} ref={list}>
        {selectedOnly ? selected.length ? selected.map(row) : <p>尚未选择引用。</p> : <>
          {assets.slice(0, assetLimit).map(row)}
          {assets.length > assetLimit && <Button onClick={() => setAssetLimit(value => value + PAGE_SIZE)}>显示更多素材</Button>}
          {!!tools.length && (words.length
            ? <section aria-label="匹配的设计工具">{toolRows}{moreTools}</section>
            : <GridDetails><summary>设计工具（{tools.length}）</summary>{toolRows}{moreTools}</GridDetails>)}
          {!matches.length && <div className={ui.pickerEmpty}>
            <p>{words.length ? "没有匹配的项目对象。" : "项目中还没有可引用的素材或方案。"}</p>
            {words.length > 0 && <Button size="small" onClick={() => { changeQuery(""); searchInput.current?.focus(); }}>清空搜索</Button>}
          </div>}
        </>}
      </div>
    </div>
    <footer className={ui.pickerFooter}>
      <Button onClick={onAddMaterial}>去添加素材</Button>
      <Button variant="primary" disabled={selected.length > MAX_ASSISTANT_REFERENCES}
        onClick={() => onApply(selected.map(entry => entry.node.id))}>使用所选引用</Button>
    </footer>
    {preview && <PicturePreview pictures={preview.pictures} initialIndex={preview.index}
      sourceElement={preview.origin} keyboardOpened={preview.keyboard}
      getSourceElement={id => list.current?.querySelector(`[data-reference-choice-row="${CSS.escape(id)}"] img`) ?? null}
      onClose={() => setPreview(null)} />}
    {inspectedText && <Dialog label={`查看${inspectedText.label}`} className={ui.referenceTextDialog}
      onClose={() => setTextPreview(null)} returnFocusSelector={`[data-inspect-reference="${CSS.escape(inspectedText.node.id)}"]`}>
      <header className={ui.drawerHeader}><h2>{inspectedText.label}</h2>
        <Button variant="ghost" onClick={() => setTextPreview(null)}>关闭预览</Button></header>
      <p>{inspectedText.detail}</p>
    </Dialog>}
  </>;
}
