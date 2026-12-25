"use client";

import { useId, type CSSProperties } from "react";
import type { FittingDraft } from "./fitting-room-state";
import { fittingCategories } from "./fitting-room-state";
import { categoryGroups, FittingIcon, type CategoryGroup } from "./FittingIcon";
import styles from "./fitting-room.module.css";

type Grade = FittingDraft["grade"];
type Framing = FittingDraft["framing"];
const grades = {
  daylight: ["自然光", "none", "transparent"],
  film: [
    "柔和胶片",
    "contrast(.92) saturate(.85) brightness(1.06)",
    "linear-gradient(#ffe2d659,#b4c8dc59)",
  ],
  cool: [
    "冷调影棚",
    "saturate(.9) brightness(1.06) contrast(1.04)",
    "linear-gradient(#96beff8c,#c8dcff4d)",
  ],
  blue: [
    "蓝调时刻",
    "brightness(.82) contrast(1.1) saturate(1.1)",
    "linear-gradient(#463caabf,#965aaa8c)",
  ],
  mono: ["黑白", "grayscale(1) contrast(1.12) brightness(1.03)", "transparent"],
  golden: [
    "金色时刻",
    "saturate(1.1) brightness(1.02)",
    "linear-gradient(#ffb45a99,#ff8c5066)",
  ],
} satisfies Record<Grade, [string, string, string]>;
const gradeKeys = Object.keys(grades) as Grade[];
const framingNames = { full: "全身", mid: "半身", portrait: "特写" } as const;
const nextFraming = { full: "mid", mid: "portrait", portrait: "full" } as const;

export function sceneGrade(grade: Grade, zoom = 1): CSSProperties {
  return {
    "--figure-zoom": zoom,
    "--scene-filter": grades[grade][1],
    "--scene-tint": grades[grade][2],
  } as CSSProperties;
}

export function FittingSceneTint({ grade }: { grade: Grade }) {
  return (
    <div className={styles.tint} aria-hidden="true">
      {gradeKeys
        .filter((key) => grades[key][2] !== "transparent")
        .map((key) => (
          <span
            key={key}
            data-active={key === grade || undefined}
            style={{ background: grades[key][2] }}
          />
        ))}
    </div>
  );
}

export function FittingViewControls({
  framing,
  canUndo,
  canRedo,
  undo,
  redo,
  frame,
  reset,
}: {
  framing: Framing;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  frame: (value: Framing) => void;
  reset: () => void;
}) {
  return (
    <div
      className={styles.viewControls}
      role="group"
      aria-label="搭配与取景工具"
    >
      <button
        type="button"
        aria-keyshortcuts="Control+Z Meta+Z"
        onClick={undo}
        disabled={!canUndo}
      >
        <FittingIcon name="undo" />
        撤销
      </button>
      <button
        type="button"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
        onClick={redo}
        disabled={!canRedo}
      >
        <FittingIcon name="redo" />
        重做
      </button>
      <button
        type="button"
        className={styles.frameChoice}
        aria-label={"取景：" + framingNames[framing]}
        onClick={() => frame(nextFraming[framing])}
      >
        <FittingIcon name="frame" />
        {framingNames[framing]}
      </button>
      <button type="button" onClick={reset}>
        <FittingIcon name="reset" />
        重置视图
      </button>
    </div>
  );
}

export function FittingFilterControls({
  grade,
  image,
  onGrade,
}: {
  grade: Grade;
  image: string | undefined;
  onGrade: (value: Grade) => void;
}) {
  const name = useId();
  return (
    <div className={styles.filterControls} role="radiogroup" aria-label="场景光色">
      {gradeKeys.map(key => (
        <label className={styles.swatch} key={key}>
          <input type="radio" name={name} value={key} checked={grade === key} onChange={() => onGrade(key)} />
          <span className={styles.faceCrop} aria-hidden="true" style={{
            ...sceneGrade(key),
            backgroundImage: image ? `url("${encodeURI(image).replaceAll('"', "%22")}")` : undefined,
          }} />
          <span>{grades[key][0]}</span>
        </label>
      ))}
    </div>
  );
}

export function FittingCategoryBar({
  value,
  total,
  onChange,
}: {
  value: CategoryGroup | "sets";
  total: number;
  onChange: (group: CategoryGroup) => void;
}) {
  return (
    <div className={styles.categoryBar}>
      <div className={styles.categoryHeading}>
        <span>服饰分类</span>
        <span role="status">{total} {value === "sets" ? "套搭配" : "件单品"}</span>
      </div>
      <div
        className={styles.categories}
        role="group"
        aria-label="按品类浏览项目衣橱"
      >
        {categoryGroups.map((key) => (
          <button
            type="button"
            key={key}
            onClick={() => onChange(key)}
            aria-pressed={key === value}
          >
            <span>
              <FittingIcon name={key} />
            </span>
            {key === "all" ? "全部" : fittingCategories[key]}
          </button>
        ))}
      </div>
    </div>
  );
}
