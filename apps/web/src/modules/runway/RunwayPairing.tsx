"use client";

import { useState } from "react";
import type { RunwayAction, RunwayRunView } from "@fashion/shared";
import { GridDetails } from "../../components/GridDetails";
import { Button, ImagePreview } from "../../components/ui";
import { AssetPicker } from "../studio/studio-ui";
import { RUNWAY_MEDIA_LABELS, runwayDownloadHref, stageMedia } from "./runway-ui";
import styles from "./runway.module.css";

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
                {stageMedia(run, kind).map((media, index) => {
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
}: {
  run: RunwayRunView;
  canEdit: boolean;
  disabled: boolean;
  onSubmit: (pairs: NonNullable<RunwayAction["pairings"]>) => void;
}) {
  const models = stageMedia(run, "model");
  const clothes = stageMedia(run, "cloth");
  const garments = clothes.map((media, index) => ({
    id: media.id,
    url: media.contentUrl,
    thumbnailUrl: null,
    name: `服装 ${index + 1}`,
  }));
  const [choices, setChoices] = useState(() =>
    Object.fromEntries(
      models.map((model, index) => [
        model.id,
        {
          included: index < run.inputSnapshot.modelCount,
          clothId: clothes[index % (clothes.length || 1)]?.id ?? "",
        },
      ]),
    ),
  );
  const pairs = models.flatMap((model) => {
    const choice = choices[model.id];
    return choice?.included && garments.some((item) => item.id === choice.clothId)
      ? [{ modelMediaId: model.id, clothMediaId: choice.clothId }]
      : [];
  });
  return (
    <form
      className={styles.pairForm}
      aria-label="选择出场配对"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEdit && !disabled && pairs.length) onSubmit(pairs);
      }}
    >
      <div className={styles.pairings}>
        {models.map((model, index) => {
          const label = `模特 ${index + 1}`;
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
                      checked={Boolean(choice?.included && cloth)}
                      disabled={disabled || !clothes.length}
                      onChange={(event) => {
                        const included = event.target.checked;
                        setChoices((current) => ({
                          ...current,
                          [model.id]: {
                            included,
                            clothId: current[model.id]?.clothId || clothes[0]?.id || "",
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
      {canEdit && (
        <footer className={styles.actionBar}>
          <span role="status">已选 {pairs.length} 组搭配</span>
          <Button type="submit" variant="primary" disabled={disabled || !pairs.length}>
            确认搭配，开始试衣
          </Button>
        </footer>
      )}
    </form>
  );
}
