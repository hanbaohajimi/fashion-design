import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { runwayActionSchema, type RunwayAction, type RunwayMediaView, type RunwayRunView } from "../../packages/shared/src/runway";
import { runwayMediaFixture, runwayRunFixture, runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";
import { PROJECT, seedVisualApp } from "../visual/fixtures";

async function seedReview(page: Page, stage: "tryon" | "storyboard", conflict = false) {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  const actionLog: RunwayAction[] = [];
  const image = (id: string, kind: RunwayMediaView["kind"], contentUrl: string) => ({ ...runwayMediaFixture(id, kind), contentUrl });
  const media = [
    image("model-a", "model", "/lookbook/look-03.webp"), image("model-b", "model", "/lookbook/look-05.webp"),
    image("cloth-a", "cloth", "/lookbook/pieces-1.webp"), image("cloth-b", "cloth", "/lookbook/pieces-2.webp"),
    image("bg", "background", "/fitting-room/vell-loft.webp"),
    image("try-a", "tryon", "/lookbook/look-01.webp"), image("try-b", "tryon", "/lookbook/look-02.webp"),
    image("shot-a", "storyboard", "/lookbook/look-04.webp"), image("shot-b", "storyboard", "/lookbook/look-06.webp"),
  ];
  let run: RunwayRunView = runwayRunFixture({ stage, version: 8, projectId: PROJECT, media,
    state: { mediaByStage: { model: ["model-a", "model-b"], cloth: ["cloth-a", "cloth-b"], background: ["bg"],
      tryon: ["try-a", "try-b"], storyboard: ["shot-a", "shot-b"] },
      pairings: [{ modelMediaId: "model-b", clothMediaId: "cloth-a" }, { modelMediaId: "model-a", clothMediaId: "cloth-b" }] },
    pendingInput: { kind: "confirm", stage, interruptId: "review-8", message: "", mediaIds: stage === "tryon" ? ["try-a", "try-b"] : ["shot-a", "shot-b"] },
  });
  const base = `**/api/projects/${PROJECT}/runway`;
  const show = () => runwayShowFixture({ projectId: PROJECT, runs: [run] });
  await page.route(base + "/shows?**", route => {
    const { id, title, archived, updatedAt } = show();
    return route.fulfill({ json: { items: [{ id, title, archived, updatedAt }], nextCursor: null } });
  });
  await page.route(base + "/shows", route => route.fulfill({ json: [show()] }));
  await page.route(base + "/shows/show-1", route => route.fulfill({ json: show() }));
  await page.route(base + "/runs/run-1", route => route.fulfill({ json: run }));
  await page.route(base + "/runs/run-1/events", route => route.fulfill({ contentType: "text/event-stream", body: ": waiting\n\n" }));
  await page.route(base + "/capabilities", route => route.fulfill({ json: { enabled: true, mode: "live", workerOnline: true, canEdit: true,
    capabilities: { image: true, video: true, music: true, llm: true } } }));
  await page.route(base + "/runs/run-1/actions", route => {
    actionLog.push(runwayActionSchema.parse(route.request().postDataJSON()));
    if (conflict && actionLog.length === 1 && run.pendingInput) {
      run = { ...run, version: 9, pendingInput: { ...run.pendingInput, interruptId: "review-9" } };
      return route.fulfill({ status: 409, json: { message: "当前版本已变化" } });
    }
    run = { ...run, status: "QUEUED", version: run.version + 1, pendingInput: null };
    return route.fulfill({ json: run });
  });
  await page.goto(`/${PROJECT}/studio?tab=runway&showId=show-1&runId=run-1`);
  return actionLog;
}

test("试衣审片按真实模特服装配对看原图，退出对照后才确认本轮", async ({ page }) => {
  const actions = await seedReview(page, "tryon");
  const inspect = page.getByRole("button", { name: "对照查看试衣 1" });
  await inspect.focus();
  await inspect.press("Enter");
  const review = page.getByRole("dialog", { name: "核对试衣 1" });
  const model = review.getByRole("button", { name: "放大：配对模特" });
  await expect(model.locator("img")).toHaveAttribute("src", "/lookbook/look-05.webp");
  await expect(review.getByRole("img", { name: "配对服装" })).toHaveAttribute("src", "/lookbook/pieces-1.webp");
  await review.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await mkdir("output/playwright/runway-shot-review", { recursive: true });
  await page.screenshot({ path: "output/playwright/runway-shot-review/tryon-pair-1440.png", animations: "disabled" });
  await model.click();
  const large = page.getByRole("dialog", { name: /^查看大图/ });
  await expect(large).toHaveAccessibleName("查看大图：配对模特");
  await page.keyboard.press("ArrowRight");
  await expect(large).toHaveAccessibleName("查看大图：配对服装");
  await page.keyboard.press("Escape");
  await expect(model).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  expect(actions).toHaveLength(0);
  await page.getByRole("button", { name: "确认试衣，生成分镜" }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0]).toMatchObject({ kind: "confirm", expectedVersion: 8, interruptId: "review-8" });
});

test("分镜版本变化保留逐图修改文字，明确核对并重选才能提交新审核轮次", async ({ page }) => {
  const actions = await seedReview(page, "storyboard", true);
  const edit = page.getByRole("button", { name: "修改这张图", exact: true }).first();
  const draft = page.getByRole("textbox", { name: "图片修改要求" });
  const submit = page.getByRole("button", { name: "生成修改版本" });
  await edit.click();
  await expect(draft).toBeFocused();
  await page.getByRole("button", { name: "取消修改" }).click();
  await expect(edit).toBeFocused();
  await edit.press("Enter");
  await draft.fill("保留袖口滚边，缩小人物在镜头中的占比");
  await submit.click();
  await expect(page.getByText("图片审核版本已变化", { exact: false })).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(draft).toHaveValue("保留袖口滚边，缩小人物在镜头中的占比");
  const second = page.getByRole("button", { name: "对照查看分镜 2" });
  await second.click();
  const review = page.getByRole("dialog", { name: "核对分镜 2" });
  await expect(review.getByRole("img", { name: "对应试衣" })).toHaveAttribute("src", "/lookbook/look-02.webp");
  await expect(review.getByRole("img", { name: "秀场背景" })).toHaveAttribute("src", "/fitting-room/vell-loft.webp");
  await page.keyboard.press("Escape");
  expect(actions).toHaveLength(1);
  await page.locator("figure").filter({ has: second }).getByRole("button", { name: "将要求用于这张图" }).click();
  await submit.click();
  await expect.poll(() => actions.length).toBe(2);
  expect(actions[1]).toMatchObject({ kind: "edit", mediaId: "shot-b", expectedVersion: 9, interruptId: "review-9",
    instruction: "保留袖口滚边，缩小人物在镜头中的占比" });
});
