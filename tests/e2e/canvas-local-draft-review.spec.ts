import { expect, test, type Page } from "@playwright/test";
import { PROJECT } from "../visual/fixtures";
import { openCanvasFunction } from "./canvas-function-navigation";
import { canvasAction, canvasZoom } from "./canvas-workspace-controls";
import { loadZhiya, prepareZhiya } from "./zhiya-fixture";

type Snapshot = {
  document: { store: Record<string, {
    id: string; typeName: string; type?: string; parentId?: string;
    props?: Record<string, unknown>; meta?: Record<string, unknown>; isLocked?: boolean;
  }> };
  session: { pageStates: { camera?: { x: number; y: number; z: number } }[] };
};
const accountId = "visual-designer";
const draftKey = JSON.stringify([accountId, PROJECT, "workspace", "infinite-canvas"]);
const cameraKey = `fashion:canvas-view:${accountId}:${PROJECT}`;
const personalZoom = 1.5;

async function baseline(page: Page) {
  const state = await prepareZhiya(page, { realClock: true, count: 2 });
  await loadZhiya(page);
  await page.getByRole("button", { name: "选择工具", exact: true }).click();
  await page.keyboard.press("Control+a");
  await canvasAction(page, "分组");
  const captured = () => state.getCanvasDocument().snapshot as unknown as Snapshot;
  const group = () => Object.values(captured().document?.store ?? {}).find(row => row.type === "group");
  await expect.poll(() => group()?.id).toBeTruthy();
  const id = group()?.id;
  if (!id) throw new Error("没有实际保存的分组");
  // Seed only while the originating editor is unmounted, after its save/cleanup has finished.
  await page.goto("/projects");
  const snapshot = structuredClone(captured());
  if (!snapshot.session?.pageStates.length) throw new Error("缺少实际保存的会话视野");
  const container = snapshot.document.store[id];
  if (!container) throw new Error("缺少已保存的容器");
  snapshot.document.store[id] = { ...container, type: "frame", props: { name: "原系列", w: 960, h: 620 } };
  state.setCanvasSnapshot(snapshot);
  return { state, snapshot, id };
}

function withFrameName(snapshot: Snapshot, id: string, name: string) {
  const copy = structuredClone(snapshot);
  const frame = copy.document.store[id];
  if (!frame?.props) throw new Error("画框记录不完整");
  frame.props[frame.type === "frame" ? "name" : "title"] = name;
  return copy;
}

