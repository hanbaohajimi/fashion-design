"use client";

import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select } from "../../components/ui";
import type { PaletteColor } from "../board/generation/collection-types";
import { colorForeground, explorePalette, isPaletteHex, PALETTE_LIMIT, type PaletteStrategy } from "./color-exploration";
import styles from "./palette-explorer.module.css";

export function PaletteExplorer({ children, colors, disabled = false, onApply }: {
  readonly children?: ReactNode;
  readonly colors: readonly PaletteColor[];
  readonly disabled?: boolean;
  readonly onApply: (colors: PaletteColor[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);
  const id = useId();
  const blocked = disabled || !colors.length || colors.length >= PALETTE_LIMIT;
  const close = () => { restoreFocus.current = true; setOpen(false); };
  useLayoutEffect(() => {
    if (open || !restoreFocus.current) return;
    restoreFocus.current = false;
    // New color rows can move the trigger or disable it when the palette fills.
    (trigger.current?.matches(":disabled") ? status.current : trigger.current)?.focus();
  }, [open]);
  const reason = disabled ? "色板当前不可修改。" : !colors.length ? "先添加一个基准色，再探索配色。"
    : colors.length >= PALETTE_LIMIT ? "已达 12 色上限，请删除颜色后再探索。" : "";
  return <div className={styles.panel} onKeyDown={event => {
    if (!open || blocked || event.defaultPrevented || event.key !== "Escape"
      || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.target !== trigger.current && !document.getElementById(id)?.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <div className={styles.actions}>
      {children}
      <Button ref={trigger} type="button" aria-expanded={open && !blocked} aria-controls={open && !blocked ? id : undefined}
        aria-describedby={reason ? `${id}-status` : undefined}
        disabled={blocked} onClick={() => { setOpen(!open); setNotice(""); }}>探索配色</Button>
    </div>
    <p id={`${id}-status`} ref={status} tabIndex={-1} className={styles.hint} role="status">{notice}{reason}</p>
    {open && <PaletteOptions id={id} active={!blocked} colors={colors} onCancel={close} onApply={next => {
      onApply(next);
      setNotice(`已追加 ${next.length - colors.length} 色。`);
      close();
    }} />}
  </div>;
}

interface CandidateEdit { readonly name?: string; readonly included?: boolean }
function PaletteOptions({ id, active, colors, onApply, onCancel }: {
  readonly id: string;
  readonly active: boolean;
  readonly colors: readonly PaletteColor[];
  readonly onApply: (colors: PaletteColor[]) => void;
  readonly onCancel: () => void;
}) {
  const bases = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const color of colors) {
      if (!isPaletteHex(color.hex)) continue;
      const hex = color.hex.toUpperCase();
      const names = grouped.get(hex);
      if (names) names.push(color.name);
      else grouped.set(hex, [color.name]);
    }
    return grouped;
  }, [colors]);
  const [chosen, setChosen] = useState(() => bases.keys().next().value ?? "");
  const [strategy, setStrategy] = useState<PaletteStrategy>("tonal");
  const [requested, setRequested] = useState(3);
  // A candidate can recur after a strategy, base, or quantity change. Its exact sRGB value owns the local edit.
  const [edits, setEdits] = useState<ReadonlyMap<string, CandidateEdit>>(() => new Map());
  const baseHex = bases.has(chosen) ? chosen : bases.keys().next().value ?? "";
  const capacity = Math.min(5, Math.max(0, PALETTE_LIMIT - colors.length));
  const count = Math.min(requested, capacity);
  const result = useMemo(() => active ? explorePalette({ baseHex, existing: colors, strategy, count }) : null,
    [active, baseHex, colors, strategy, count]);
  if (!result) return null;
  const update = (hex: string, change: CandidateEdit) => setEdits(current =>
    new Map(current).set(hex, { ...current.get(hex), ...change }));
  const candidates = result.suggestions.map(color => ({ hex: color.hex, name: edits.get(color.hex)?.name ?? color.name }));
  const included = (color: PaletteColor) => edits.get(color.hex)?.included !== false;
  const selected = candidates.filter(included);
  const cleanNames = selected.every(color => color.name.trim());
  const next = [...colors, ...selected.map(color => ({ ...color, name: color.name.trim() }))];
  const pool = [...colors, ...candidates];
  const selectedIndices = new Set(candidates.flatMap((color, i) => included(color) ? [colors.length + i] : []));
  const inPreview = (index: number) => index < colors.length || selectedIndices.has(index);
  const warnings = result.warnings.filter(({ left, right }) => inPreview(left) && inPreview(right));
  const position = (index: number) => index < colors.length ? index + 1 :
    colors.length + [...selectedIndices].filter(value => value <= index).length;
  const exactDuplicates = warnings.length > 0 && warnings.every(({ left, right }) =>
    pool[left]?.hex.toLowerCase() === pool[right]?.hex.toLowerCase());
  return <section id={id} aria-label="配色探索" className={styles.body}>
    <div className={styles.controls}>
      <fieldset className={styles.bases} aria-label="基准色">
        <legend>基准色</legend>
        <div>{[...bases].map(([hex, names]) => <label key={hex} className={styles.base}>
          <input type="radio" name={id + "-base"} checked={baseHex === hex} value={hex} onChange={() => setChosen(hex)} />
          <i style={{ backgroundColor: hex }} aria-hidden="true" />
          <span><strong title={names[0]}>{names[0] || "未命名颜色"}</strong><code>{hex}</code></span>
          {names.length > 1 && <small>同色 {names.length} 项</small>}
        </label>)}</div>
      </fieldset>
      <label className={styles.field}>配色策略
        <Select value={strategy} onChange={event => setStrategy(event.target.value as PaletteStrategy)}>
          <option value="tonal">同色系</option><option value="analogous">邻近色</option><option value="complementary">互补色</option>
        </Select>
      </label>
      <label className={styles.field}>追加数量
        <Select value={count} onChange={event => setRequested(Number(event.target.value))}>
          {Array.from({ length: capacity }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} 色</option>)}
        </Select>
      </label>
    </div>
    {candidates.length > 0 && <>
      <div><h4 className={styles.heading}>候选色</h4>
        <ul className={styles.suggestions} aria-label="建议颜色">
          {candidates.map((color, index) => <li key={color.hex} data-included={included(color)}>
            <label className={styles.candidateChip} style={{ backgroundColor: color.hex, color: colorForeground(color.hex) }}>
              <input type="checkbox" checked={included(color)} aria-label={`追加建议色 ${index + 1} ${color.hex.toUpperCase()}`}
                onChange={event => update(color.hex, { included: event.currentTarget.checked })} />
              <code>{color.hex.toUpperCase()}</code>
            </label>
            <Input aria-label={`建议色 ${index + 1} 名称`} placeholder="填写色名" maxLength={40}
              disabled={!included(color)} aria-invalid={included(color) && !color.name.trim() || undefined}
              aria-describedby={included(color) && !color.name.trim() ? `${id}-name-error` : undefined}
              value={color.name} onChange={event => update(color.hex, { name: event.currentTarget.value })}
              onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }} />
          </li>)}
        </ul>
      </div>
      <div>
        <div className={styles.previewHeader}><h4 className={styles.heading}>应用后色板</h4>
          <span role="status">原有 {colors.length} 色，选中追加 {selected.length} 色</span>
        </div>
        <ol className={styles.strip} aria-label="应用后色板">
          {next.map((color, index) => <li key={index} style={{ backgroundColor: color.hex, color: colorForeground(color.hex) }}
            data-first-added={index === colors.length || undefined}
            aria-label={`第 ${index + 1} 色 ${color.name || "未命名颜色"} ${color.hex.toUpperCase()}`}
            title={`${color.name || "未命名颜色"} ${color.hex.toUpperCase()}`}>
            <span aria-hidden="true">{color.name || "未命名颜色"}</span>
            <code aria-hidden="true">{color.hex.toUpperCase()}</code>
          </li>)}
        </ol>
      </div>
    </>}
    {(result.message || warnings.length > 0 || !cleanNames || !selected.length) && <div className={styles.hint} role="status">
      {result.message && <p>{result.message}</p>}
      {warnings.length > 0 && <><p>{exactDuplicates ? "重复色号" : "相近颜色"}</p><ul className={styles.warnings}>
        {warnings.map(({ left, right }) => {
          const a = pool[left], b = pool[right];
          if (!a || !b) return null;
          return <li key={`${left}:${right}`}>{a.hex.toLowerCase() === b.hex.toLowerCase()
            ? `第 ${position(left)} 色与第 ${position(right)} 色均为 ${a.hex.toUpperCase()}`
            : a.name.trim() === b.name.trim() ? `第 ${position(left)} 色 ${a.hex.toUpperCase()} 与第 ${position(right)} 色 ${b.hex.toUpperCase()}`
              : `${a.name || a.hex} 与 ${b.name || b.hex}`}</li>;
        })}
      </ul></>}
      {!cleanNames && <p className={styles.invalid} id={`${id}-name-error`}>请为选中的建议色填写名称。</p>}
      {candidates.length > 0 && !selected.length && <p>至少勾选一个候选色才能应用配色。</p>}
    </div>}
    <div className={styles.actions}>
      <Button type="button" variant="primary" disabled={!selected.length || !cleanNames} onClick={() => onApply(next)}>应用配色</Button>
      <Button type="button" variant="ghost" onClick={onCancel}>取消预览</Button>
    </div>
  </section>;
}
