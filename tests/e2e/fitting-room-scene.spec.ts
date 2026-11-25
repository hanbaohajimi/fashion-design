import { expect, test, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  FittingOrbitManifest,
  FittingOrbitPlayerData,
  FittingRoomSummary,
} from "../../packages/shared/src/fitting-room";
import type { WardrobeCategory } from "../../packages/shared/src/wardrobe";
import { NOW, PROJECT } from "../visual/fixtures";
import { prepareZhiya } from "./zhiya-fixture";
import { fittingRoomFixture, seedFittingRoom } from "./fitting-room-fixture";

const base = "**/api/projects/" + PROJECT + "/fitting-room";
const captures = "output/fitting-room-loft";
function wardrobe(
  room: FittingRoomSummary,
  name: string,
  category: WardrobeCategory,
  url = "/visual-garment.svg",
) {
  const id = "item-" + category;
  const revision = {
    id: "rev-" + category,
    version: 1,
    itemId: id,
    createdAt: NOW,
    name,
    category,
    sourceAssetId: id,
    assetId: id,
    display: "hanger" as const,
    anchor: { x: 0.5, y: 0.08 },
    reviewed: true,
    sourceKind: "isolated" as const,
    generatedCompletion: false,
    url,
  };
  room.items.push({
    id,
    projectId: PROJECT,
    name,
    version: 1,
    archived: false,
    currentRevision: revision,
    revisions: [revision],
  });
}

