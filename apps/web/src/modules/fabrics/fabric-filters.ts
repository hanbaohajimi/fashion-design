import type { Fabric, FabricListQuery } from "./fabric-types";

export type FabricSpecs = Pick<FabricListQuery, "category" | "fiber" | "supplier" | "minWeightGsm" | "maxWeightGsm">;
type Scope = NonNullable<FabricListQuery["scope"]>;
const specKeys = ["category", "fiber", "supplier", "minWeightGsm", "maxWeightGsm"] as const;

export function readFabricFilters(params: Pick<URLSearchParams, "get">) {
  const specs: { -readonly [K in keyof FabricSpecs]: FabricSpecs[K] } = {};
  for (const [key, max] of [["category", 80], ["fiber", 60], ["supplier", 160]] as const) {
    const value = params.get(key)?.trim();
    if (value && value.length <= max) specs[key] = value;
  }
  for (const key of ["minWeightGsm", "maxWeightGsm"] as const) {
    const text = params.get(key)?.trim();
    const value = Number(text);
    if (text && Number.isFinite(value) && value >= 0 && value <= 10_000 &&
        (key === "minWeightGsm" || value > 0)) specs[key] = value;
  }
  if (specs.minWeightGsm !== undefined && specs.maxWeightGsm !== undefined && specs.minWeightGsm > specs.maxWeightGsm) {
    delete specs.minWeightGsm;
    delete specs.maxWeightGsm;
  }
  const rawScope = params.get("scope");
  const scope: Scope = rawScope === "preset" || rawScope === "user" ? rawScope : "all";
  return { scope, specs, search: (params.get("search") ?? "").slice(0, 120) };
}

export function fabricFilterHref(current: URL, update: { scope?: Scope; specs?: FabricSpecs; search?: string }) {
  const url = new URL(current);
  if (update.scope === "all") url.searchParams.delete("scope");
  else if (update.scope) url.searchParams.set("scope", update.scope);
  if (update.search !== undefined) {
    if (update.search) url.searchParams.set("search", update.search);
    else url.searchParams.delete("search");
  }
  if (update.specs) {
    for (const key of specKeys) {
      const value = update.specs[key];
      if (value === undefined) url.searchParams.delete(key);
      else url.searchParams.set(key, String(value));
    }
  }
  return url.pathname + url.search + url.hash;
}

export function canManageFabric(fabric: Fabric): boolean {
  return fabric.canManage;
}

export function filterFabricsByTag(
  fabrics: readonly Fabric[],
  query: string,
): readonly Fabric[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return fabrics;
  return fabrics.filter((fabric) =>
    fabric.tags.some((tag) => tag.toLocaleLowerCase().includes(normalized)),
  );
}