async function seedDraft(page: Page, snapshot: Snapshot, local: Snapshot) {
  // This is a real tldraw session and schema. Only the known historical camera is different.
  for (const state of local.session.pageStates) state.camera = { x: -500, y: 200, z: .25 };
  await page.evaluate(async ({ key, account, camera, zoom, baselineValue, value }) => {
    localStorage.setItem(camera, JSON.stringify({ x: 0, y: 0, z: zoom }));
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("fashion-workspace-drafts", 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put({ key, accountId: account, baseline: JSON.stringify(baselineValue), value,
          revision: 1, updatedAt: Date.now(), writer: "older-editor-instance" });
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, { key: draftKey, account: accountId, camera: cameraKey, zoom: personalZoom, baselineValue: snapshot, value: local });
}

async function storedDraftExists(page: Page) {
  return page.evaluate(async key => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("fashion-workspace-drafts", 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const read = db.transaction("drafts").objectStore("drafts").getKey(key);
        read.onsuccess = () => resolve(read.result !== undefined); read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }, draftKey);
}

test("旧画框以分组载入，所选范围可以导出框内素材", async ({ page }) => {
  const { state, snapshot, id } = await baseline(page);
  const initialSaves = state.saves.length;
  await loadZhiya(page);
  await expect(page.getByText("原系列", { exact: true })).toHaveCount(0);
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  const group = objects.locator(`[data-canvas-object-id="${id}"]`).getByRole("button", { name: "选择 原系列", exact: true });
  await group.hover();
  await expect(group).toHaveAccessibleDescription("分组");
  await expect(group).not.toHaveAttribute("data-warm-tooltip-trigger");
  await group.click();
  const closeObjects = objects.getByRole("button", { name: "关闭画布对象", exact: true });
  await closeObjects.hover();
  await expect(page.getByRole("tooltip")).toHaveText("关闭画布对象");
  await closeObjects.click();
  await openCanvasFunction(page, "导出画布 PNG", "选择范围");
  const exportDialog = page.getByRole("dialog", { name: "导出画布 PNG", exact: true });
  await exportDialog.getByRole("radio", { name: "所选对象", exact: true }).click();
  await expect(exportDialog.getByRole("status")).toContainText("2 个可见对象");
  await exportDialog.getByRole("button", { name: "取消", exact: true }).click();
  expect(state.saves).toHaveLength(initialSaves);

  await canvasAction(page, "复制所选对象");
  await expect.poll(() => state.saves.length).toBeGreaterThan(initialSaves);
  const saved = state.getCanvasDocument().snapshot as unknown as Snapshot;
  expect(saved.document.store[id]?.type).toBe("group");
  const originalChildren = Object.values(snapshot.document.store).filter(row => row.parentId === id);
  expect(originalChildren).toHaveLength(2);
  for (const child of originalChildren) expect(saved.document.store[child.id]).toMatchObject(child);
});

test("只有一个素材的旧画框退役后仍保护素材的锁定和隐藏状态", async ({ page }) => {
  const { state, snapshot, id } = await baseline(page);
  const frame = snapshot.document.store[id];
  const [child, sibling] = Object.values(snapshot.document.store).filter(row => row.parentId === id);
  if (!frame?.parentId || !child?.props || !sibling) throw new Error("缺少旧画框和素材");
  frame.meta = { ...frame.meta, canvasHidden: true };
  frame.isLocked = true;
  sibling.parentId = frame.parentId;
  child.props.title = "旧素材名称";
  state.setCanvasSnapshot(snapshot);

  await loadZhiya(page);
  await openCanvasFunction(page, "画布对象");
  const row = page.locator(`[data-canvas-object-id="${child.id}"]`);
  await expect(row).toHaveAttribute("data-locked", "true");
  await expect(row).toHaveAttribute("data-hidden", "true");
  await expect(row).toContainText("通勤外套");
});

test("画布本机草稿与服务器修改同一画框时，可从工作区草稿入口核对并采用所选版本", async ({ page }) => {
  const { state, snapshot, id } = await baseline(page);
  const remote = withFrameName(snapshot, id, "服务端袖型");
  const local = withFrameName(snapshot, id, "本机袖型");
  state.setCanvasDocument({ ...state.getCanvasDocument(), revision: state.getCanvasDocument().revision + 1, snapshot: remote });
  await seedDraft(page, snapshot, local);
  const count = state.saves.length;
  await loadZhiya(page);
  await openCanvasFunction(page, "画布对象");
  const row = page.locator(`[data-canvas-object-id="${id}"]`);
  await expect(row).toContainText("服务端袖型");
  const recovery = page.getByRole("complementary", { name: "本机草稿恢复" });
  await recovery.getByRole("button", { name: "核对本机草稿" }).click();
  const notice = recovery.locator("[data-draft-recovery]").filter({ hasText: "本机草稿与当前资料存在差异" });
  await notice.getByRole("button", { name: "查看差异" }).click();
  await expect(notice.locator("pre").first()).toContainText("服务端袖型");
  await expect(notice.locator("pre").last()).toContainText("本机袖型");
  expect(state.saves).toHaveLength(count);
  await notice.getByRole("button", { name: "恢复另一份草稿" }).click();
  await expect(row).toContainText("本机袖型");
});

test("画布本机草稿如果仅有旧视野，重开时仍使用更新的个人视野并清理旧记录", async ({ page }) => {
  const { state, snapshot } = await baseline(page);
  await seedDraft(page, snapshot, structuredClone(snapshot));
  const count = state.saves.length;
  await loadZhiya(page);
  await expect.poll(() => storedDraftExists(page)).toBe(false);
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(personalZoom);
  expect(state.saves).toHaveLength(count);
});

test("画布恢复有效的本机作品编辑时，重开后不能用旧草稿视野覆盖个人视野", async ({ page }) => {
  const { snapshot, id } = await baseline(page);
  await seedDraft(page, snapshot, withFrameName(snapshot, id, "待恢复的廓形"));
  await loadZhiya(page);
  await openCanvasFunction(page, "画布对象");
  const objects = page.getByRole("region", { name: "画布对象", exact: true });
  await expect(objects.locator(`[data-canvas-object-id="${id}"]`)).toContainText("待恢复的廓形");
  await expect(page.getByRole("complementary", { name: "本机草稿恢复" })).toHaveCount(0);
  await objects.getByRole("button", { name: "关闭画布对象" }).click();
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(personalZoom);
});

test("没有个人视野偏好时，有效旧草稿仍能恢复保存时的缩放", async ({ page }) => {
  const { snapshot, id } = await baseline(page);
  await seedDraft(page, snapshot, withFrameName(snapshot, id, "手工收省"));
  await page.evaluate(key => localStorage.removeItem(key), cameraKey);
  await loadZhiya(page);
  await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.25);
});
