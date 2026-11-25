import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { NOW, PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { prepareZhiya } from "./zhiya-fixture";
import type { CollectionDetail } from "../../apps/web/src/modules/board/generation/collection-types";

test("系列标题改名保留冲突草稿，明确覆盖后目录名称一致，只读成员可查看", async ({ page, context }) => {
  const data = workspaceFixture();
  const item = data.collections[0];
  if (!item) throw new Error("缺少测试系列");
  const initialName = item.name;
  const details = (): CollectionDetail => ({ id: item.id, name: item.name, projectId: PROJECT, updatedAt: NOW, createdAt: NOW,
    hero: { assetId: "asset-front", url: "/prototype-assets/impeccable/coat-original.png", thumbnailUrl: null },
    sourceGarmentType: { code: "jacket", label: "夹克" }, dna: { extractionStatus: "ready", updatedAt: NOW,
      palette: [{ hex: "#263950", name: "藏蓝" }], locks: { palette: false, fabrics: false, silhouettes: false, moodWords: false },
      referenceFileIds: [], fabrics: ["亚麻"], moodWords: [], silhouettes: [], signatureDetails: [] } });
  const writes: { name: string; expectedName: string }[] = [];
  const open = async (tab: Page, editable = true) => {
    await prepareZhiya(tab, { realClock: true, viewport: { width: 1440, height: 900 } });
    await tab.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: { ...data,
      capabilities: { edit: editable }, role: editable ? "OWNER" : "VIEWER" } }));
    await seedCollectionWorkbench(tab, PROJECT, data);
    await tab.route(`**/api/collections/${item.id}`, route => {
      if (route.request().method() === "GET") return route.fulfill({ json: details() });
      const body = route.request().postDataJSON() as { name: string; expectedName: string };
      expect(Object.keys(body).sort()).toEqual(["expectedName", "name"]);
      writes.push(body);
      if (body.name !== item.name && body.expectedName !== item.name)
        return route.fulfill({ status: 409, json: { code: "COLLECTION_NAME_CONFLICT", currentName: item.name, message: "名称发生变化" } });
      Object.assign(item, { name: body.name });
      return route.fulfill({ json: details() });
    });
    await tab.goto(`/${PROJECT}/studio?tab=planning`);
    await expect(tab.getByRole("heading", { name: item.name, exact: true })).toBeVisible();
  };
  await open(page);
  const trigger = page.getByRole("button", { name: "重命名系列", exact: true });
  await trigger.focus();
  await trigger.press("Enter");
  const input = page.getByRole("textbox", { name: "系列名称", exact: true });
  await expect(input).toBeFocused();
  await input.fill("海岸晨光");
  const peer = await context.newPage();
  await open(peer);
  await peer.getByRole("button", { name: "重命名系列" }).click();
  await peer.getByRole("textbox", { name: "系列名称" }).fill("林间漫步");
  await peer.getByRole("textbox", { name: "系列名称" }).press("Enter");
  await expect(peer.getByRole("heading", { name: "林间漫步", exact: true })).toBeVisible();
  await page.bringToFront();
  await page.getByRole("button", { name: "保存名称" }).click();
  await expect(page.getByText("其他窗口已将系列名称改为「林间漫步」。本页输入已保留。")).toBeVisible();
  await expect(input).toHaveValue("海岸晨光");
  await input.press("Enter");
  expect(writes).toHaveLength(2);
  await mkdir("output/playwright/collection-rename", { recursive: true });
  await page.screenshot({ path: "output/playwright/collection-rename/conflict-1440.png", animations: "disabled" });
  await page.getByRole("button", { name: "用本页名称更新" }).click();
  await expect(page.getByRole("heading", { name: "海岸晨光", exact: true })).toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await input.fill("暂不使用的名称");
  await input.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("heading", { name: "海岸晨光", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  await expect(page.getByRole("button", { name: /海岸晨光/ })).toBeVisible();
  await open(peer, false);
  await expect(peer.getByRole("button", { name: "重命名系列", exact: true })).toHaveCount(0);
  expect(writes).toEqual([{ name: "林间漫步", expectedName: initialName }, { name: "海岸晨光", expectedName: initialName },
    { name: "海岸晨光", expectedName: "林间漫步" }]);
});

test("只读用户进入错属项目的历史系列后，可切回目录打开有效系列", async ({ page }) => {
  const state = await prepareZhiya(page, { realClock: true, viewport: { width: 1280, height: 800 } });
  const data = workspaceFixture();
  const stale = data.collections[0];
  if (!stale) throw new Error("缺少历史入口");
  data.collections.push({ id: "valid-series", name: "本项目的通勤系列" });
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: {
    ...data, capabilities: { edit: false }, role: "VIEWER",
  } }));
  await seedCollectionWorkbench(page, PROJECT, data);
  await page.route(`**/api/collections/${stale.id}`, route => route.fulfill({
    json: { id: stale.id, projectId: "another-project", name: "外部项目的私有系列" },
  }));
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  await expect(page.getByRole("alert").filter({ hasText: "此系列不属于当前项目" })).toBeVisible();
  await expect(page.getByText("外部项目的私有系列", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重命名系列" })).toHaveCount(0);
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  await page.getByRole("list", { name: "项目系列" }).getByRole("button", { name: "本项目的通勤系列", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本项目的通勤系列", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "重命名系列" })).toHaveCount(0);
  expect(state.mutations).toEqual([]);
});
