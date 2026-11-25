import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fabricPresets } from "../../apps/api/src/modules/fabrics/fabric-presets";
import type { Fabric } from "../../apps/web/src/modules/fabrics/fabric-types";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

test("面料对比跨检索保留选择，可核对规格来源和完整纹理后回到选料", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  const slugs = ["charcoal-herringbone-wool", "oat-linen", "dusty-rose-silk-satin", "indigo-denim"];
  const materials: Fabric[] = slugs.map((slug, index) => {
    const preset = fabricPresets.find(item => item.slug === slug);
    if (!preset) throw new Error("面料预设缺失");
    return {
      id: slug, mainFileId: slug, mainImageUrl: `/comparison-fabrics/${slug}.webp`,
      createdAt: NOW, updatedAt: NOW, canManage: false, scope: "preset", tags: [...preset.tags],
      details: { name: index === 0 ? preset.name + "（秋冬系列长款大衣与双排扣夹克备选）" : preset.name,
        category: preset.category, code: `SW-${index + 1}`, appearanceNotes: preset.appearanceNotes,
        ...(index === 0 ? { weightGsm: 365 } : {}), ...(index === 1 ? { widthCm: 148 } : {}),
        provenance: { appearanceNotes: { source: "manual" },
          ...(index === 0 ? { weightGsm: { source: "measured", note: "测试样布卡" } } : {}),
          ...(index === 1 ? { widthCm: { source: "supplier" } } : {}) },
      },
    };
  });
  for (const material of materials) await page.route("**" + material.mainImageUrl, route =>
    route.fulfill({ path: join("apps/api/assets/fabrics", `${material.id}.webp`), contentType: "image/webp" }));
  for (const material of materials) await page.route(`**/api/fabrics/${material.id}`, route => route.fulfill({ json: material }));
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && /\/api\/(?:fabrics|projects\/[^/]+\/canvas\/commands)/u.test(request.url())) writes.push(request.url());
  });
  await page.route("**/api/fabrics?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const n = Number(params.get("page") ?? "1");
    const result = materials.filter(fabric => fabric.details?.name?.includes(params.get("search") ?? ""));
    return route.fulfill({ json: { items: result.slice((n - 1) * 2, n * 2), page: n, totalPages: Math.ceil(result.length / 2), limit: 2, total: result.length } });
  });
  await page.goto(`/fabrics?from=board&boardId=${PROJECT}`);
  await expect(page.getByRole("button", { name: /^对比选项/ })).toHaveCount(0);
  await page.getByRole("button", { name: "对比面料", exact: true }).click();
  const open = page.getByRole("button", { name: "查看对比", exact: true });
  const wool = page.getByRole("button", { name: /^对比选项：炭灰/ });
  await wool.focus();
  await wool.press("Space");
  await expect(wool).toHaveAttribute("aria-pressed", "true");
  await expect(open).toBeDisabled();
  await page.getByRole("button", { name: "对比选项：燕麦色亚麻" }).click();
  await open.click();
  const dialog = page.getByRole("dialog", { name: "面料对比", exact: true });
  const table = dialog.getByRole("table", { name: "面料规格对比" });
  const weight = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "克重（g/m²）" }) });
  await expect(weight).toContainText("365");
  await expect(weight).toContainText("实测 测试样布卡");
  await expect(weight).toContainText("未填写");
  await expect(table.getByRole("rowheader", { name: "报价", exact: true })).toHaveCount(0);
  const images = table.locator("img");
  await images.evaluateAll(elements => Promise.all(elements.map(element => element.decode())));
  expect(await images.evaluateAll(elements => elements.every(element => getComputedStyle(element).objectFit === "contain"))).toBe(true);
  const output = "output/playwright/fabric-comparison";
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: `${output}/two-fabrics-1440.png`, animations: "disabled" });
  const inspectWool = table.getByRole("button", { name: /^放大查看：炭灰/ });
  const scroll = dialog.getByRole("region", { name: "并排查看面料图片和规格" });
  await inspectWool.focus();
  const before = await scroll.evaluate(element => element.scrollTop);
  await inspectWool.press("Enter");
  const large = page.getByRole("dialog", { name: /^查看大图：/ });
  await large.getByRole("button", { name: "放大图片" }).click();
  await expect(large.getByRole("button", { name: "150% 还原" })).toBeVisible();
  await page.screenshot({ path: `${output}/wool-detail-1440.png`, animations: "disabled" });
  await large.getByRole("button", { name: "150% 还原" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(large).toHaveAccessibleName("查看大图：燕麦色亚麻");
  await page.keyboard.press("Escape");
  await expect(inspectWool).toBeFocused();
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(before);
  await expect(table.getByRole("columnheader")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  const search = page.getByRole("searchbox", { name: "搜索面料" });
  await search.fill("丝缎");
  await expect(wool).toHaveCount(0);
  await page.getByRole("button", { name: "对比选项：烟粉色丝缎" }).click();
  await search.fill("");
  await expect(wool).toHaveAttribute("aria-pressed", "true");
  const denim = page.getByRole("button", { name: "对比选项：靛蓝牛仔布" });
  await expect(denim).toBeDisabled();
  await page.setViewportSize({ width: 960, height: 680 });
  await open.click();
  await expect(table.getByRole("columnheader")).toHaveCount(4);
  await expect(images).toHaveCount(3);
  await images.evaluateAll(elements => Promise.all(elements.map(element => element.decode())));
  await page.screenshot({ path: `${output}/three-fabrics-960.png`, animations: "disabled" });
  const inspectSilk = table.getByRole("button", { name: "放大查看：烟粉色丝缎" });
  await inspectSilk.click();
  await expect(large).toHaveAccessibleName("查看大图：烟粉色丝缎");
  await large.getByRole("button", { name: "上一张" }).click();
  await expect(large).toHaveAccessibleName("查看大图：燕麦色亚麻");
  await large.getByRole("button", { name: "关闭大图" }).click();
  await expect(inspectSilk).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page.getByRole("button", { name: "移出对比：燕麦色亚麻" }).click();
  await expect(denim).toBeEnabled();
  await page.getByRole("button", { name: "退出对比" }).click();
  await expect(page.getByRole("button", { name: /^对比选项/ })).toHaveCount(0);
  await page.getByRole("button", { name: "查看面料规格：燕麦色亚麻" }).click();
  await expect(page.getByRole("button", { name: "加入当前项目" })).toBeVisible();
  await expect(page.getByRole("link", { name: "返回设计画布" })).toHaveAttribute("href", `/${PROJECT}`);
  expect(writes).toEqual([]);
});

test("对比重开可核实其他窗口的改价和删除，失败列单独重读，已核实面料可加入来源画布", async ({ page, context }) => {
  const materials = new Map<string, Fabric>();
  for (const [id, name] of [["oat", "燕麦色亚麻"], ["wool", "炭灰毛呢"]] as const) {
    materials.set(id, { id, mainFileId: id, mainImageUrl: "/visual-garment.svg", canManage: true,
      scope: "user", tags: [name], createdAt: NOW, updatedAt: NOW,
      details: { name, price: 0, currency: "CNY", unit: "米", provenance: {
        price: { source: "supplier", note: "样布单" }, currency: { source: "supplier" }, unit: { source: "supplier" },
      } },
    });
  }
  let failWool = false;
  const reads: string[] = [];
  const commands: Array<{ materials: { clientMaterialId: string; payload: { fabricId: string } }[] }> = [];
  const seed = async (tab: Page) => {
    await seedVisualApp(tab, { realClock: true });
    await tab.route("**/api/fabrics?*", route => route.fulfill({ json: {
      items: [...materials.values()], page: 1, limit: 48, total: materials.size, totalPages: 1,
    } }));
    await tab.route(/\/api\/fabrics\/(?:oat|wool)$/u, route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
      const record = materials.get(id);
      if (route.request().method() === "GET" && tab === page) reads.push(id);
      if (!record) return route.fulfill({ status: 404, json: { message: "不存在" } });
      if (route.request().method() === "DELETE") {
        materials.delete(id);
        return route.fulfill({ status: 204 });
      }
      if (route.request().method() === "PATCH") {
        const change = route.request().postDataJSON() as Pick<Fabric, "tags" | "details">;
        const next = { ...record, ...change, updatedAt: new Date().toISOString() };
        materials.set(id, next);
        return route.fulfill({ json: next });
      }
      if (id === "wool" && failWool) {
        failWool = false;
        return route.fulfill({ status: 503, json: { message: "档案读取暂不可用" } });
      }
      return route.fulfill({ json: record });
    });
  };
  await seed(page);
  await page.route(`**/api/projects/${PROJECT}/canvas/commands`, route => {
    commands.push(route.request().postDataJSON() as typeof commands[number]);
    return commands.length === 1
      ? route.fulfill({ status: 503, json: { message: "面料暂未加入，请重试" } })
      : route.fulfill({ json: { nodeId: "confirmed" } });
  });
  await page.goto(`/fabrics?from=board&boardId=${PROJECT}`);
  await page.getByRole("button", { name: "对比面料" }).click();
  await page.getByRole("button", { name: "对比选项：燕麦色亚麻" }).click();
  await page.getByRole("button", { name: "对比选项：炭灰毛呢" }).click();
  const open = page.getByRole("button", { name: "查看对比" });
  const dialog = page.getByRole("dialog", { name: "面料对比", exact: true });
  const prices = dialog.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "报价", exact: true }) });
  await open.click();
  await expect(prices.getByRole("cell").first()).toContainText("0 CNY / 米");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  const other = await context.newPage();
  await seed(other);
  await other.goto("/fabrics");
  const otherDetails = other.getByRole("dialog", { name: "管理或删除面料" });
  const edit = async (name: string) => {
    await other.getByRole("button", { name: `查看面料规格：${name}` }).click();
    await other.getByRole("button", { name: `完整档案：${name}` }).click();
  };
  await edit("燕麦色亚麻");
  await otherDetails.getByRole("button", { name: "编辑档案" }).click();
  await otherDetails.getByRole("spinbutton", { name: "报价", exact: true }).fill("73.5");
  await otherDetails.getByRole("button", { name: "保存档案" }).click();
  await expect(otherDetails.getByRole("button", { name: "编辑档案" })).toBeVisible();
  await other.keyboard.press("Escape");
  await page.bringToFront();

  failWool = true;
  await open.click();
  await expect(prices.getByRole("cell").first()).toContainText("73.5 CNY / 米");
  await expect(prices.getByRole("cell").last()).toContainText("尚未核实");
  await expect(dialog.getByRole("alert")).toContainText("档案读取暂不可用");
  await expect(dialog.getByRole("button", { name: "将炭灰毛呢加入当前项目" })).toHaveCount(0);
  const beforeRetry = reads.length;
  await dialog.getByRole("button", { name: "重新读取：炭灰毛呢" }).click();
  await expect(prices.getByRole("cell").last()).toContainText("0 CNY / 米");
  expect(reads.slice(beforeRetry)).toEqual(["wool"]);
  expect(commands).toHaveLength(0);
  const add = dialog.getByRole("button", { name: "将燕麦色亚麻加入当前项目" });
  await add.click();
  await expect(dialog.getByRole("alert")).toContainText("面料暂未加入");
  await add.click();
  await expect(dialog.getByRole("status").filter({ hasText: "已加入当前项目" })).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[0]?.materials[0]?.clientMaterialId).toBeTruthy();
  expect(commands[0]?.materials[0]?.clientMaterialId).toBe(commands[1]?.materials[0]?.clientMaterialId);
  expect(commands[1]?.materials[0]?.payload.fabricId).toBe("oat");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  await other.bringToFront();
  await edit("炭灰毛呢");
  await otherDetails.getByRole("button", { name: "删除", exact: true }).click();
  await otherDetails.getByRole("button", { name: "确认删除" }).click();
  await expect(otherDetails).toBeHidden();
  await page.bringToFront();
  await open.click();
  await expect(dialog.getByRole("alert")).toContainText("档案已移除或当前没有查看权限");
  await expect(prices.getByRole("cell").first()).toContainText("73.5 CNY / 米");
  await expect(prices.getByRole("cell").last()).toContainText("尚未核实");
  await expect(dialog.getByRole("button", { name: "放大查看：炭灰毛呢" })).toHaveCount(0);
  expect(commands).toHaveLength(2);
  await other.close();
});