async function enter(
  page: Page,
  pieces?: { name: string; category: WardrobeCategory; url: string }[],
) {
  const state = await prepareZhiya(page, {
    realClock: true,
    viewport: { width: 1440, height: 900 },
  });
  await seedFittingRoom(page);
  const room = fittingRoomFixture(PROJECT);
  if (pieces) {
    for (const piece of pieces)
      wardrobe(room, piece.name, piece.category, piece.url);
  } else {
    wardrobe(room, "针织开衫", "top");
    wardrobe(room, "阔腿长裤", "bottom");
    wardrobe(room, "斜挎包", "bag");
  }
  await page.route(base, (route) => route.fulfill({ json: room }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/fitting-room?projectId=" + PROJECT);
  await expect(page.getByAltText("默认模特参考图")).toBeVisible();
  return { room, state };
}

test("Loft 场景的品类、滤镜、取景、撤销和重置均不提交生成", async ({
  page,
}) => {
  const { state } = await enter(page);
  await page.route(base + "/front?**", (route) =>
    route.fulfill({ status: 200, body: "" }),
  );
  const stage = page.locator("[data-fitting-room]");
  const categories = page.getByRole("group", { name: "按品类浏览项目衣橱" });
  await expect(categories).toBeHidden();
  await page.getByRole("tab", { name: "项目衣橱" }).click();
  await expect(categories.getByRole("button")).toHaveText([
    "全部",
    "上装",
    "外套",
    "下装",
    "连体",
    "鞋履",
    "配饰",
  ]);
  await categories.getByRole("button", { name: "配饰" }).click();
  await expect(
    page.getByRole("button", { name: "针织开衫", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "斜挎包", exact: true }).click();
  await page.getByRole("tab", { name: "当前搭配" }).click();
  await expect(page.getByRole("button", { name: "更换 斜挎包" })).toBeVisible();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(page.getByText("还没有选中单品")).toBeVisible();
  await expect(page.getByRole("button", { name: "打开项目衣橱" })).toBeVisible();
  await expect(stage.getByText("先选几件衣服来搭配")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByRole("button", { name: "更换 斜挎包" })).toBeVisible();
  await page.getByRole("button", { name: "取景：全身" }).click();
  await expect(stage).toHaveAttribute("data-framing", "mid");
  await page.getByRole("button", { name: "取景：半身" }).click();
  await expect(stage).toHaveAttribute("data-framing", "portrait");
  const grades = page.getByRole("radiogroup", { name: "场景光色" });
  await expect(grades.getByRole("radio")).toHaveCount(6);
  const golden = grades.getByRole("radio", { name: "金色时刻" });
  await golden.check();
  await expect(stage).toHaveAttribute("data-grade", "golden");
  await golden.press("ArrowLeft");
  await expect(grades.getByRole("radio", { name: "黑白" })).toBeChecked();
  await expect(stage).toHaveAttribute("data-grade", "mono");
  await page.getByRole("button", { name: "重置视图" }).click();
  await expect(stage).toHaveAttribute("data-grade", "daylight");
  await expect(stage).toHaveAttribute("data-framing", "full");
  await expect(page.getByRole("button", { name: "更换 斜挎包" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(stage).toHaveAttribute("data-grade", "mono");
  await page.reload();
  await expect(stage).toHaveAttribute("data-grade", "mono");
  await expect(stage).toHaveAttribute("data-framing", "portrait");
  expect(
    state.mutations.filter((m) => /fitting-room\/(?:front|orbits)$/.test(m)),
  ).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("选图器的空状态可读，上传可重试且须在确认后才加入衣橱", async ({ page }) => {
  const { room } = await enter(page, []);
  let signed = 0, imported = 0, added = 0;
  const reference = { kind: "file", id: "file-new-coat", name: "工作室外套", url: "/ui-reference.webp", thumbnailUrl: "/ui-reference.webp" };
  const sample = process.env.FITTING_ROOM_VISUAL_SAMPLE;
  const preview = sample && existsSync(join(sample, "garment-outerwear.webp")) ? join(sample, "garment-outerwear.webp") : "apps/api/assets/fitting-room/default-model.webp";
  await page.route("**/ui-reference.webp", route => route.fulfill({ path: preview, contentType: "image/webp" }));
  await page.route(base + "/images?**", route => route.fulfill({ json: {
    items: new URL(route.request().url()).searchParams.get("kind") === "file" && imported ? [reference] : [], nextCursor: null,
  } }));
  await page.route("**/api/files/sign-upload", route => { signed++; return route.fulfill({ json: { file: { id: reference.id, status: "READY" } } }); });
  await page.route("**/api/design-assets/import", route => {
    expect(route.request().postDataJSON()).toEqual({ projectId: PROJECT, fileId: reference.id });
    imported++; return route.fulfill({ json: { id: "imported-coat" } });
  });
  await page.route(base + "/images/file/" + reference.id, route => imported ? route.fulfill({ json: reference }) : route.fulfill({ status: 404 }));
  await page.route(base + "/items", route => {
    const body = route.request().postDataJSON();
    expect(body.source).toEqual({ kind: "file", id: reference.id });
    expect(body.region.x).toBeCloseTo(.2, 1);
    expect(body.region.y).toBeCloseTo(.25, 1);
    expect(body.region.width).toBeCloseTo(.5, 1);
    expect(body.region.height).toBeCloseTo(.45, 1);
    expect(body.category).toBe("outerwear"); added++;
    wardrobe(room, body.name, body.category, reference.url);
    return route.fulfill({ json: room.items.at(-1) });
  });
  await page.getByRole("tab", { name: "项目衣橱" }).click();
  const add = page.getByRole("button", { name: "添加单品", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "加入试衣间" });
  const files = dialog.getByRole("button", { name: "已上传图片" });
  await files.click();
  const heading = dialog.getByRole("heading", { name: "项目里还没有上传图片" });
  await expect(heading).toBeVisible();
  const contrast = await heading.evaluate(el => {
    const canvas = document.createElement("canvas").getContext("2d");
    function luminance(color: string) {
      if (!canvas) throw new Error("无法读取浏览器计算后的颜色");
      canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = Array.from(canvas.getImageData(0, 0, 1, 1).data, value => { const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
      return .2126 * r + .7152 * g + .0722 * b;
    }
    const panel = el.parentElement;
    const note = panel?.querySelector("p");
    if (!note || !panel) throw new Error("选图空态缺少操作说明");
    const foreground = luminance(getComputedStyle(note).color), background = luminance(getComputedStyle(panel).backgroundColor);
    return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  expect(await dialog.locator("header").evaluate(el => parseFloat(getComputedStyle(el).paddingInlineStart))).toBeGreaterThanOrEqual(20);
  await mkdir("output/ui-polish", { recursive: true });
  await page.screenshot({ path: "output/ui-polish/fitting-source-empty.png" });
  const file = dialog.getByLabel("上传项目参考图文件");
  await file.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
  await expect(dialog.getByRole("alert")).toContainText("10 MB"); expect(signed).toBe(0);
  await file.setInputFiles({ name: "coat.webp", mimeType: "image/webp", buffer: await readFile(preview) });
  await expect(dialog.getByRole("textbox", { name: "单品名称" })).toBeFocused();
  await dialog.getByRole("button", { name: "重新选图" }).click();
  await expect(files).toBeFocused();
  await dialog.getByRole("button", { name: reference.name, exact: true }).click();
  await page.setViewportSize({ width: 960, height: 640 });
  const category = dialog.getByRole("button", { name: "品类" });
  await category.click();
  await page.getByRole("option", { name: "外套", exact: true }).click();
  await expect(category).toContainText("外套");
  await page.screenshot({ path: "output/ui-polish/fitting-confirm-960.png" });
  await dialog.getByRole("button", { name: "框选图中单品" }).click();
  const crop = dialog.getByAltText("框选单品来源图片");
  await crop.scrollIntoViewIfNeeded();
  const rect = await crop.boundingBox();
  if (!rect) throw new Error("缺少框选图像");
  const width = dialog.getByRole("spinbutton", { name: "宽度 %" });
  await width.fill("60");
  await crop.click();
  await expect(width).toHaveValue("60");
  const start = () => page.mouse.move(rect.x + .2 * rect.width, rect.y + .25 * rect.height);
  const end = () => page.mouse.move(rect.x + .7 * rect.width, rect.y + .7 * rect.height, { steps: 3 });
  await start();
  await page.mouse.down();
  await end();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(width).toHaveValue("60");
  await start();
  await page.mouse.down();
  await end();
  await page.mouse.up();
  expect(signed).toBe(1); expect(imported).toBe(1); expect(added).toBe(0);
  await dialog.getByRole("button", { name: "加入试衣间", exact: true }).click();
  await expect(dialog).toBeHidden(); expect(added).toBe(1);
  await expect(page.getByRole("button", { name: reference.name, exact: true })).toBeVisible();
  await add.click(); await page.keyboard.press("Escape"); await expect(add).toBeFocused();
});

// An optional directory of the real worker's private atlas export exercises the same browser assertions.
async function playerFixtures(
  page: Page,
  directory: string | undefined,
): Promise<FittingOrbitPlayerData> {
  const grid: FittingOrbitManifest = directory
    ? JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"))
    : {
        frameWidth: 32,
        frameHeight: 48,
        columns: 4,
        rows: 3,
        frameCount: 72,
        sheetCount: 6,
      };
  function sheet(index: number) {
    const tiles = Array.from({ length: 12 }, (_, cell) => {
      const frame = index * 12 + cell;
      const green = 36 + Math.round(80 * (1 - Math.cos(2 * Math.PI * frame / 72)));
      return `<rect x="${cell % 4 * 32 + 7}" y="${Math.floor(cell / 4) * 48 + 5}" width="16" height="39" fill="rgb(${frame % 2 ? 200 : 50},${green},100)"/>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="144">${tiles.join("")}</svg>`;
  }
  const names = [
    "front",
    "back",
    ...Array.from({ length: grid.sheetCount }, (_, i) => String(i)),
  ];
  for (const name of names) {
    const poster = name === "front" || name === "back";
    await page.route("**/loft-fixture/" + name, (route) =>
      directory
        ? route.fulfill({
            path: join(directory, name + ".webp"),
            contentType: "image/webp",
          })
        : poster
          ? route.fulfill({
              path: "apps/api/assets/fitting-room/default-figure.webp",
              contentType: "image/webp",
            })
          : route.fulfill({ body: sheet(Number(name)), contentType: "image/svg+xml" }),
    );
  }
  return {
    ...grid,
    poster: "/loft-fixture/front",
    back: "/loft-fixture/back",
    sheets: names.slice(2).map((name) => "/loft-fixture/" + name),
  };
}

test("背面与正面使用同一扇窗，转台只绘制当前透明帧", async ({ page }) => {
  const directory = process.env.FITTING_ROOM_VISUAL_SAMPLE;
  const media = await playerFixtures(page, directory);
  const clothes: { name: string; category: "top" | "bottom" | "outerwear" }[] =
    directory && existsSync(join(directory, "garments.json"))
      ? JSON.parse(await readFile(join(directory, "garments.json"), "utf8"))
      : [
          { name: "针织开衫", category: "top" },
          { name: "阔腿长裤", category: "bottom" },
        ];
  const upper = clothes.find((item) => item.category !== "bottom");
  const lower = clothes.find((item) => item.category === "bottom");
  if (!upper || !lower) throw new Error("转台比对需要上装与下装两件参考");
  const pieces = [upper, lower].map((item) => ({
    ...item,
    url:
      directory &&
      existsSync(join(directory, "garment-" + item.category + ".webp"))
        ? "/loft-fixture/garment-" + item.category
        : "/visual-garment.svg",
  }));
  for (const item of pieces)
    if (directory && item.url.startsWith("/loft-fixture/")) {
      await page.route("**" + item.url, (route) =>
        route.fulfill({
          contentType: "image/webp",
          path: join(directory, "garment-" + item.category + ".webp"),
        }),
      );
    }
  let stagePhoto = media.poster;
  if (directory && existsSync(join(directory, "stage.webp"))) {
    stagePhoto = "/loft-fixture/stage";
    await page.route("**" + stagePhoto, (route) =>
      route.fulfill({
        contentType: "image/webp",
        path: join(directory, "stage.webp"),
      }),
    );
  }
  const { room, state } = await enter(page, pieces);
  await page.route(base + "/front?**", (route) =>
    route.fulfill({
      json: {
        id: "front",
        taskId: "done",
        modelAssetId: room.defaultModel.id,
        selectionHash: new URL(route.request().url()).searchParams.get(
          "selectionHash",
        ),
        snapshotId: "set",
        status: "ready",
        error: null,
        results: [{ assetId: "result", url: stagePhoto }],
        createdAt: NOW,
        hotspots: [
          { revisionId: "rev-" + upper.category, x: 0.5, y: 0.34 },
          { revisionId: "rev-bottom", x: 0.51, y: 0.68 },
        ],
        orbit: {
          id: "orbit",
          frontAssetId: "result",
          status: "ready",
          error: null,
        },
      },
    }),
  );
  await page.route(base + "/orbits/orbit/manifest", (route) =>
    route.fulfill({ json: media }),
  );
  for (const { category, name } of pieces) {
    await page.getByRole("tab", { name: "项目衣橱" }).click();
    const group = { top: "上装", outerwear: "外套", bottom: "下装" }[category];
    await page
      .getByRole("group", { name: "按品类浏览项目衣橱" })
      .getByRole("button", { name: group, exact: true })
      .click();
    await page.getByRole("button", { name, exact: true }).click();
  }
  await page.getByRole("tab", { name: "当前搭配" }).click();
  await expect(
    page.getByRole("button", { name: "更换" + upper.name }),
  ).toBeVisible();
  await mkdir(captures, { recursive: true });
  await page.screenshot({ path: join(captures, "studio-front.png") });
  await expect(page.getByRole("radio", { name: "自然光" })).toBeChecked();
  await page.getByRole("button", { name: "查看 360° 展示" }).click();
  const canvas = page.locator('canvas[aria-label="转台当前画面"]');
  await expect(canvas).toBeVisible();
  await expect(page.getByAltText("360° 展示封面")).toBeHidden();
  const clip = { x: 180, y: 320, width: 230, height: 230 };
  const frontWindow = await page.screenshot({ clip });
  const frontPixels = await canvas.evaluate((el: HTMLCanvasElement) =>
    el.toDataURL(),
  );
  await page.getByRole("button", { name: "背面", exact: true }).click();
  await expect(page.getByRole("slider", { name: "旋转角度" })).toHaveValue(
    "180",
  );
  await expect
    .poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL()))
    .not.toBe(frontPixels);
  expect((await page.screenshot({ clip })).equals(frontWindow)).toBe(true);
  const matchesBackFrame = await canvas.evaluate(
    async (el: HTMLCanvasElement, m) => {
      const frame = m.frameCount / 2;
      const cap = m.columns * m.rows;
      const source = m.sheets[Math.floor(frame / cap)];
      if (!source) return false;
      const img = new Image();
      img.src = source;
      await img.decode();
      const ref = document.createElement("canvas");
      ref.width = m.frameWidth;
      ref.height = m.frameHeight;
      const ctx = ref.getContext("2d");
      if (!ctx) return false;
      ctx.drawImage(
        img,
        ((frame % cap) % m.columns) * ref.width,
        Math.floor((frame % cap) / m.columns) * ref.height,
        ref.width,
        ref.height,
        0,
        0,
        ref.width,
        ref.height,
      );
      return (
        el.toDataURL() === ref.toDataURL() &&
        ctx.getImageData(0, 0, 1, 1).data[3] === 0
      );
    },
    media,
  );
  expect(matchesBackFrame).toBe(true);
  await expect(
    page.getByRole("button", { name: "更换" + upper.name }),
  ).toBeHidden();
  await page.screenshot({ path: join(captures, "studio-back.png") });
  await page.getByRole("button", { name: "正面", exact: true }).click();
  await expect
    .poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL()))
    .toBe(frontPixels);
  if (!directory) {
    // At 1° the canvas is 20% of the way between two 5° samples. Solid clothing must stay opaque.
    await page.getByRole("slider", { name: "旋转角度" }).press("ArrowRight");
    await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
      const pixel = el.getContext("2d")?.getImageData(12, 16, 1, 1).data;
      return Math.abs((pixel?.[0] ?? 0) - 80) <= 2 && (pixel?.[3] ?? 0) >= 254;
    })).toBe(true);
  }
  await page.getByRole("button", { name: "返回搭配" }).click();
  await expect(
    page.getByRole("button", { name: "更换" + upper.name }),
  ).toBeVisible();
  await page.setViewportSize({ width: 960, height: 760 });
  await page.getByRole("tab", { name: "模特", exact: true }).click();
  await page.screenshot({ path: join(captures, "studio-models-960.png") });
  expect(state.mutations.filter((m) => m.includes("fitting-room/"))).toEqual(
    [],
  );
  expect(state.errors).toEqual([]);
});
