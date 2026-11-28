import {
  BaseBoxShapeUtil,
  HTMLContainer,
  type RecordProps,
  T,
  useEditor,
  useSvgExportContext,
  useValue,
} from "tldraw";
import {
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
} from "react";

import {
  SWATCH_SHAPE_TYPE,
  type SwatchShape,
} from "./shape-types";
import { SwatchMounts } from "./SwatchMounts";
import {
  SWATCH_HEIGHT,
  SWATCH_MAX_COLORS,
  computeSwatchWidth,
  computeSwatchHeight,
  createSwatchColor,
  getSwatchColors,
  nextSwatchColorLabel,
  swatchGrid,
  type SwatchColor,
} from "./swatch-colors";
import styles from "./shapes.module.css";
import { SwatchColorInspector } from "./SwatchColorInspector";
import { TooltipButton, WarmTooltipGroup } from "../../../components/WarmTooltip";

export class SwatchShapeUtil extends BaseBoxShapeUtil<SwatchShape> {
  static override type = SWATCH_SHAPE_TYPE;
  static override props: RecordProps<SwatchShape> = {
    // Old snapshots still contain this field.
    appearance: T.any.optional(),
    color: T.string,
    colors: T.any.optional(),
    h: T.number,
    label: T.string,
    mounts: T.any.optional(),
    role: T.string,
    w: T.number,
  };

  // Adding a colour changes the card's natural aspect ratio. Once that natural
  // size is established, user resizing behaves like an image and stays uniform.
  override isAspectRatioLocked(): boolean {
    return true;
  }

  override getDefaultProps(): SwatchShape["props"] {
    return {
      color: "#c8ab84",
      colors: [createSwatchColor("#c8ab84", "OAT")],
      h: SWATCH_HEIGHT,
      label: "OAT",
      role: "reference",
      w: computeSwatchWidth(1),
    };
  }

  override canResize(): boolean {
    return true;
  }

  override onTranslate = (shape: SwatchShape) => {
    const hasMounts = shape.props.mounts && shape.props.mounts.length > 0;
    if (hasMounts) {
      return {
        id: shape.id,
        type: SWATCH_SHAPE_TYPE,
        x: shape.x,
        y: shape.y,
      } as const;
    }
    return;
  };

  override component(shape: SwatchShape) {
    return <SwatchShapeContent shape={shape} />;
  }

  override getIndicatorPath(shape: SwatchShape): Path2D {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 6);
    return path;
  }
}

