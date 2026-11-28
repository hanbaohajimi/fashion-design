import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PROJECT, NOW } from "../visual/fixtures";
import type { FittingFrontView, FittingOrbitView, FittingRoomSummary } from "../../packages/shared/src/fitting-room";
import { fittingSelectionContent } from "../../packages/shared/src/fitting-room";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";
import { fittingRoomFixture, seedFittingRoom } from "./fitting-room-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";
import { generatedFilesFixture } from "./generated-files-fixture";

test("保存套装失败在弹窗内提示，取消另存后仍更新原套装", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  await seedFittingRoom(page);
  const room = fittingRoomFixture(PROJECT);
  const base = `**/api/projects/${PROJECT}/fitting-room`;
  const revision = {
    id: "coat-revision", itemId: "coat", version: 1, createdAt: NOW, name: "藏蓝外套", category: "top" as const,
    sourceAssetId: "source-coat", assetId: "source-coat", display: "hanger" as const,
    anchor: { x: .5, y: .08 }, reviewed: true, sourceKind: "isolated" as const, generatedCompletion: false,
    url: room.defaultModel.thumbnailUrl,
  };
  room.items.push({
    id: "coat", projectId: PROJECT, name: revision.name, version: 1, archived: false,
    revisions: [revision], currentRevision: revision,
  });
  const requests: Array<{ name: string; requestKey: string; outfitId?: string; expectedVersion?: number }> = [];
  await page.route(base, route => route.fulfill({ json: room }));
  await page.route(base + "/front?**", route => route.fulfill({ status: 200, body: "" }));
  await page.route(base + "/outfits", route => {
    const body = route.request().postDataJSON() as typeof requests[number];
    requests.push(body);
    if (requests.length === 1) return route.fulfill({ status: 503, json: { message: "套装保存暂不可用，请重试" } });
    const version = (body.expectedVersion ?? 0) + 1;
    const snapshot = {
      id: `snapshot-${version}`, outfitId: "saved-outfit", projectId: PROJECT, version,
      name: body.name, items: [{ ...revision, layer: 0, wearNote: "" }],
      prompt: "", createdAt: NOW, layeringConfirmed: false,
    };
    return route.fulfill({ json: {
      id: "saved-outfit", projectId: PROJECT, name: body.name, version, currentSnapshot: snapshot, snapshots: [snapshot],
    } });
  });
  await page.goto(`/fitting-room?projectId=${PROJECT}`);
  await page.getByRole("tab", { name: "项目衣橱" }).click();
  await page.getByRole("button", { name: revision.name, exact: true }).click();
  await page.getByRole("tab", { name: "当前搭配" }).click();
  const openSave = page.getByRole("button", { name: "保存套装", exact: true });
  const dialog = page.getByRole("dialog", { name: "保存套装", exact: true });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await openSave.click();
  await dialog.getByRole("textbox", { name: "套装名称" }).fill("通勤搭配");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("套装保存暂不可用，请重试", { timeout: 4_000 });
  await expect(dialog.getByRole("textbox", { name: "套装名称" })).toHaveValue("通勤搭配");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(requests[1]).toEqual(requests[0]);

  await openSave.click();
  await dialog.getByRole("button", { name: "另存为新套装" }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await openSave.click();
  await expect(dialog.getByRole("button", { name: "另存为新套装" })).toBeVisible();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(requests[2]).toMatchObject({ outfitId: "saved-outfit", expectedVersion: 1 });
});

