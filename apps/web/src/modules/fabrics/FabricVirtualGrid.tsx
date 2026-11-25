"use client";

import { VirtuosoGrid } from "react-virtuoso";
import { useCallback, useState } from "react";

import type { Fabric } from "./fabric-types";
import { FabricCard } from "./FabricCard";
import { MAX_COMPARED_FABRICS } from "./FabricComparison";
import styles from "./fabrics.module.css";

interface FabricVirtualGridProps {
  readonly compact?: boolean;
  readonly fabrics: readonly Fabric[];
  readonly height?: number | string;
  readonly scrollMode?: "window" | "container";
  readonly addingId?: string | null;
  readonly onAdd?: ((fabric: Fabric) => void) | undefined;
  readonly onChanged?: ((id: string, updated: Fabric | null) => void) | undefined;
  readonly compared?: readonly Fabric[] | null;
  readonly onCompare?: ((fabric: Fabric) => void) | undefined;
}

export function FabricVirtualGrid({
  compact = false,
  fabrics,
  height = 680,
  scrollMode = "container",
  addingId,
  onAdd,
  onChanged,
  compared,
  onCompare,
}: FabricVirtualGridProps) {
  const [flippedIds, setFlippedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const changeFlip = useCallback((id: string, flipped: boolean): void => {
    setFlippedIds((previous) => {
      if (previous.has(id) === flipped) return previous;
      const next = new Set(previous);
      if (flipped) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  return (
    <div
      className={`${styles.virtualGridHost} ${compact ? "" : styles.libraryGridHost}`}
    >
      <VirtuosoGrid
        aria-label="面料卡片列表"
        useWindowScroll={scrollMode === "window"}
        style={scrollMode === "container" ? { height } : undefined}
        data={fabrics}
        computeItemKey={(_, fabric) => fabric.id}
        overscan={200}
        listClassName={`${styles.virtualGrid} ${compact ? "" : styles.libraryVirtualGrid}`}
        itemClassName={`${styles.virtualCell} ${compact ? "" : styles.libraryVirtualCell}`}
        itemContent={(_, fabric) => {
          return (
            <FabricCard
              compact={compact}
              flipped={compact ? undefined : flippedIds.has(fabric.id)}
              onFlipChange={
                compact
                  ? undefined
                  : (flipped) => changeFlip(fabric.id, flipped)
              }
              fabric={fabric}
              key={fabric.id}
              onAdd={onAdd}
              adding={addingId === fabric.id}
              addDisabled={Boolean(addingId)}
              onChanged={onChanged}
              onCompare={compared ? onCompare : undefined}
              compared={compared?.some(item => item.id === fabric.id) ?? false}
              compareFull={compared?.length === MAX_COMPARED_FABRICS}
            />
          );
        }}
      />
    </div>
  );
}
