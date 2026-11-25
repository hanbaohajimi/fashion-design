import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { runwayMediaFixture, runwayRunFixture, runwayShowFixture } from "../../apps/web/src/modules/runway/runway-test-fixtures";
import { seedVisualApp, PROJECT } from "../visual/fixtures";
import { chooseValue } from "./choice-control";

test("服装秀制作记录按真实出场核对试衣与分镜，看原图后只重做所选分镜", async ({ page }) => {
  await seedVisualApp(page, { realClock: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  const base = `/api/projects/${PROJECT}/runway`;
  const media = (id: string, kind: "tryon" | "storyboard") => ({
    ...runwayMediaFixture(id, kind), contentUrl: `${base}/media/${id}/content`,
  });
  const run = runwayRunFixture({
    projectId: PROJECT, status: "SUCCEEDED", stage: "finished", pendingInput: null,
    media: [media("past", "storyboard"), media("shot3", "storyboard"), media("look2", "tryon"), media("look3", "tryon"), media("shot2", "storyboard")],
    state: { mediaByStage: { tryon: [null, "look2", "look3"], storyboard: [null, "shot2", "shot3"] } },
  });
  const show = runwayShowFixture({ projectId: PROJECT, runs: [run] });
  const forks: unknown[] = [];
  await page.route(`**${base}/shows?**`, route => route.fulfill({ json: { items: [show], nextCursor: null } }));
  await page.route(`**${base}/shows/show-1`, route => route.fulfill({ json: show }));
  await page.route(`**${base}/runs/run-1`, route => route.fulfill({ json: run }));
  await page.route(`**${base}/capabilities`, route => route.fulfill({ json: {
    enabled: true, mode: "live", workerOnline: true, canEdit: true, capabilities: { llm: true, image: true, video: true, music: true },
  } }));
  await page.route(`**${base}/media/*/content*`, route => route.fulfill({
    contentType: "image/png", path: "apps/web/public/prototype-assets/impeccable/" +
      (route.request().url().includes("/shot") ? "coat-cuff.png" : "coat-original.png"),
  }));
  await page.route(`**${base}/runs/run-1/forks`, route => {
    forks.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...run, id: "branch", status: "QUEUED", stage: "storyboard", parentRunId: run.id } });
  });
  await page.goto(`/${PROJECT}/studio?tab=runway&showId=show-1&runId=run-1`);
  await page.getByRole("button", { name: "制作记录" }).click();
  const history = page.getByRole("dialog", { name: "制作记录", exact: true });
  await history.getByText("按出场对照试衣与分镜（2 组）").click();
  await chooseValue(history.getByLabel("对照的出场顺序"), "3");
  const pair = history.getByRole("group", { name: "第 3 场试衣与分镜" });
  await expect(pair.getByRole("link", { name: "下载第 3 场分镜原图" })).toHaveAttribute("href", `${base}/media/shot3/content?download=1`);
  await pair.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await mkdir("output/playwright/runway-history", { recursive: true });
  await history.screenshot({ path: "output/playwright/runway-history/shot-comparison.png", animations: "disabled" });
  const sample = pair.getByRole("button", { name: "放大第 3 场试衣" });
  await sample.press("Enter");
  const preview = page.getByRole("dialog", { name: "查看大图：第 3 场试衣" });
  await expect(preview).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "查看大图：第 3 场分镜" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sample).toBeFocused();
  await history.getByRole("button", { name: "选择第 3 场分镜作为重做范围" }).click();
  expect(forks).toEqual([]);
  await history.getByRole("button", { name: "重新制作", exact: true }).click();
  await expect.poll(() => forks).toHaveLength(1);
  expect(forks[0]).toMatchObject({ expectedVersion: run.version, stage: "storyboard", mediaId: "shot3" });
});
