import { expect, test } from "@playwright/test";
import { NOW, PROJECT, seedVisualApp } from "../visual/fixtures";

const project = { id: PROJECT, name: "秋冬通勤服装设计", archived: false, assetCount: 0,
  coverAssetId: null, coverUrl: null, createdAt: NOW, updatedAt: NOW };

test("创建项目后保留被阻断的第一条消息，清空可进入同一画布", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  const keys: string[] = [];
  await page.route("**/api/projects", route => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    return route.fulfill({ json: project });
  });
  await page.goto("/projects?new=1");
  const dialog = page.getByRole("dialog", { name: "给新系列一个名字" });
  await dialog.getByRole("textbox", { name: "项目名称" }).fill(project.name);
  const prompt = dialog.getByRole("textbox", { name: /第一条消息/ });
  const submit = dialog.getByRole("button", { name: "创建项目", exact: true });
  await prompt.fill("保留领口和滚边细节");
  await page.evaluate(() => {
    type Registry = { saveBeforeLeave: (() => Promise<void>) | null };
    const registry = (window as unknown as Record<symbol, Registry>)[Symbol.for("fashion.workspace.navigation")];
    if (!registry) throw new Error("工作区导航尚未就绪");
    const previous = registry.saveBeforeLeave;
    registry.saveBeforeLeave = async () => {
      registry.saveBeforeLeave = previous;
      throw new Error("待保存的工作区");
    };
  });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("处理尚未保存的修改");
  const intakeKey = `fashion:project-intake:${PROJECT}`;
  expect(await page.evaluate(key => sessionStorage.getItem(key), intakeKey)).toBeNull();
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (this === sessionStorage && name === key) throw new DOMException("存储空间不足", "QuotaExceededError");
      write.call(this, name, value);
    };
  }, intakeKey);
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("第一条消息暂存失败");
  await expect(prompt).toHaveValue("保留领口和滚边细节");
  await prompt.fill("");
  await submit.click();
  await expect(page).toHaveURL(`/${PROJECT}`);
  expect(await page.evaluate(key => sessionStorage.getItem(key), intakeKey)).toBeNull();
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(new Set(keys).size).toBe(1);
});

test("复制回执中断可重试，成功后再次复制使用新的请求编号", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  const keys: string[] = [];
  await page.route(`**/api/projects/${PROJECT}/duplicate`, route => {
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    return keys.length === 1
      ? route.fulfill({ status: 503, json: { message: "复制回执暂不可用" } })
      : route.fulfill({ json: { ...project, id: "copy-" + keys.length } });
  });
  await page.goto("/projects");
  const copy = async () => {
    await page.getByLabel(`${project.name} 项目操作`, { exact: true }).click();
    await page.getByRole("button", { name: "创建副本", exact: true }).click();
  };
  await copy();
  await expect(page.getByRole("alert").filter({ hasText: "复制回执暂不可用" })).toBeVisible();
  await page.reload();
  await copy();
  await expect(page.getByText("已复制当前设计；历史对话和执行记录保留在原项目", { exact: true })).toBeVisible();
  await copy();
  await expect.poll(() => keys.length).toBe(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});