test("手动加单品、快速换模特、失败重试、拖动 360° 并恢复草稿", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const photo = await seedFittingRoom(page);
  const room: FittingRoomSummary = fittingRoomFixture(PROJECT);
  const base = `**/api/projects/${PROJECT}/fitting-room`;
  const frontRuns = new Map<string, FittingFrontView>();
  const requests: { front: number; orbit: number } = { front: 0, orbit: 0 };
  const alternate = { id: "model-alt", name: "工作室模特", url: "/alt-model.webp", thumbnailUrl: "/alt-model.webp", accountModelId: "my-model" };
  const currentOrbit: FittingOrbitView = { id: "orbit-1", status: "ready", frontAssetId: "front-alt", error: null };

  await page.route(base, route => route.fulfill({ json: room }));
  await page.route("**/alt-model.webp", route => route.fulfill({ body: photo, contentType: "image/webp" }));
  await page.route("**/front-*.webp", route => route.fulfill({ body: photo, contentType: "image/webp" }));
  await page.route(base + "/images?**", route => route.fulfill({ json: { nextCursor: null,
    items: ["燕麦上衣参考", "深色长裤参考"].map((name, i) => ({
      id: "source-" + i, kind: "asset", name, url: "/alt-model.webp", thumbnailUrl: "/alt-model.webp",
    })) } }));
  await page.route(base + "/items", route => {
    const body = route.request().postDataJSON();
    const itemId = body.source.id;
    const revision = {
      id: "revision-" + itemId, version: 1, itemId, createdAt: NOW, name: body.name, category: body.category,
      sourceAssetId: itemId, assetId: itemId, display: "hanger" as const, anchor: { x: .5, y: .08 },
      reviewed: true, sourceKind: "isolated" as const, generatedCompletion: false, url: "/alt-model.webp",
    };
    const item = { id: itemId, projectId: PROJECT, name: body.name, version: 1, archived: false, currentRevision: revision, revisions: [revision] };
    room.items.push(item);
    return route.fulfill({ json: item });
  });
  await page.route("**/api/fitting-room/models", route => route.fulfill({ json: {
    items: [{ ...alternate, id: "my-model" }], nextCursor: null,
  } }));
  await page.route(base + "/models/bind", route => route.fulfill({
    json: route.request().postDataJSON().model.kind === "default" ? room.defaultModel : alternate,
  }));
  await page.route(base + "/models/model-alt", route => route.fulfill({ json: alternate }));
  await page.route(base + "/front?**", route => {
    const query = new URL(route.request().url()).searchParams;
    const value = frontRuns.get(query.get("modelAssetId") ?? "");
    return value ? route.fulfill({ json: value }) : route.fulfill({ status: 200, body: "" });
  });
  await page.route(base + "/front", route => {
    const body = route.request().postDataJSON();
    const id = requests.front++;
    const value: FittingFrontView = {
      id: "trial-" + id, snapshotId: "snapshot", modelAssetId: body.modelAssetId,
      taskId: "task-" + id, status: id === 0 ? "failed" : "queued",
      error: id === 0 ? "正面试穿未成功，请重新试穿" : null, results: [], createdAt: NOW,
      hotspots: null, orbit: null, selectionHash: createHash("sha256").update(fittingSelectionContent(body.items)).digest("hex"),
    };
    frontRuns.set(value.modelAssetId, value);
    return route.fulfill({ json: value });
  });
  await page.route(base + "/orbits", route => {
    requests.orbit++;
    const old = frontRuns.get(alternate.id);
    if (!old) throw new Error("缺少此模特的试穿记录");
    frontRuns.set(alternate.id, { ...old, orbit: currentOrbit });
    return route.fulfill({ json: currentOrbit });
  });
  await page.route(base + "/orbits/orbit-1/manifest", route => route.fulfill({ json: {
    frameWidth: 32, frameHeight: 48, columns: 2, rows: 2, frameCount: 4, sheetCount: 1,
    poster: "/front-alt.webp", back: "/front-alt.webp", sheets: ["/orbit-sheet.svg"],
  } }));
  await page.route("**/orbit-sheet.svg", route => route.fulfill({ contentType: "image/svg+xml", body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="96"><rect width="64" height="96" fill="white"/><rect x="11" y="3" width="10" height="40" fill="#354437"/><rect x="27" y="51" width="10" height="40" fill="#675143"/></svg>',
  }));

  await page.goto(`/wardrobe?projectId=${PROJECT}`);
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}`);
  await expect(page.getByRole("tablist", { name: "试衣间选项" }).getByRole("tab"))
    .toHaveText(["当前搭配", "项目衣橱", "模特"]);
  await expect(page.getByAltText("默认模特参考图")).toBeVisible();

  async function add(source: string, name: string, category: string) {
    const addButton = page.getByRole("button", { name: "添加单品", exact: true });
    if (await addButton.isVisible()) await addButton.click();
    else await page.getByRole("button", { name: "从项目中添加单品", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "加入试衣间" });
    await dialog.getByRole("button", { name: source, exact: true }).click();
    await dialog.getByRole("textbox", { name: "单品名称" }).fill(name);
    await dialog.getByRole("button", { name: "品类", exact: true }).click();
    await page.getByRole("option", { name: category === "top" ? "上装" : "下装", exact: true }).click();
    await dialog.getByRole("button", { name: "加入试衣间", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name, exact: true }).click();
  }
  await add("燕麦上衣参考", "燕麦卫衣", "top");
  await add("深色长裤参考", "深色长裤", "bottom");
  await expect(requests.front).toBe(0);
  await page.getByRole("button", { name: "试穿这套", exact: true }).click();
  await expect(page.getByRole("alert").getByText("正面试穿未成功，请重新试穿")).toBeVisible();
  await page.getByRole("button", { name: "重新试穿", exact: true }).click();
  await expect(page.getByRole("button", { name: "正在试穿", exact: true })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "正面试穿已排队" })).toBeVisible();
  await page.getByRole("tab", { name: "模特", exact: true }).click();
  await page.getByRole("button", { name: alternate.name, exact: true }).click();
  await expect(page.getByAltText("工作室模特参考图")).toBeVisible();
  await expect(page.getByRole("button", { name: "更换 深色长裤", exact: true })).toBeVisible();
  const pending = frontRuns.get(room.defaultModel.id);
  if (!pending) throw new Error("默认模特的试穿尚未提交");
  frontRuns.set(room.defaultModel.id, { ...pending, status: "ready", hotspots: [], results: [{ assetId: "front-default", url: "/front-default.webp" }] });
  await expect(page.getByAltText("默认模特正面试穿")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    document.addEventListener("animationstart", event => {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.animationName.includes("fitting-room-reveal")) {
        document.documentElement.dataset.fittingReveal = getComputedStyle(event.target).animationDuration;
      }
      if (event.animationName.includes("fitting-room-scan")) {
        document.documentElement.dataset.fittingScan = getComputedStyle(event.target, "::before").animationDuration;
      }
    });
  });
  await page.getByRole("button", { name: "试穿这套", exact: true }).click();
  const other = frontRuns.get(alternate.id);
  if (!other) throw new Error("新模特的试穿尚未提交");
  frontRuns.set(alternate.id, { ...other, status: "ready",
    hotspots: [{ revisionId: "revision-source-0", x: .5, y: .32 }],
    results: [{ assetId: "front-alt", url: "/front-alt.webp" }] });
  await expect(page.getByAltText("工作室模特正面试穿")).toBeVisible();
  const stage = page.getByRole("region", { name: "模特展示", exact: true });
  await expect(stage.getByRole("button", { name: "更换展示模特", exact: true })).toHaveCount(0);
  await expect(stage.getByText("正面试穿", { exact: true })).toHaveCount(0);
  await expect(page.getByText("正面试穿已完成", { exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-fitting-reveal", "1.05s");
  await expect(page.locator("html")).toHaveAttribute("data-fitting-scan", "1.05s");
  await expect(page.getByRole("button", { name: "更换燕麦卫衣", exact: true })).toBeVisible();
  const compare = page.getByRole("button", { name: "对比模特参考图" });
  await compare.click();
  await expect(compare).toHaveAttribute("aria-pressed", "true");
  await expect(stage.getByAltText("工作室模特参考图")).toBeVisible();
  await expect(stage.getByRole("button", { name: "更换燕麦卫衣" })).toBeHidden();
  await compare.press("Space");
  await expect(compare).toHaveAttribute("aria-pressed", "false");
  await expect(stage.getByAltText("工作室模特正面试穿")).toBeVisible();
  await expect(stage.getByRole("button", { name: "更换燕麦卫衣" })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "生成 360° 展示", exact: true }).click();
  await page.getByRole("button", { name: "查看 360° 展示", exact: true }).click();
  await page.getByRole("button", { name: "背面", exact: true }).click();
  await expect(page.getByRole("slider", { name: "旋转角度" })).toHaveValue("180");
  const canvas = page.locator("canvas[aria-label='转台当前画面']");
  await expect(canvas).toBeVisible();
  const viewport = await page.locator("[data-orbit-viewport]").boundingBox();
  if (!viewport) throw new Error("转台画面缺失");
  await page.mouse.move(viewport.x + 0.4 * viewport.width, viewport.y + 0.4 * viewport.height);
  await page.mouse.down();
  await page.mouse.move(viewport.x + 0.6 * viewport.width, viewport.y + 0.4 * viewport.height, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole("slider", { name: "旋转角度" })).not.toHaveValue("180");
  await page.getByRole("button", { name: "返回搭配", exact: true }).click();
  await expect(page.getByRole("button", { name: "查看 360° 展示", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL(`/${PROJECT}`);
  await openCanvasFunction(page, "试衣间");
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`);
  await expect(page.getByRole("button", { name: "查看 360° 展示", exact: true })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    document.addEventListener("animationstart", event => {
      if (event.animationName.includes("fitting-room-reveal")) document.documentElement.dataset.replayedTryOn = "true";
    });
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "查看 360° 展示", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "更换燕麦卫衣", exact: true })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-replayed-try-on", "true");
  await expect(page.getByRole("button", { name: "知道了", exact: true })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "本机草稿恢复" })).toHaveCount(0);
  await expect(page.locator("header").getByText("Atelier", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "试衣间项目" })).toBeVisible();
  expect(requests).toEqual({ front: 3, orbit: 1 });
  await page.screenshot({ path: "output/playwright/fitting-room-front.png" });
  await page.setViewportSize({ width: 960, height: 760 });
  await page.getByRole("tab", { name: "模特", exact: true }).click();
  await expect(page.getByRole("button", { name: "从当前项目选图", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "output/playwright/fitting-room-models.png" });
});

