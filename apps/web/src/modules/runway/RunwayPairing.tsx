"use client";

import { useEffect, useState } from "react";
import type { RunwayAction, RunwayRunView } from "@fashion/shared";
import { GridDetails } from "../../components/GridDetails";
import { Button, ImagePreview, Notice } from "../../components/ui";
import { AssetPicker } from "../studio/studio-ui";
import { RUNWAY_MEDIA_LABELS, runwayDownloadHref, runwayMediaSlots } from "./runway-ui";
import styles from "./runway.module.css";

function pairingMediaSlots(run: RunwayRunView, kind: "model" | "cloth") {
  const current = run.state.mediaByStage;
  if (current && typeof current === "object" && Array.isArray((current as Record<string, unknown>)[kind])) {
    return runwayMediaSlots(run, kind);
  }
  const byId = new Map(run.media.filter(item => item.kind === kind).map(item => [item.id, item]));
  const ids = run.pendingInput?.[kind === "model" ? "models" : "clothes"];
  if (Array.isArray(ids)) return ids.map(id => byId.get(id) ?? null);
  if (Array.isArray(run.pendingInput?.mediaIds)) return run.pendingInput.mediaIds.flatMap(id => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  return runwayMediaSlots(run, kind, "all");
}

function OriginalImages({ run }: { run: RunwayRunView }) {
  const [viewed, setViewed] = useState(false);
  return (
    <GridDetails
      className={styles.originals}
      onOpenChange={(open) => {
        if (open) setViewed(true);
      }}
    >
      <summary>查看模特和服装原图</summary>
      {viewed && (
        <div className={styles.originalGroups}>
          {(["model", "cloth"] as const).map((kind) => (
            <section key={kind} aria-label={RUNWAY_MEDIA_LABELS[kind] + "原图"}>
              <h4>{RUNWAY_MEDIA_LABELS[kind]}原图</h4>
              <div className={styles.originalGrid}>
                {pairingMediaSlots(run, kind).map((media, index) => {
                  if (!media) return null;
                  const label = RUNWAY_MEDIA_LABELS[kind] + " " + (index + 1);
                  return (
                    <figure key={media.id}>
                      <a
                        href={media.contentUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`查看${label}的原图`}
                      >
                        <ImagePreview src={media.contentUrl} alt={label} retryable={false} />
                      </a>
                      <figcaption>
                        <span>{label}</span>
                        <a
                          href={runwayDownloadHref(media)}
                          download={media.originalName}
                          aria-label={`下载${label}的原图`}
                        >
                          下载原图
                        </a>
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </GridDetails>
  );
}

export function RunwayPairing({
  run,
  canEdit,
  disabled,
  onSubmit,
  onDirty,
  onRefresh,
}: {
  run: RunwayRunView;
  canEdit: boolean;
  disabled: boolean;
  onSubmit: (pairs: NonNullable<RunwayAction["pairings"]>) => void;
  onDirty?: (dirty: boolean) => void;
  onRefresh?: () => void;
}) {
  const modelSlots = pairingMediaSlots(run, "model");
  const clothes = pairingMediaSlots(run, "cloth");
  const models = modelSlots.flatMap((media, slot) => media ? [{ media, slot }] : []);
  const garments = clothes.flatMap((media, index) => media ? [{
    id: media.id,
    url: media.contentUrl,
    thumbnailUrl: null,
    name: `服装 ${index + 1}`,
  }] : []);
  const [initialChoices] = useState(() =>
    Object.fromEntries(
      models.map(({ media: model, slot }) => [
        model.id,
        {
          included: slot < run.inputSnapshot.modelCount,
          clothId: clothes[slot % (clothes.length || 1)]?.id ?? "",
        },
      ]),
    ),
  );
  const [choices, setChoices] = useState(initialChoices);
  const dirty = models.some(({ media: model }) => choices[model.id]?.included !== initialChoices[model.id]?.included ||
    choices[model.id]?.clothId !== initialChoices[model.id]?.clothId);
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const pairs = models.flatMap(({ media: model }) => {
    const choice = choices[model.id];
    return choice?.included && garments.some((item) => item.id === choice.clothId)
      ? [{ modelMediaId: model.id, clothMediaId: choice.clothId }]
      : [];
  });
  const available = new Set([...models.map(({ media }) => media.id), ...garments.map(item => item.id)]);
  const ids = run.pendingInput?.mediaIds;
  const complete = modelSlots.length === models.length && clothes.length === garments.length &&
    models.length > 0 && garments.length > 0 && (!ids || (Array.isArray(ids) && available.size === ids.length &&
      ids.every(id => available.has(id)) && new Set(ids).size === ids.length));
  const allChosen = pairs.length === models.filter(({ media }) => choices[media.id]?.included).length;
  return (
    <form
      className={styles.pairForm}
      aria-label="选择出场配对"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEdit && !disabled && complete && allChosen && pairs.length) onSubmit(pairs);
      }}
    >
      <div className={styles.pairings}>
        {models.map(({ media: model, slot }) => {
          const label = `模特 ${slot + 1}`;
          const choice = choices[model.id];
          const cloth = garments.find((item) => item.id === choice?.clothId);
          const garmentImage = (
            <>
              <span className={styles.pairImage}>
                {cloth ? <ImagePreview src={cloth.url} alt={cloth.name} retryable={false} /> : "选择服装"}
              </span>
              <span className={styles.garmentCaption} id={`garment-${run.id}-${model.id}`}>
                {cloth?.name ?? "服装"}
                {canEdit && <small>换装</small>}
              </span>
            </>
          );
          return (
            <div key={model.id} className={styles.pairing}>
              <div className={styles.pairTop}>
                <strong>{label}</strong>
                {canEdit && (
                  <label>
                    <input
                      type="checkbox"
                      aria-label={label + " 出场"}
                      checked={Boolean(choice?.included)}
                      disabled={disabled || !garments.length}
                      onChange={(event) => {
                        const included = event.target.checked;
                        setChoices((current) => ({
                          ...current,
                          [model.id]: {
                            included,
                            clothId: current[model.id]?.clothId || garments[0]?.id || "",
                          },
                        }));
                      }}
                    />
                    出场
                  </label>
                )}
              </div>
              <div className={styles.pairPictures}>
                <figure>
                  <span className={styles.pairImage}>
                    <ImagePreview src={model.contentUrl} alt={`配对${label}`} />
                  </span>
                  <figcaption>模特原图</figcaption>
                </figure>
                {canEdit ? (
                  <AssetPicker
                    compact
                    selectionPreview={false}
                    assets={garments}
                    label={label + " 的服装"}
                    selected={cloth ? [cloth.id] : []}
                    disabled={disabled}
                    onChange={([clothId]) =>
                      setChoices((current) => ({
                        ...current,
                        [model.id]: {
                          included: Boolean(clothId) && (current[model.id]?.included ?? true),
                          clothId: clothId ?? "",
                        },
                      }))
                    }
                    renderControl={({ openPicker }) => (
                      <button
                        type="button"
                        className={styles.garmentButton}
                        aria-label={label + " 的服装"}
                        aria-describedby={`garment-${run.id}-${model.id}`}
                        onClick={openPicker}
                        disabled={disabled}
                      >
                        {garmentImage}
                      </button>
                    )}
                  />
                ) : (
                  <div>{garmentImage}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <OriginalImages run={run} />
      {!complete && <Notice tone="warning" action={onRefresh && <Button onClick={onRefresh}>重新读取配对素材</Button>}>
        本轮配对素材尚未完整载入。
      </Notice>}
      {complete && !allChosen && <Notice tone="warning">请为已勾选的模特选择当前服装。</Notice>}
      {canEdit && (
        <footer className={styles.actionBar}>
          <span role="status">{complete && allChosen && pairs.length === 0 ? "请至少勾选一位出场模特" : `已选 ${pairs.length} 组搭配`}</span>
          <Button type="submit" variant="primary" disabled={disabled || !complete || !allChosen || !pairs.length}>
            确认搭配，开始试衣
          </Button>
        </footer>
      )}
    </form>
  );
}
