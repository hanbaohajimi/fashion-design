"use client";

import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Input, Textarea } from "../../../components/ui";
import { WorkspaceIcon } from "../workflow/WorkspaceIcon";

import type { CollectionDna, PaletteColor } from "./collection-types";
import styles from "./collection-workbench.module.css";
import { PaletteExplorer } from "../../palette/PaletteExplorer";
import { PALETTE_LIMIT } from "../../palette/color-exploration";
import { parseDnaTerms, validateDnaTermField, type DnaTermField } from "./collection-dna-validation";

type LockKey = keyof CollectionDna["locks"];

const termExamples: Record<DnaTermField, string> = {
  silhouettes: "例如 直筒，落肩",
  fabrics: "例如 羊毛，细斜纹",
  moodWords: "例如 轻盈，松弛",
  signatureDetails: "例如 撞色滚边，双排明线",
};

export function DNACard({
  dna,
  onChange,
  onSampleImage,
}: {
  readonly dna: CollectionDna;
  readonly onChange: (dna: CollectionDna) => void;
  readonly onSampleImage?: (() => void) | undefined;
}) {
  const addButton = useRef<HTMLButtonElement>(null);
  const nameFields = useRef<(HTMLInputElement | null)[]>([]);
  const focusIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = focusIndex.current;
    if (index === null) return;
    focusIndex.current = null;
    const field = nameFields.current[index];
    if (field) {
      field.focus();
      field.select();
    } else {
      addButton.current?.focus();
    }
  }, [dna.palette.length]);

  const setLock = (key: LockKey, locked: boolean): void => {
    onChange({ ...dna, locks: { ...dna.locks, [key]: locked } });
  };
  const setPalette = (palette: readonly PaletteColor[]): void => {
    onChange({ ...dna, palette });
  };

  return (
    <div className={styles.dnaCard}>
      <DnaSection
        colorCount={dna.palette.length}
        locked={dna.locks.palette}
        onLock={(locked) => setLock("palette", locked)}
        title="色板"
      >
        {dna.palette.length === 0 ? (
          <p className={styles.dnaEmpty}>暂无颜色</p>
        ) : (
          <div className={styles.paletteEditor}>
            {dna.palette.map((color, index) => (
              <div className={styles.paletteRow} key={index}>
                <input
                  aria-label={`色板颜色 ${index + 1}`}
                  disabled={dna.locks.palette}
                  onChange={(event) => {
                    const next = [...dna.palette];
                    next[index] = { ...color, hex: event.target.value };
                    setPalette(next);
                  }}
                  type="color"
                  value={color.hex}
                />
                <Input
                  aria-label={`颜色 ${index + 1} 名称`}
                  ref={element => { nameFields.current[index] = element; }}
                  disabled={dna.locks.palette}
                  maxLength={40}
                  onChange={(event) => {
                    const next = [...dna.palette];
                    next[index] = { ...color, name: event.target.value };
                    setPalette(next);
                  }}
                  value={color.name}
                />
                <code>{color.hex.toUpperCase()}</code>
                <Button
                  aria-label={`移除颜色 ${color.name || "未命名颜色"}（第 ${index + 1} 色）`}
                  variant="ghost"
                  size="small"
                  disabled={dna.locks.palette}
                  onClick={event => {
                    if (event.detail === 0) focusIndex.current = Math.min(index, dna.palette.length - 2);
                    setPalette(dna.palette.filter((_, item) => item !== index));
                  }}
                  type="button"
                >
                  移除
                </Button>
              </div>
            ))}
          </div>
        )}
        <PaletteExplorer
          colors={dna.palette}
          disabled={dna.locks.palette}
          onApply={setPalette}
        >
          <Button
            ref={addButton}
            disabled={dna.locks.palette || dna.palette.length >= PALETTE_LIMIT}
            onClick={event => {
              if (event.detail === 0) focusIndex.current = dna.palette.length;
              setPalette([...dna.palette, { hex: "#D8C8B6", name: "新系列色" }]);
            }}
            type="button"
          >
            <WorkspaceIcon name="add" />
            {dna.palette.length >= PALETTE_LIMIT ? "已达上限" : "添加颜色"}
          </Button>
          {onSampleImage && <Button type="button" data-collection-pick-color disabled={dna.locks.palette || dna.palette.length >= PALETTE_LIMIT}
            onClick={onSampleImage}><WorkspaceIcon name="palette" />从图取色</Button>}
        </PaletteExplorer>
      </DnaSection>

      <DnaSection
        locked={dna.locks.silhouettes}
        onLock={(locked) => setLock("silhouettes", locked)}
        title="廓形"
      >
        <TokenTextarea
          disabled={dna.locks.silhouettes}
          field="silhouettes"
          label="廓形关键词，以逗号或换行分隔"
          onChange={values => onChange({ ...dna, silhouettes: values })}
          values={dna.silhouettes}
        />
      </DnaSection>

      <DnaSection
        locked={dna.locks.fabrics}
        onLock={(locked) => setLock("fabrics", locked)}
        title="面料"
      >
        <TokenTextarea
          disabled={dna.locks.fabrics}
          field="fabrics"
          label="面料关键词，以逗号或换行分隔"
          onChange={values => onChange({ ...dna, fabrics: values })}
          values={dna.fabrics}
        />
      </DnaSection>

      <DnaSection
        locked={dna.locks.moodWords}
        onLock={(locked) => setLock("moodWords", locked)}
        title="情绪词"
      >
        <TokenTextarea
          disabled={dna.locks.moodWords}
          field="moodWords"
          label="情绪关键词，以逗号或换行分隔"
          onChange={values => onChange({ ...dna, moodWords: values })}
          values={dna.moodWords}
        />
      </DnaSection>

      <DnaSection title="标志性细节">
        <TokenTextarea
          disabled={false}
          field="signatureDetails"
          label="需要跨品类保留的细节，以逗号或换行分隔"
          onChange={values => onChange({ ...dna, signatureDetails: values })}
          values={dna.signatureDetails}
        />
      </DnaSection>
    </div>
  );
}

