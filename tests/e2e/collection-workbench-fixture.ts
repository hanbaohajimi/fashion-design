import type { Page } from "@playwright/test";
import type { StudioSummary } from "../../packages/shared/src/studio";

export async function seedCollectionWorkbench(
  page: Page,
  projectId: string,
  data: StudioSummary,
) {
  const now = "2026-11-15T00:00:00Z";
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const heroes = new Map<string, string>();
  function hero(id: string) {
    const index = Math.max(0, data.collections.findIndex(item => item.id === id));
    const assetId = heroes.get(id) ?? data.assets[index]?.id ?? data.assets[0]?.id ?? "asset-front";
    const asset = data.assets.find(item => item.id === assetId);
    return { assetId, url: asset?.url ?? "/visual-garment.svg", thumbnailUrl: asset?.thumbnailUrl ?? null };
  }
  const details = (id: string) => ({
    id,
    projectId,
    name: data.collections.find((item) => item.id === id)?.name ?? "新系列",
    createdAt: now,
    updatedAt: now,
    hero: hero(id),
    sourceGarmentType: { code: "jacket", label: "夹克" },
    dna: {
      extractionStatus: "ready",
      fabrics: ["哑光棉尼龙"],
      moodWords: ["克制"],
      palette: [{ hex: "#263950", name: "藏蓝" }],
      referenceFileIds: [],
      signatureDetails: [],
      silhouettes: ["宽松短款"],
      locks: {
        fabrics: false,
        moodWords: false,
        palette: false,
        silhouettes: false,
      },
      updatedAt: now,
    },
  });
  await page.route("**/api/collections**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const id = path.split("/")[3];
    if (method !== "GET")
      writes.push({ path, body: route.request().postDataJSON() });
    if (path === "/api/collections" && method === "POST") {
      const body = route.request().postDataJSON();
      const existing = data.collections.find(item => details(item.id).hero.assetId === body.heroAssetId);
      if (existing) return route.fulfill({ json: details(existing.id) });
      const collection = { id: "collection-created", name: body.name ?? "新建系列" };
      heroes.set(collection.id, body.heroAssetId);
      data.collections.push(collection);
      return route.fulfill({ json: details(collection.id) });
    }
    if (path === "/api/collections" && new URL(route.request().url()).searchParams.get("view") === "directory") {
      const params = new URL(route.request().url()).searchParams;
      const query = params.get("q")?.toLocaleLowerCase() ?? "";
      const matches = data.collections.map(item => details(item.id)).filter(item => [item.name, item.sourceGarmentType.label].some(label => label.toLocaleLowerCase().includes(query)));
      const start = params.has("cursor") ? matches.findIndex(item => item.id === params.get("cursor")) + 1 : 0;
      const items = matches.slice(start, start + Number(params.get("limit") ?? 30)).map(item => ({
        id: item.id, name: item.name, heroAssetId: item.hero.assetId, previewUrl: item.hero.url, garmentTypeLabel: item.sourceGarmentType.label,
        updatedAt: item.updatedAt, lookCount: 1,
      }));
      return route.fulfill({ json: { items, nextCursor: start + items.length < matches.length ? items.at(-1)?.id : null } });
    }
    if (id === "by-hero") {
      const item = data.collections.map(item => details(item.id)).find(item => item.hero.assetId === decodeURIComponent(path.split("/")[4] ?? ""));
      return route.fulfill({ body: JSON.stringify(item ?? null), contentType: "application/json" });
    }
    if (path === "/api/collections")
      return route.fulfill({
        json: data.collections.map((item) => details(item.id)),
      });
    if (!id || !data.collections.some((item) => item.id === id))
      return route.fulfill({ status: 404, json: { message: "系列不存在" } });
    if (path.endsWith("/consistency"))
      return route.fulfill({
        json: {
          referenceLabel: "参考相似度",
          ...(new URL(route.request().url()).searchParams.get("view") === "looks" ? {} : { similarities: [] }),
          looks: [
            {
              assetId: "asset-front",
              analysisStatus: "ready",
              garmentType: { code: "jacket", label: "夹克" },
              isHero: true,
              ordinal: 0,
              similarityScore: null,
              slotKey: null,
              thumbnailUrl: null,
              url: "/visual-garment.svg",
              variationAxis: null,
              warningIgnored: false,
            },
          ],
        },
      });
    if (path.endsWith("/dna"))
      return route.fulfill({
        json: { ...details(id).dna, ...route.request().postDataJSON() },
      });
    return route.fulfill({ json: details(id) });
  });
  return { writes };
}
