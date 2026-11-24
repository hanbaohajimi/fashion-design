"use client";

import { type ReactNode, useState } from "react";
import { Button, Input, Textarea } from "../../../components/ui";

import type { CollectionDna, PaletteColor } from "./collection-types";
import styles from "./collection-workbench.module.css";
import { PaletteExplorer } from "../../palette/PaletteExplorer";

type LockKey = keyof CollectionDna["locks"];

export function DNACard({
  dna,
  onChange,
}: {
  readonly dna: CollectionDna;
  readonly onChange: (dna: CollectionDna) => void;
}) {
  const [silhouettesText, setSilhouettesText] = useState(
    dna.silhouettes.join("，"),
  );
  const [fabricsText, setFabricsText] = useState(dna.fabrics.join("，"));
  const [moodWordsText, setMoodWordsText] = useState(dna.moodWords.join("，"));
  const [signatureDetailsText, setSignatureDetailsText] = useState(
    dna.signatureDetails.join("，"),
  );

  const setLock = (key: LockKey, locked: boolean): void => {
    onChange({ ...dna, locks: { ...dna.locks, [key]: locked } });
  };
  const setPalette = (palette: readonly PaletteColor[]): void => {
    onChange({ ...dna, palette });
  };

  return (
    <div className={styles.dnaCard}>
      <DnaSection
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
                  aria-label={`移除颜色 ${color.name}`}
                  variant="ghost"
                  size="small"
                  disabled={dna.locks.palette}
                  onClick={() =>
                    setPalette(dna.palette.filter((_, item) => item !== index))
                  }
                  type="button"
                >
                  移除
                </Button>
              </div>
            ))}
          </div>
        )}
        <Button
          className={styles.dnaAdd}
          disabled={dna.locks.palette || dna.palette.length >= 12}
          onClick={() =>
            setPalette([...dna.palette, { hex: "#D8C8B6", name: "新系列色" }])
          }
          type="button"
        >
          {dna.palette.length >= 12 ? "已达上限" : "添加颜色"}
        </Button>
        <PaletteExplorer
          colors={dna.palette}
          disabled={dna.locks.palette}
          onApply={setPalette}
        />
      </DnaSection>

      <DnaSection
        locked={dna.locks.silhouettes}
        onLock={(locked) => setLock("silhouettes", locked)}
        title="廓形"
      >
        <TokenTextarea
          disabled={dna.locks.silhouettes}
          label="廓形关键词，以逗号或换行分隔"
          onChange={(text, values) => {
            setSilhouettesText(text);
            onChange({ ...dna, silhouettes: values });
          }}
          value={silhouettesText}
        />
      </DnaSection>

      <DnaSection
        locked={dna.locks.fabrics}
        onLock={(locked) => setLock("fabrics", locked)}
        title="面料"
      >
        <TokenTextarea
          disabled={dna.locks.fabrics}
          label="面料关键词，以逗号或换行分隔"
          onChange={(text, values) => {
            setFabricsText(text);
            onChange({ ...dna, fabrics: values });
          }}
          value={fabricsText}
        />
      </DnaSection>

      <DnaSection
        locked={dna.locks.moodWords}
        onLock={(locked) => setLock("moodWords", locked)}
        title="情绪词"
      >
        <TokenTextarea
          disabled={dna.locks.moodWords}
          label="情绪关键词，以逗号或换行分隔"
          onChange={(text, values) => {
            setMoodWordsText(text);
            onChange({ ...dna, moodWords: values });
          }}
          value={moodWordsText}
        />
      </DnaSection>

      <DnaSection title="标志性细节">
        <TokenTextarea
          disabled={false}
          label="需要跨品类保留的细节，以逗号或换行分隔"
          onChange={(text, values) => {
            setSignatureDetailsText(text);
            onChange({ ...dna, signatureDetails: values });
          }}
          value={signatureDetailsText}
        />
      </DnaSection>
    </div>
  );
}

function DnaSection({
  children,
  locked,
  onLock,
  title,
}: {
  readonly children: ReactNode;
  readonly locked?: boolean;
  readonly onLock?: (locked: boolean) => void;
  readonly title: string;
}) {
  return (
    <section className={styles.dnaSection} data-locked={locked}>
      <header>
        <div>
          <h3>{title}</h3>
        </div>
        {onLock ? (
          <Button
            variant="ghost"
            size="small"
            aria-pressed={locked}
            onClick={() => onLock(!locked)}
            type="button"
          >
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
  label,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly onChange: (text: string, values: readonly string[]) => void;
  readonly value: string;
}) {
  return (
    <Textarea
      aria-label={label}
      disabled={disabled}
      maxLength={780}
      onChange={(event) => {
        const text = event.target.value;
        const values = text
          .split(/[，,\n]/)
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 12);
        onChange(text, values);
      }}
      rows={2}
      value={value}
    />
  );
}
