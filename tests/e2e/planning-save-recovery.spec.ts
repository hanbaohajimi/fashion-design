import { expect, test, type Page } from "@playwright/test";
import { studioSlotSchema, type StudioDocumentInput, type StudioDocumentView } from "../../packages/shared/src/studio";
import { PROJECT } from "../visual/fixtures";
import { workspaceFixture } from "../visual/workspace-fixture";
import { seedCollectionWorkbench } from "./collection-workbench-fixture";
import { prepareZhiya } from "./zhiya-fixture";

async function planning(page: Page) {
  await prepareZhiya(page, { realClock: true, viewport: { width: 1440, height: 900 } });
  const data = workspaceFixture();
  data.collections.push({ id: "collection-second", name: "春夏度假" });
  await page.route(`**/api/projects/${PROJECT}/studio`, route => route.fulfill({ json: data }));
  await seedCollectionWorkbench(page, PROJECT, data);
  return data;
}

test("新增款式回执丢失后刷新，切换系列不会提交，手动确认只保留一个位置", async ({ page }) => {
  const data = await planning(page);
  const writes: StudioDocumentInput[] = [];
  let saved: StudioDocumentView | undefined;
  await page.route(`**/api/projects/${PROJECT}/studio/documents`, route => {
    const input = route.request().postDataJSON() as StudioDocumentInput;
    writes.push(input);
    if (!saved) {
      const revision = { id: "saved-r1", revision: 1, createdAt: new Date().toISOString(), payload: input.payload };
      saved = { id: "saved-new-slot", version: 1, type: "COLLECTION_SLOT", currentRevision: revision, revisions: [revision] };
      data.slots.push(saved);
      return route.fulfill({ status: 503, json: { message: "模拟已写入但回执中断" } });
    }
    if (input.requestKey !== writes[0]?.requestKey) throw new Error("新建位置的续办更换了请求编号");
    return route.fulfill({ json: saved });
  });
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  await page.getByRole("button", { name: "新增计划位置" }).click();
  await page.getByRole("textbox", { name: "位置名称" }).fill("明线袖口样衣");
  await page.getByRole("textbox", { name: "品类", exact: true }).fill("夹克");
  await page.getByRole("button", { name: "保存修订", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "模拟已写入但回执中断" })).toBeVisible();
  const receipt = page.getByRole("region", { name: "款式规划保存回执" });
  await expect(receipt.getByRole("button", { name: "继续确认保存" })).toBeVisible();
  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(receipt).toContainText("明线袖口样衣");
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  await page.getByRole("button", { name: "春夏度假", exact: true }).click();
  await expect(page.getByRole("heading", { name: "春夏度假", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "继续确认保存" })).toHaveCount(0);
  await page.getByRole("button", { name: "切换系列", exact: true }).click();
  await page.getByRole("button", { name: "城市漫步 · 秋冬", exact: true }).click();
  const confirm = receipt.getByRole("button", { name: "继续确认保存" });
  await expect(confirm).toBeVisible();
  expect(writes).toHaveLength(1);
  await confirm.click();
  await expect(receipt).toContainText("已确认保存「明线袖口样衣」");
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("button", { name: /明线袖口样衣/ })).toHaveCount(1);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  await page.reload();
  await expect(page.getByRole("button", { name: /明线袖口样衣/ })).toHaveCount(1);
  await expect(confirm).toHaveCount(0);
  expect(writes).toHaveLength(2);
});

test("款式版本冲突保留本机说明，刷新后可核对原草稿并明确保存新修订", async ({ page }) => {
  const data = await planning(page);
  const slot = data.slots[0];
  if (!slot) throw new Error("缺少测试位置");
  const writes: StudioDocumentInput[] = [];
  await page.route(`**/api/projects/${PROJECT}/studio/documents`, route => {
    const input = route.request().postDataJSON() as StudioDocumentInput;
    writes.push(input);
    slot.version++;
    slot.currentRevision = { ...slot.currentRevision, revision: slot.version, id: `r-${slot.version}`,
      payload: writes.length === 1 ? studioSlotSchema.parse({ ...slot.currentRevision.payload, notes: "其他设计师已核对门襟" }) : input.payload };
    slot.revisions.push(slot.currentRevision);
    return writes.length === 1 ? route.fulfill({ status: 409, json: { message: "已有新版本" } }) : route.fulfill({ json: slot });
  });
  await page.goto(`/${PROJECT}/studio?tab=planning`);
  const card = page.getByRole("button", { name: /轻薄外套主推款/ });
  await card.click();
  const notes = page.getByRole("textbox", { name: "设计要求和缺口说明" });
  const save = page.getByRole("button", { name: "保存修订" });
  await notes.fill("我核对了袖口滚边");
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: "已有新修订" })).toBeVisible();
  await expect(notes).toHaveValue("我核对了袖口滚边");
  await expect(save).toBeDisabled();
  await expect(page.getByRole("button", { name: "继续确认保存" })).toHaveCount(0);
  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await card.click();
  await expect(notes).toHaveValue("其他设计师已核对门襟");
  const local = page.getByRole("complementary", { name: "本机草稿恢复" });
  await local.getByRole("button", { name: "本机草稿状态" }).click();
  await local.getByRole("button", { name: "查看差异" }).click();
  await expect(local).toContainText("我核对了袖口滚边");
  expect(writes).toHaveLength(1);
  await local.getByRole("button", { name: "恢复另一份草稿" }).click();
  await expect(notes).toHaveValue("我核对了袖口滚边");
  await notes.fill("门襟和袖口滚边均已核对");
  await save.click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ documentId: slot.id, expectedVersion: 2, payload: { notes: "门襟和袖口滚边均已核对" } });
});
