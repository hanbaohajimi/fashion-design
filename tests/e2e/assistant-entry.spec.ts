import { expect, test } from "@playwright/test";
import { loadZhiya, openZhiya, prepareZhiya } from "./zhiya-fixture";

test("窄窗口珠光入口保留草稿且不请求角色和任务汇总", async ({ page }) => {
  await prepareZhiya(page, { realClock: true, viewport: { width: 620, height: 840 } });
  const retiredRequests: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/assistant/zhiya/") || pathname.endsWith("/tasks/activity")) {
      retiredRequests.push(pathname);
    }
  });

  await loadZhiya(page);
  await expect(page.locator("[data-zhiya]")).toHaveCount(0);
  const launcher = page.getByRole("button", { name: "展开设计助手", exact: true });
  await expect(launcher).toHaveText("设计助手");
  await expect(launcher.locator("[data-render-mode]")).toBeInViewport({ ratio: 1 });
  await openZhiya(page);
  const input = page.getByRole("textbox", { name: "描述设计需求", exact: true });
  await input.fill("帮我调整袖口");
  await page.getByRole("button", { name: "返回画布", exact: true }).click();
  await expect(launcher).toBeVisible();
  await openZhiya(page);
  await expect(input).toHaveValue("帮我调整袖口");
  expect(retiredRequests).toEqual([]);
});

for (const mode of ["减少动态", "禁用 WebGL"] as const) {
  test(`${mode}时使用珠光纹理并可用键盘打开助手`, async ({ page }) => {
    await prepareZhiya(page, { realClock: true });
    if (mode === "减少动态") {
      await page.emulateMedia({ reducedMotion: "reduce" });
    } else {
      await page.addInitScript(() => {
        HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
          apply(target, canvas, args) {
            return args[0] === "webgl" ? null : Reflect.apply(target, canvas, args);
          },
        });
      });
    }
    await loadZhiya(page);
    const launcher = page.getByRole("button", { name: "设计助手", exact: true });
    const orb = launcher.locator("[data-render-mode]");
    await expect(orb).toHaveAttribute("data-render-mode", "static");
    const texture = orb.locator("img");
    await expect(texture).toBeVisible();
    await expect(texture).toHaveJSProperty("naturalWidth", 128);
    await expect(orb.locator("canvas")).toHaveCount(0);
    await launcher.press("Space");
    await expect(page.getByRole("textbox", { name: "描述设计需求" })).toBeFocused();
  });
}

test("珠光动效在减少动态、离屏和图形上下文丢失后可恢复", async ({ page }) => {
  await prepareZhiya(page, { realClock: true });
  await loadZhiya(page);
  const orb = page.getByRole("button", { name: "设计助手", exact: true }).locator("[data-render-mode]");
  const supportsWebGL = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(gl);
  });
  test.skip(!supportsWebGL, "当前浏览器使用静态珠光纹理");

  await expect(orb).toHaveAttribute("data-render-mode", "webgl");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(orb.locator("img")).toBeVisible();
  await expect(orb.locator("canvas")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(orb.locator("canvas")).toBeVisible();

  await orb.evaluate(element => { element.style.translate = "-200vw 0"; });
  await expect(orb).toHaveAttribute("data-render-mode", "static");
  await orb.evaluate(element => { element.style.removeProperty("translate"); });
  await expect(orb).toHaveAttribute("data-render-mode", "webgl");

  const context = await orb.locator("canvas").evaluateHandle((canvas: HTMLCanvasElement) => canvas.getContext("webgl")?.getExtension("WEBGL_lose_context"));
  await context.evaluate(extension => extension?.loseContext());
  await expect(orb.locator("img")).toBeVisible();
  await context.evaluate(extension => extension?.restoreContext());
  await expect(orb.locator("canvas")).toBeVisible();
  await context.dispose();
});
