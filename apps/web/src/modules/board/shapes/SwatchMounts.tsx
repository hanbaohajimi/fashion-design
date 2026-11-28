import { useState } from "react";
import type { Mount } from "./material-appearance";
import { MountRenderer } from "./mount-renderers";
import styles from "./swatch-mounts.module.css";

interface SwatchMountsProps {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly mounts: readonly Mount[];
  readonly exporting: boolean;
  readonly onRemove?: ((mountId: string) => void) | undefined;
}

export function SwatchMounts({ width, height, scale, mounts, exporting, onRemove }: SwatchMountsProps) {
  const [hoveredMountId, setHoveredMountId] = useState<string | null>(null);
  const referenceShapeWidth = width / scale;

  return (
    <svg className={styles.mounts} width={width} height={height} data-exporting={exporting || undefined}>
      {mounts.map(mount => (
        <g
          aria-label={onRemove ? `删除${mount.type}固定件` : undefined}
          className={onRemove ? styles.interactive : undefined}
          key={mount.id}
          onBlur={() => setHoveredMountId(null)}
          onFocus={() => setHoveredMountId(mount.id)}
          onKeyDown={event => {
            if (onRemove && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              event.stopPropagation();
              onRemove(mount.id);
            }
          }}
          onPointerEnter={() => setHoveredMountId(mount.id)}
          onPointerLeave={() => setHoveredMountId(null)}
          role={onRemove ? "button" : undefined}
          tabIndex={onRemove ? 0 : undefined}
          transform={`translate(${mount.x * width}, ${mount.y * height})`}
        >
          <g className={styles.drop}>
            <g transform={`scale(${scale})`}>
              {onRemove && <circle r={16} fill="transparent" className={styles.hitArea} />}
              <MountRenderer mount={{ ...mount, x: 0, y: 0 }} referenceShapeWidth={referenceShapeWidth} />
              {hoveredMountId === mount.id && onRemove && (
                <g
                  className={styles.hitArea}
                  onPointerDown={event => {
                    event.stopPropagation();
                    event.preventDefault();
                  }}
                  onPointerUp={event => {
                    event.stopPropagation();
                    event.preventDefault();
                    onRemove(mount.id);
                  }}
                  onClick={event => {
                    event.stopPropagation();
                    event.preventDefault();
                  }}
                >
                  <circle cx={10} cy={-10} fill="#b2381f" r={8} stroke="white" strokeWidth="1.2" />
                  <text
                    className={styles.removeMark}
                    dominantBaseline="central"
                    fill="white"
                    fontSize="10"
                    fontWeight="bold"
                    textAnchor="middle"
                    x={10}
                    y={-10}
                  >
                    ✕
                  </text>
                </g>
              )}
            </g>
          </g>
        </g>
      ))}
    </svg>
  );
}
