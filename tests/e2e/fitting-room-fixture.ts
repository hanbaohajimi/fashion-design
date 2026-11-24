import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { FittingRoomSummary } from "../../packages/shared/src/fitting-room";

const imageUrl = "/api/fitting-room/models/default/preview";

export function fittingRoomFixture(projectId: string, canEdit = true): FittingRoomSummary {
  return {
    projectId, canEdit, items: [], outfits: [],
    defaultModel: { id: "model-default-" + projectId, name: "默认模特", url: "/api/fitting-room/models/default/figure", thumbnailUrl: imageUrl },
    presetModels: [],
    capabilities: { front: true, orbit: true },
  };
}

export async function seedFittingRoom(page: Page, projectId?: string) {
  const image = await readFile("apps/api/assets/fitting-room/default-model.webp");
  const figure = await readFile("apps/api/assets/fitting-room/default-figure.webp");
  await page.route("**/api/fitting-room/models/default/figure", route => route.fulfill({ body: figure, contentType: "image/webp" }));
  await page.route("**" + imageUrl, route => route.fulfill({ body: image, contentType: "image/webp" }));
  await page.route("**/api/fitting-room/models", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(/\/api\/projects\/[^/]+\/fitting-room$/u, route => {
    const id = new URL(route.request().url()).pathname.split("/")[3];
    if (!id) throw new Error("试衣间测试缺少项目编号");
    return projectId && projectId !== id ? route.fallback() : route.fulfill({ json: fittingRoomFixture(id) });
  });
  return figure;
}
