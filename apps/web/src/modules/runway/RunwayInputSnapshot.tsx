import type { RunwayRunView, StudioSummary } from "@fashion/shared";
import { ImagePreview } from "../../components/ui";
import { RUNWAY_REFERENCE_LABELS } from "./runway-ui";
import styles from "./runway.module.css";

/** Immutable execution inputs are separate from the next-run editable draft. */
export function RunwayInputSnapshot({
  run,
  data,
}: {
  readonly run: RunwayRunView;
  readonly data: StudioSummary;
}) {
  return (
    <section className={styles.snapshot} aria-label="本次制作需求">
      <p className={styles.prompt}>{run.inputSnapshot.prompt}</p>
      <dl className={styles.snapshotFacts}>
        <div>
          <dt>出场人数</dt>
          <dd>{run.inputSnapshot.modelCount} 人</dd>
        </div>
        <div>
          <dt>背景音乐</dt>
          <dd>{run.inputSnapshot.withMusic ? "有配乐" : "无配乐"}</dd>
        </div>
      </dl>
      <ul className={styles.sourceList}>
        {run.inputSnapshot.inputs.map((input, index) => {
          const snapshot = run.media.find(
            (media) =>
              media.kind === input.kind &&
              media.source.sourceId === input.sourceId &&
              media.source.sourceType === input.sourceType,
          );
          const assetId = input.sourceType === "asset" ? input.sourceId : undefined;
          const source = data.assets.find((asset) => asset.id === assetId);
          const label = `${RUNWAY_REFERENCE_LABELS[input.kind]}参考图 ${index + 1}`;
          return (
            <li key={`${input.kind}:${input.sourceType}:${input.sourceId}`}>
              <span className={styles.sourceImage}>
                <ImagePreview
                  src={snapshot?.contentUrl ?? source?.url}
                  alt={label}
                />
              </span>
              <span>
                <strong>{label}</strong>
              </span>
              {snapshot ? (
                <a href={snapshot.contentUrl} target="_blank" rel="noreferrer">
                  查看原图
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