function DnaSection({
  children,
  colorCount,
  locked,
  onLock,
  title,
}: {
  readonly children: ReactNode;
  readonly colorCount?: number;
  readonly locked?: boolean;
  readonly onLock?: (locked: boolean) => void;
  readonly title: string;
}) {
  const titleId = useId();
  return (
    <section className={styles.dnaSection} data-locked={locked}>
      <header>
        <div>
          <h3 id={titleId}>{title}</h3>
          {colorCount !== undefined && (
            <span className={styles.paletteCount}>{colorCount} / {PALETTE_LIMIT}</span>
          )}
        </div>
        {onLock ? (
          <Button
            variant="ghost"
            size="small"
            aria-describedby={titleId}
            aria-pressed={locked}
            onClick={() => onLock(!locked)}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none"
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <rect x="4" y="8.5" width="12" height="9" rx="2" />
              <path d={locked ? "M6.5 8V6a3.5 3.5 0 1 1 7 0v2" : "M6.5 8V6a3.5 3.5 0 1 1 7 0"} />
              <path d="M10 12v2" />
            </svg>
            {locked ? "解锁" : "锁定"}
          </Button>
        ) : null}
      </header>
      <div>{children}</div>
    </section>
  );
}

function TokenTextarea({
  disabled,
  field,
  label,
  onChange,
  values,
}: {
  readonly disabled: boolean;
  readonly field: DnaTermField;
  readonly label: string;
  readonly onChange: (values: readonly string[]) => void;
  readonly values: readonly string[];
}) {
  const signature = JSON.stringify(values);
  const [entry, setEntry] = useState(() => ({ signature, text: values.join("，"), composing: false }));
  const composing = useRef(false);
  const errorId = useId();
  const error = validateDnaTermField(field, values);
  if (!entry.composing && entry.signature !== signature) setEntry({ signature, text: values.join("，"), composing: false });
  const commit = (text: string) => {
    const next = parseDnaTerms(text);
    const nextSignature = JSON.stringify(next);
    setEntry({ signature: nextSignature, text, composing: false });
    if (signature !== nextSignature) onChange(next);
  };
  return <>
    <Textarea aria-label={label} aria-invalid={Boolean(error) || undefined} aria-describedby={error ? errorId : undefined}
      disabled={disabled} rows={2} value={entry.text} placeholder={termExamples[field]}
      onCompositionStart={() => {
        composing.current = true;
        setEntry(current => ({ ...current, composing: true }));
      }}
      onCompositionEnd={event => {
        composing.current = false;
        commit(event.currentTarget.value);
      }}
      onChange={event => {
        const text = event.currentTarget.value;
        if (composing.current) setEntry({ signature, text, composing: true });
        else commit(text);
      }} />
    {error && <small id={errorId} role="alert" aria-live="polite" style={{ color: "var(--color-error)" }}>{error}</small>}
  </>;
}
