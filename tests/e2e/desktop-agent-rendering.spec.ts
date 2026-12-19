import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { settleImages } from "../visual/fixtures";
import { prepareZhiya, loadZhiya, openZhiya } from "./zhiya-fixture";
import { openCanvasFunction } from "./canvas-function-navigation";

const audit = readFileSync("scripts/manual/clip-audit.js", "utf8");

for (const dpr of [1, 1.25, 2]) {
  test.describe(() => {
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
    test(`多状态阴影与焦点 DPR ${dpr}`, async ({ page }) => {
      await prepareZhiya(page, { count: 1, realClock: true });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await loadZhiya(page);
      await openZhiya(page);
      await expect(page.getByRole("group", { name: "通勤外套 1", exact: true })).toBeInViewport();
      await settleImages(page);
      const directory = `output/desktop-agent-ui/states/${dpr}`;
      await mkdir(directory, { recursive: true });
      const capture = async (state: string) => {
        const result = await page.evaluate(
          (source) => (0, eval)(source)({ root: "body" }) as { cut: number; hidden: number; issues: unknown[] },
          audit,
        );
        await writeFile(`${directory}/${state}.json`, JSON.stringify(result, null, 2));
        await page.screenshot({ path: `${directory}/${state}.png` });
        expect.soft(result.cut, `${state} shadow clipping`).toBe(0);
      };
      await capture("default");
      const task = page.getByRole("button", { name: "全部功能模块", exact: true });
      await task.hover();
      await capture("hover");
      await openCanvasFunction(page, "画布操作说明");
      const dialog = page.getByRole("dialog", { name: "工作室使用帮助", exact: true });
      await expect(dialog).toBeVisible();
      await capture("expanded");
      await expect(dialog).toHaveAttribute("data-phase", "open");
      await capture("motion-end");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(task).toBeFocused();
      await task.press("Tab");
      await page.screenshot({ path: `${directory}/keyboard-focus.png` });
    });
  });
}
