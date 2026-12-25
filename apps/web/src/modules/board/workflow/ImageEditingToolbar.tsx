"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";
import { imageAnnotationSvgElement } from "@fashion/shared";
import WarmTooltip, { TooltipButton } from "../../../components/WarmTooltip";
import { startImageGeometryDrag } from "./image-geometry-drag";
import { markLabels, markupShapes } from "./use-image-markup";
import type { useMaskedImageEdit } from "./use-masked-image-edit";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { imageAspectPresets, type ImageAspectPreset } from "./image-aspect";
import styles from "./image-markup.module.css";

const primaryTools = [
  { mode: "inpaint", label: "局部修改" }, { mode: "pin_comment", label: "评论" },
  { mode: "remove_background", label: "移除背景" }, { mode: "erase", label: "擦除" },
  { mode: "resize", label: "调整大小" },
] as const;
const transformTools = [{ mode: "orient", label: "旋转与翻转" }, { mode: "adjust", label: "色彩与明暗" }] as const;
const moreTools = [...transformTools, { mode: "resize", label: "精确尺寸与裁剪" }] as const;
export const imageToolbarTools = [...primaryTools, ...transformTools] as const;
const inks = [["黑", "#202124"], ["灰", "#808186"], ["棕", "#875530"], ["红", "#dc2828"],
  ["橙", "#fa8127"], ["黄", "#f4c430"], ["绿", "#39a852"], ["青绿", "#159b89"],
  ["青", "#22b8d4"], ["蓝", "#2878df"], ["靛", "#514fd2"], ["紫", "#a554f5"], ["粉", "#e958a5"]] as const;
type Menu = "shapes" | "color" | "ratios" | "more";
type ActiveMenu = { name: Menu; trigger: HTMLButtonElement; initialFocus: "current" | "first" | "last" };
type Edit = ReturnType<typeof useMaskedImageEdit>;
type Mode = typeof imageToolbarTools[number]["mode"] | "view";
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function toolBounds(toolbar: HTMLElement, owner: Element) {
  const bounds = owner.getBoundingClientRect();
  const top = owner.querySelector(":scope > header")?.getBoundingClientRect().bottom ?? bounds.top;
  const bottom = toolbar.nextElementSibling?.getBoundingClientRect().top ?? bounds.bottom;
  if (bottom - top < toolbar.offsetHeight + 8) return bounds;
  return { left: bounds.left, right: bounds.right, width: bounds.width, top, bottom };
}

function ToolButton({ label, help = label, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; help?: string }) {
  return <TooltipButton type="button" aria-label={label} title={help} {...props}>{children}</TooltipButton>;
}

const popupItems = "button:enabled, input[type=color]:enabled";

function navigatePopup(event: ReactKeyboardEvent<HTMLDivElement>, menu: Menu) {
  if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
      event.target instanceof HTMLSelectElement) return;
  const columns = menu === "shapes" ? 4 : menu === "color" ? 7 : 1;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(popupItems));
  const index = items.indexOf(event.target as HTMLElement);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case "Home": next = 0; break;
    case "End": next = items.length - 1; break;
    case "ArrowUp": next = index - columns; break;
    case "ArrowDown": next = index + columns; break;
    case "ArrowLeft": next = index - 1; break;
    case "ArrowRight": next = index + 1; break;
    default: return;
  }
  // The workspace also uses horizontal arrows to change the current image.
  event.preventDefault();
  event.stopPropagation();
  items[(next + items.length) % items.length]?.focus();
}

