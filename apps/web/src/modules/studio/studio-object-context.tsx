"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { StudioSummary } from "@fashion/shared";

const AssetNames = createContext<ReadonlyMap<string, string>>(new Map());

export function studioAssetNames(data: Pick<StudioSummary, "assets">) {
  return new Map(data.assets.map((asset, index) => [asset.id, asset.name || `设计图片 ${index + 1}`]));
}

export function StudioAssetNames({
  data,
  children,
}: {
  readonly data: StudioSummary;
  readonly children: ReactNode;
}) {
  const names = useMemo(() => studioAssetNames(data), [data]);
  return <AssetNames.Provider value={names}>{children}</AssetNames.Provider>;
}

export function useStudioAssetName() {
  const names = useContext(AssetNames);
  return (id: string) => names.get(id) ?? `设计图片 ${id.slice(-8)}`;
}