test("优先恢复已完成的试穿，可打开旧转台且只在明确重做时生成", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true });
  const figure = await seedFittingRoom(page);
  const room = fittingRoomFixture(PROJECT);
  const base = `**/api/projects/${PROJECT}/fitting-room`;
  const revision = {
    id: "saved-coat-revision", itemId: "saved-coat", version: 1, createdAt: NOW, name: "已试穿的外套",
    category: "outerwear" as const, sourceAssetId: "coat-photo", assetId: "coat-photo", display: "hanger" as const,
    anchor: { x: .5, y: .08 }, reviewed: true, sourceKind: "isolated" as const, generatedCompletion: false,
    url: room.defaultModel.thumbnailUrl,
  };
  room.items.push({
    id: revision.itemId, projectId: PROJECT, name: revision.name, version: 1, archived: false,
    revisions: [revision], currentRevision: revision,
  });
  const items = [{ revisionId: revision.id, layer: 2, wearNote: "敞开穿" }];
  const selectionHash = createHash("sha256").update(fittingSelectionContent(items)).digest("hex");
  const frontUrl = "/restored-front.webp";
  const front: FittingFrontView = {
    id: "saved-front", snapshotId: "saved-snapshot", modelAssetId: room.defaultModel.id,
    taskId: "saved-task", status: "ready", error: null, createdAt: NOW, selectionHash, hotspots: [],
    results: [{ assetId: "saved-front-image", url: frontUrl }],
    orbit: { id: "saved-orbit", frontAssetId: "saved-front-image", status: "ready", error: null },
  };
  const selection = { modelId: front.modelAssetId, items, layeringConfirmed: false };
  await page.route(base, route => route.fulfill({ json: {
    ...room,
    lastTryOn: { ...selection, items: [{ revisionId: revision.id, layer: 0, wearNote: "系扣穿" }] },
    lastCompletedTryOn: { tryOnId: front.id, orbitId: "saved-orbit", selection },
  } }));
  let retryOf: string | undefined;
  const newer = { ...front, id: "newer-front", status: "failed" as const, results: [], orbit: null };
  await page.route(base + "/front?**", route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("modelAssetId")).toBe(front.modelAssetId);
    expect(query.get("selectionHash")).toBe(selectionHash);
    const pinned = query.get("tryOnId");
    if (pinned) expect(pinned).toBe(front.id);
    return route.fulfill({ json: pinned ? front : newer });
  });
  await page.route(base + "/front", route => {
    retryOf = route.request().postDataJSON().retryOf;
    return route.fulfill({ json: newer });
  });
  await page.route("**" + frontUrl, route => route.fulfill({ contentType: "image/webp", body: figure }));
  await page.route(base + "/orbits/saved-orbit/manifest", route => route.fulfill({ json: {
    frameWidth: 32, frameHeight: 48, columns: 2, rows: 2, frameCount: 4, sheetCount: 1,
    poster: frontUrl, back: frontUrl, sheets: [frontUrl],
  } }));

  await loadZhiya(page);
  await openCanvasFunction(page, "试衣间");
  await expect(page.getByAltText("默认模特正面试穿")).toHaveAttribute("src", frontUrl);
  await expect(page.getByRole("button", { name: "更换 " + revision.name })).toBeVisible();
  await page.getByRole("button", { name: "查看 360° 展示", exact: true }).click();
  await page.getByRole("button", { name: "背面", exact: true }).click();
  await expect(page.getByRole("slider", { name: "旋转角度" })).toHaveValue("180");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await openCanvasFunction(page, "试衣间");
  await expect(page.getByRole("button", { name: "查看 360° 展示", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "调整 " + revision.name }).click();
  await page.getByText("移除单品", { exact: true }).click();
  await expect(page.getByText("还没有选中单品", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await openCanvasFunction(page, "试衣间");
  await expect(page.getByText("还没有选中单品", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看已有 360° 展示", exact: true }).click();
  await expect(page.getByRole("slider", { name: "旋转角度" })).toBeVisible();
  await page.getByRole("button", { name: "返回搭配", exact: true }).click();
  await expect(page.getByAltText("默认模特正面试穿")).toHaveAttribute("src", frontUrl);
  expect(state.mutations.filter(operation => operation.includes("/fitting-room/"))).toEqual([]);

  await page.getByRole("button", { name: "重新试穿", exact: true }).click();
  await expect.poll(() => retryOf).toBe(newer.id);
  expect(state.mutations.filter(operation => operation.includes("/fitting-room/"))).toEqual([
    `POST /api/projects/${PROJECT}/fitting-room/front`,
  ]);
});

test("旧试衣间链接保留项目、图片和用途", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await seedFittingRoom(page);
  const url = "/api/fitting-room/models/default/preview";
  const base = `**/api/projects/${PROJECT}/fitting-room`;
  await page.route(base + "/images?**", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(base + "/images/file/model-photo", route => route.fulfill({ json: {
    id: "model-photo", kind: "file", name: "已上传模特图", url, thumbnailUrl: url,
  } }));
  await page.route(base + "/images/asset/garment-photo", route => route.fulfill({ json: {
    id: "garment-photo", kind: "asset", name: "画布服装图", url, thumbnailUrl: url,
  } }));

  await page.goto(`/${PROJECT}/studio?tab=wardrobe&fileId=model-photo&use=model`);
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fileId=model-photo&use=model`);
  await expect(page.getByRole("dialog", { name: "从项目选模特图" }).getByAltText("已上传模特图")).toBeVisible();

  for (const openTool of ["wardrobe", "fitting-room"]) {
    await page.goto(`/${PROJECT}?openTool=${openTool}&assetId=garment-photo`);
    await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&assetId=garment-photo&fromProjectId=${PROJECT}`);
    await expect(page.getByRole("dialog", { name: "加入试衣间" }).getByLabel("单品名称")).toHaveValue("画布服装图");
  }
});

test("从画布生成文件带入独立试衣间，确认后才用于试穿", async ({ page }) => {
  const canvas = await generatedFilesFixture(page, { count: 1, canvasCount: 1 });
  await seedFittingRoom(page);
  const base = `**/api/projects/${PROJECT}/fitting-room`;
  const photo = { id: "look-0", kind: "asset" as const, name: "通勤外套 1", url: "/visual-garment.svg", thumbnailUrl: "/visual-garment.svg" };
  const model = { id: "model-from-project", name: "项目模特", url: photo.url, thumbnailUrl: photo.url, source: { kind: photo.kind, id: photo.id } };
  const confirmed: unknown[] = [];
  await page.route(base + "/images?**", route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route(base + "/images/asset/look-0", route => route.fulfill({ json: photo }));
  await page.route(base + "/models/bind", route => {
    confirmed.push(route.request().postDataJSON());
    return route.fulfill({ json: model });
  });
  await page.route(base + "/models/model-from-project", route => route.fulfill({ json: model }));

  async function openImageActions() {
    await openCanvasFunction(page, "生成文件");
    const files = page.getByRole("dialog", { name: "生成文件", exact: true });
    await files.locator(`[data-generated-file-id="asset:${photo.id}"]`).getByRole("button", { name: /^预览 /u }).click();
    return files;
  }
  await loadZhiya(page);
  const garmentFiles = await openImageActions();
  await garmentFiles.getByRole("button", { name: "加入试衣间", exact: true }).click();
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&assetId=${photo.id}&fromProjectId=${PROJECT}`);
  await expect(page.getByRole("dialog", { name: "加入试衣间" }).getByLabel("单品名称")).toHaveValue(photo.name);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`);
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(page).toHaveURL(`/${PROJECT}`);

  const modelFiles = await openImageActions();
  await modelFiles.getByRole("button", { name: "用于试衣模特", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "从项目选模特图" });
  await expect(dialog.getByAltText(photo.name)).toBeVisible();
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&assetId=${photo.id}&use=model&fromProjectId=${PROJECT}`);
  expect(confirmed).toHaveLength(0);
  await dialog.getByRole("button", { name: "使用这张模特图", exact: true }).click();
  await expect(page.getByAltText("项目模特参考图")).toBeVisible();
  await expect(page).toHaveURL(`/fitting-room?projectId=${PROJECT}&fromProjectId=${PROJECT}`);
  expect(confirmed).toEqual([expect.objectContaining({ model: model.source })]);
  expect(canvas.errors).toEqual([]);
});