export function ImageEditingToolbar({ mode, edit, sourceReady, locked, busy, pending, commentCount, canSendComments, retryComments, onMode, onRatio, onSendComments, onExitTool, onErase }: {
  mode: string; edit: Edit; sourceReady: boolean; locked: boolean; busy: boolean; pending: boolean;
  commentCount: number; canSendComments: boolean; retryComments: boolean;
  onMode: (mode: Mode) => void; onRatio: (preset: ImageAspectPreset) => void; onSendComments: () => void; onExitTool: () => void; onErase: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const drag = useRef<(() => void) | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [activeMenu, setMenu] = useState<ActiveMenu | null>(null);
  const menu = activeMenu?.name;
  const [placement, setPlacement] = useState({ left: 0, below: false, maxHeight: 0 });
  const markup = edit.markup;
  const disabled = locked || !edit.markupReady;
  const closeMenu = useCallback(() => {
    setMenu(null);
    activeMenu?.trigger.focus({ preventScroll: true });
  }, [activeMenu]);
  const popupTrigger = useCallback((next: Menu) => ({
    "aria-expanded": menu === next,
    "aria-controls": menu === next ? panelId : undefined,
    onClick(event: MouseEvent<HTMLButtonElement>) {
      setMenu(menu === next ? null : { name: next, trigger: event.currentTarget, initialFocus: "current" });
    },
    onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
          (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu({ name: next, trigger: event.currentTarget, initialFocus: event.key === "ArrowDown" ? "first" : "last" });
    },
  }), [menu, panelId]);
  useEffect(() => () => drag.current?.(), []);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => { if (!bar.current?.contains(event.target as Node)) setMenu(null); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation(); closeMenu();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape, true); };
  }, [menu, closeMenu]);
  useLayoutEffect(() => {
    const toolbar = bar.current, owner = toolbar?.closest<HTMLElement>('[aria-label="图片工作区"]');
    if (!toolbar || !owner) return;
    const contain = () => {
      const bounds = toolBounds(toolbar, owner), box = toolbar.getBoundingClientRect();
      if (!bounds.width || !box.width) return;
      const dx = clamp(box.left, bounds.left + 4, bounds.right - box.width - 4) - box.left;
      const dy = clamp(box.top, bounds.top + 4, bounds.bottom - box.height - 4) - box.top;
      if (Math.abs(dx) > .5 || Math.abs(dy) > .5) setOffset(value => ({ x: value.x + dx, y: value.y + dy }));
      if (panel.current && activeMenu) {
        const anchor = activeMenu.trigger.getBoundingClientRect(), popup = panel.current;
        // 列表向画面边缘展开。工具栏被拖动或窗口变化时，仍给浮层上下留出间距。
        const center = anchor.left + anchor.width / 2;
        const left = menu === "ratios" || menu === "more" ? center : center - popup.offsetWidth / 2;
        const above = box.top + dy - bounds.top - 16;
        const below = bounds.bottom - box.bottom - dy - 16;
        const openBelow = above < popup.scrollHeight + 2 && below > above;
        setPlacement({
          left: clamp(left + dx, bounds.left + 8, bounds.right - popup.offsetWidth - 8) - box.left - dx,
          below: openBelow,
          maxHeight: Math.max(0, openBelow ? below : above),
        });
      }
    };
    const observer = new ResizeObserver(contain);
    observer.observe(toolbar); observer.observe(owner);
    if (toolbar.nextElementSibling) observer.observe(toolbar.nextElementSibling);
    if (panel.current) observer.observe(panel.current);
    contain();
    return () => observer.disconnect();
  }, [activeMenu, menu, mode]);
  useLayoutEffect(() => {
    if (!activeMenu || !panel.current) return;
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>(popupItems));
    const current = items.find(item => item.matches('[aria-pressed="true"],[aria-current="true"]'));
    const item = activeMenu.initialFocus === "last" ? items.at(-1) : activeMenu.initialFocus === "first" ? items[0] : current ?? items[0];
    item?.focus();
  }, [activeMenu]);
  // Dragging an image slider changes the preview, not the available tools.
  const modeAction = useRef(onMode);
  useLayoutEffect(() => { modeAction.current = onMode; }, [onMode]);
  const primary = useMemo(() => (
    <>
      {primaryTools.map(tool => tool.mode === "resize"
        ? <button key={tool.mode} type="button" className={styles.named} data-image-tool="ratio"
            aria-haspopup="menu" {...popupTrigger("ratios")} disabled={disabled}>
            <WorkspaceIcon name="resize" /><span>{tool.label}</span><WorkspaceIcon name="chevron" />
          </button>
        : <button key={tool.mode} type="button" className={styles.named} disabled={busy || (tool.mode === "remove_background" && !sourceReady)} aria-pressed={mode === tool.mode}
            data-image-tool={tool.mode}
            onClick={() => { setMenu(null); modeAction.current(mode === tool.mode ? "view" : tool.mode); }}>
            <WorkspaceIcon name={tool.mode === "inpaint" ? "markup_pen" : tool.mode} /><span>{tool.label}</span>
          </button>)}
      <span className={styles.moreDivider} aria-hidden="true" />
      <ToolButton label="更多" data-image-tool="more" aria-haspopup="menu" {...popupTrigger("more")}
        aria-description="旋转、调色、精确尺寸与裁剪" aria-pressed={["orient", "adjust", "resize"].includes(mode)} disabled={busy}>
        <WorkspaceIcon name="more" />
      </ToolButton>
    </>
  ), [busy, disabled, mode, popupTrigger, sourceReady]);
  return <nav ref={bar} className={styles.bar} aria-label="图片工具" data-action-mode={mode === "erase" || mode === "pin_comment"}
    style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
    <ToolButton className={styles.grip} label="移动工具栏" help="拖动或按方向键移动，双击或按 Home 复位"
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
      onDoubleClick={() => setOffset({ x: 0, y: 0 })}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Home") { e.preventDefault(); setOffset({ x: 0, y: 0 }); return; }
        const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
        const owner = bar.current?.closest('[aria-label="图片工作区"]');
        if ((!dx && !dy) || !bar.current || !owner) return;
        const box = bar.current.getBoundingClientRect(), bounds = toolBounds(bar.current, owner);
        e.preventDefault(); e.stopPropagation(); setMenu(null);
        setOffset({ x: offset.x + clamp(dx * 16, bounds.left + 4 - box.left, bounds.right - 4 - box.right),
          y: offset.y + clamp(dy * 16, bounds.top + 4 - box.top, bounds.bottom - 4 - box.bottom) });
      }}
      onPointerDown={e => {
        const owner = bar.current?.closest('[aria-label="图片工作区"]');
        if (e.button !== 0 || drag.current || !bar.current || !owner) return;
        const bounds = toolBounds(bar.current, owner), box = bar.current.getBoundingClientRect();
        const start = { x: e.clientX, y: e.clientY }; setMenu(null);
        drag.current = startImageGeometryDrag(e, next => setOffset({
          x: offset.x + clamp(next.clientX - start.x, bounds.left + 4 - box.left, bounds.right - 4 - box.right),
          y: offset.y + clamp(next.clientY - start.y, bounds.top + 4 - box.top, bounds.bottom - 4 - box.bottom),
        }), () => setOffset(offset), () => { drag.current = null; });
      }}><WorkspaceIcon name="markup_grip" /></ToolButton>
    {mode === "inpaint" ? <>
      {(["select", "pen", "text"] as const).map(tool => {
        const label = tool === "select" ? "选择" : markLabels[tool];
        const icon = { select: "markup_pointer", pen: "markup_pen", text: "text_edit" } as const;
        return <ToolButton key={tool} label={label} aria-pressed={markup.tool === tool} disabled={disabled}
          onClick={() => { setMenu(null); markup.setTool(tool); }}><WorkspaceIcon name={icon[tool]} /></ToolButton>;
      })}
      <ToolButton label="形状" aria-haspopup="dialog" {...popupTrigger("shapes")}
        aria-pressed={markupShapes.some(shape => shape === markup.tool)} disabled={disabled}><WorkspaceIcon name="markup_shapes" /></ToolButton>
      <ToolButton label="墨色" aria-haspopup="dialog" {...popupTrigger("color")} disabled={disabled || markup.tool === "eraser"}>
        <span className={styles.ink} style={{ backgroundColor: markup.color }} />
      </ToolButton>
      <ToolButton label="擦除标注线条" aria-pressed={markup.tool === "eraser"} disabled={disabled}
        onClick={() => { setMenu(null); markup.setTool(markup.tool === "eraser" ? "pen" : "eraser"); }}><WorkspaceIcon name="erase" /></ToolButton>
      <span className={styles.divider} />
      <ToolButton label="撤销" aria-keyshortcuts="Control+Z Meta+Z" disabled={disabled || !markup.canUndo} onClick={() => { setMenu(null); markup.undo(); }}><WorkspaceIcon name="undo" /></ToolButton>
      <ToolButton label="重做" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" disabled={disabled || !markup.canRedo} onClick={() => { setMenu(null); markup.redo(); }}><WorkspaceIcon name="redo" /></ToolButton>
      <span className={styles.divider} />
      <ToolButton label="收起工具" help="退出局部修改" disabled={busy} onClick={() => { setMenu(null); onMode("view"); }}><WorkspaceIcon name="close" /></ToolButton>
    </> : mode === "erase" || mode === "pin_comment" ? <>
      <span className={styles.actionHint}>{mode === "erase" ? "涂抹要移除的物件" : commentCount ? `已添加 ${commentCount} 条评论` : "点击图片添加评论"}</span>
      {mode === "erase" && edit.hasSelection ? <ToolButton label="撤销一笔" disabled={locked} onClick={() => edit.mask.current?.undo()}><WorkspaceIcon name="undo" /></ToolButton> : null}
      <button type="button" className={styles.actionSend} aria-label={mode === "pin_comment" ? retryComments ? "重试发送评论" : "发送评论" : pending ? "重试擦除" : "提交擦除"}
        disabled={mode === "pin_comment" ? !canSendComments : busy || (!pending && (locked || !edit.hasSelection))}
        onClick={mode === "pin_comment" ? onSendComments : onErase}>{(mode === "pin_comment" ? retryComments : pending) ? "重试" : "发送"}</button>
      <ToolButton label={mode === "erase" ? "退出擦除" : "取消评论"} disabled={busy} onClick={onExitTool}><WorkspaceIcon name="close" /></ToolButton>
    </> : primary}
    {menu ? <div key={menu} id={panelId} ref={panel} role={menu === "ratios" || menu === "more" ? "menu" : "dialog"} aria-label={{ shapes: "选择形状", color: "选择墨色", ratios: "画幅比例", more: "更多图片工具" }[menu]}
      aria-describedby={menu === "ratios" ? panelId + "-hint" : undefined}
      className={styles.popover} data-below={placement.below}
      style={{ left: placement.left, maxHeight: placement.maxHeight || undefined }}
      onKeyDown={event => navigatePopup(event, menu)}
      onBlur={event => {
        if (event.relatedTarget && event.relatedTarget !== activeMenu?.trigger && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
      }}>
      {menu === "shapes" ? <div className={styles.shapes}>{markupShapes.map(kind =>
        <TooltipButton key={kind} type="button" title={markLabels[kind]} aria-label={markLabels[kind]} aria-pressed={markup.tool === kind}
          onClick={() => { markup.setTool(kind); closeMenu(); }}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" dangerouslySetInnerHTML={{ __html: imageAnnotationSvgElement({
            id: kind, kind, color: "#444444", width: 1.5, text: "", points: kind === "arrow" || kind === "line" ? [{ x: .18, y: .82 }, { x: .82, y: .18 }] : [{ x: .14, y: .14 }, { x: .86, y: .86 }],
          }, 24, 24) }} />
        </TooltipButton>)}</div> : null}
      {menu === "color" ? <>
        <div className={styles.swatches}><label className={styles.customInk}><WarmTooltip asChild content="自定义墨色"><input aria-label="自定义墨色" type="color" value={markup.color} onChange={e => markup.setColor(e.target.value)} /></WarmTooltip></label>
          {inks.map(([name, color]) => <TooltipButton key={name} type="button" title={name} aria-label={`${name}色`} aria-pressed={markup.color === color}
            onClick={() => { markup.setColor(color); closeMenu(); }}><span className={styles.ink} style={{ background: color }} /></TooltipButton>)}</div>
        {edit.palettes.length ? <select aria-label="参考色卡" value={edit.paletteId} onChange={e => edit.setPaletteId(e.target.value)}>
          <option value="">参考色卡（可选）</option>{edit.palettes.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select> : null}
      </> : null}
      {menu === "more" ? <div className={styles.ratios}>
        {moreTools.map(tool =>
          <button key={tool.mode} type="button" role="menuitem" data-image-tool={tool.mode} aria-current={mode === tool.mode || undefined}
            onClick={() => { closeMenu(); onMode(tool.mode); }}>
            <WorkspaceIcon name={tool.mode} />{tool.label}{mode === tool.mode ? <WorkspaceIcon name="check" /> : null}
          </button>)}
      </div> : null}
      {menu === "ratios" ? <div className={styles.ratios}>
        <div id={panelId + "-hint"} className={styles.ratioHint}>选择画幅后立即生成新版本</div>
        {imageAspectPresets.map(preset =>
        <button key={preset.ratio} type="button" role="menuitem" disabled={locked} aria-label={`${preset.name} ${preset.ratio}，${preset.width} × ${preset.height} 像素`}
          onClick={() => { closeMenu(); onRatio(preset); }}>
          <i aria-hidden="true" style={{ aspectRatio: preset.width / preset.height, width: 13 * Math.min(1, preset.width / preset.height) }} />
          {preset.name}<span>{preset.ratio}</span>
        </button>)}</div> : null}
    </div> : null}
  </nav>;
}