function SwatchShapeContent({ shape }: { readonly shape: SwatchShape }) {
  const editor = useEditor();
  const exporting = Boolean(useSvgExportContext());
  const readOnly = useValue("swatch-readonly", () => editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape.id), [editor, shape.id]);
  const colors = getSwatchColors(shape.props);
  const layout = swatchGrid(colors.length, shape.props.w, shape.props.h);
  const canAdd = !exporting && !readOnly && colors.length < SWATCH_MAX_COLORS;
  const [inspected, setInspected] = useState<{ mode: "add"; label: string } | { mode: "edit"; entry: SwatchColor } | null>(null);
  const [editing, setEditing] = useState<SwatchColor | null>(null);
  const renameOwner = useRef<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const body = useRef<HTMLDivElement>(null);

  // Admit each user action against the live shape. Remote updates to other
  // colours, a new layout scale and an inherited lock can all arrive mid-edit.
  const commit = (action: string, change: (before: readonly SwatchColor[]) => readonly SwatchColor[] | null) => {
    const current = editor.getShape<SwatchShape>(shape.id);
    if (exporting || !current || current.type !== SWATCH_SHAPE_TYPE || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(current)) return false;
    const before = getSwatchColors(current.props);
    const next = change(before);
    const head = next?.[0];
    if (!next || !head) return false;
    const resized = before.length === next.length ? {} : {
      w: current.props.w * computeSwatchWidth(next.length) / computeSwatchWidth(before.length),
      h: current.props.h * computeSwatchHeight(next.length) / computeSwatchHeight(before.length),
    };
    editor.markHistoryStoppingPoint(action);
    editor.updateShape<SwatchShape>({
      id: current.id, type: current.type,
      props: { ...resized, color: head.color, label: head.label, colors: next },
    });
    return true;
  };
  const sameEntry = (a: SwatchColor, b: SwatchColor) => a.id === b.id && a.color === b.color && a.label === b.label;
  const editEntry = (target: SwatchColor, color: string, label: string) => commit("修改色卡颜色", current =>
    current.some(item => sameEntry(item, target)) ? current.map(item => item.id === target.id ? { ...item, color, label } : item) : null);
  const focusHex = (id: string) => {
    const button = `[data-swatch-hex="${CSS.escape(id)}"]`;
    requestAnimationFrame(() => body.current?.querySelector<HTMLButtonElement>(button)?.focus({ preventScroll: true }));
  };
  const removeEntry = (target: SwatchColor) => {
    let nextFocus: string | undefined;
    const saved = commit("删除色卡颜色", current => {
      const index = current.findIndex(item => sameEntry(item, target));
      if (index < 0 || current.length <= 1) return null;
      nextFocus = (current[index + 1] ?? current[index - 1])?.id;
      return current.filter(item => item.id !== target.id);
    });
    if (saved && nextFocus) focusHex(nextFocus);
    return saved;
  };
  const openAddColor = () => {
    if (canAdd) setInspected({ mode: "add", label: nextSwatchColorLabel(colors.length) });
  };
  const appendEntry = (color: string, label: string) => {
    const entry = createSwatchColor(color, label);
    const saved = commit("添加色卡颜色", current =>
      current.length >= SWATCH_MAX_COLORS ? null : [...current, entry]);
    if (saved) focusHex(entry.id);
    return saved;
  };
  const finishRename = (target: SwatchColor, save: boolean, focus: boolean) => {
    if (renameOwner.current !== target.id) return;
    renameOwner.current = null;
    setEditing(null);
    const trimmed = draftLabel.trim();
    if (save && trimmed && trimmed !== target.label) editEntry(target, target.color, trimmed);
    if (focus) requestAnimationFrame(() => body.current?.querySelector<HTMLButtonElement>(`[data-swatch-name="${CSS.escape(target.id)}"]`)?.focus({ preventScroll: true }));
  };
  const swallow = (event: PointerEvent | MouseEvent) => event.stopPropagation();

  return <>
    <HTMLContainer className={styles.swatchShape} style={{
      width: shape.props.w,
      height: shape.props.h,
      "--swatch-scale": layout.scale,
    } as CSSProperties}>
      <WarmTooltipGroup><div ref={body} className={styles.swatchBody}
        onKeyDownCapture={event => editor.markEventAsHandled(event.nativeEvent)}
        onKeyUpCapture={event => editor.markEventAsHandled(event.nativeEvent)}>
        <div className={styles.swatchColorRow} style={{
          gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
        }}>
          {colors.map((entry, index) => <div key={entry.id} className={styles.swatchColorCell}>
            {exporting ? <code className={styles.swatchHex}>{entry.color.toUpperCase()}</code> :
              <button type="button" className={styles.swatchHex} aria-label={`核对第 ${index + 1} 色 ${entry.color.toUpperCase()}`}
                aria-haspopup="dialog" data-swatch-hex={entry.id} onPointerDown={swallow}
                onClick={event => { event.stopPropagation(); setInspected({ mode: "edit", entry }); }}>{entry.color.toUpperCase()}</button>}
            {exporting ? <span className={styles.swatchChip} style={{ backgroundColor: entry.color }} /> :
              <button type="button" className={styles.swatchChip} disabled={readOnly} aria-haspopup="dialog"
                aria-label={`${entry.label} 颜色`}
                style={{ backgroundColor: entry.color }} onPointerDown={swallow}
                onClick={event => { event.stopPropagation(); setInspected({ mode: "edit", entry }); }} />}
            {exporting ? <span className={styles.swatchLabel}>{entry.label}</span> : editing?.id === entry.id && !readOnly ? (
              <input aria-label="颜色名称" autoFocus className={styles.swatchLabelInput} maxLength={48}
                onBlur={() => finishRename(editing, true, false)} onChange={event => setDraftLabel(event.target.value)}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  if (event.key === "Enter" || event.key === "Escape") {
                    event.preventDefault();
                    finishRename(editing, event.key === "Enter", true);
                  }
                }} onPointerDown={swallow} value={draftLabel} />
            ) : <button type="button" className={styles.swatchLabel} data-swatch-name={entry.id}
              aria-label={`重命名颜色 ${entry.label}`} disabled={readOnly}
              onClick={event => {
                event.stopPropagation();
                renameOwner.current = entry.id;
                setDraftLabel(entry.label);
                setEditing(entry);
              }} onPointerDown={swallow}>{entry.label}</button>}
          </div>)}
        </div>
        {canAdd && <div className={styles.swatchAddCell}>
          <TooltipButton aria-label="添加颜色" aria-haspopup="dialog" className={styles.swatchAdd} onClick={event => { event.stopPropagation(); openAddColor(); }}
            onPointerDown={swallow} title={`添加颜色（最多 ${SWATCH_MAX_COLORS} 个）`} type="button">
            <svg fill="none" height="16" viewBox="0 0 16 16" width="16">
              <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
            </svg>
          </TooltipButton>
        </div>}
      </div></WarmTooltipGroup>
    </HTMLContainer>
    {shape.props.mounts && shape.props.mounts.length > 0 && (
      <SwatchMounts
        width={shape.props.w}
        height={shape.props.h}
        scale={layout.scale}
        mounts={shape.props.mounts}
        exporting={exporting}
        onRemove={exporting || readOnly ? undefined : mountId => {
          const current = editor.getShape<SwatchShape>(shape.id);
          if (!current || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(current)) return;
          editor.updateShape<SwatchShape>({ id: shape.id, type: SWATCH_SHAPE_TYPE, props: {
            mounts: (current.props.mounts ?? []).filter(mount => mount.id !== mountId),
          } });
        }}
      />
    )}
    {!exporting && inspected && <SwatchColorInspector
      initialColor={inspected.mode === "edit" ? inspected.entry.color : undefined}
      initialLabel={inspected.mode === "edit" ? inspected.entry.label : inspected.label}
      readOnly={readOnly}
      stale={inspected.mode === "add" ? colors.length >= SWATCH_MAX_COLORS : !colors.some(item => sameEntry(item, inspected.entry))}
      onApply={(color, label) => inspected.mode === "add"
        ? appendEntry(color, label)
        : editEntry(inspected.entry, color, label)}
      onRemove={inspected.mode === "edit" && colors.length > 1 ? () => removeEntry(inspected.entry) : undefined}
      onClose={() => setInspected(null)}
    />}
  </>;
}
