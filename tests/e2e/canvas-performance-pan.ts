import { expect, type Page } from "@playwright/test";

/** Exercise the desktop transient hand gesture without stealing a panel control or selecting a shape. */
export async function withCanvasPan<T>(page: Page, measure: (start: { x: number; y: number }) => Promise<T>): Promise<T> {
  const board = page.getByLabel("无限白板", { exact: true });
  const background = await board.evaluate(element => {
    const box = element.getBoundingClientRect();
    // tldraw hit-tests the shape geometry even when the DOM element itself
    // ignores pointer events. Leave room for its selection handles at low zoom.
    const shapes = Array.from(element.querySelectorAll(".tl-shape"), shape => shape.getBoundingClientRect());
    for (const y of [120, 80, box.height * .7]) {
      for (const fraction of [.5, .35, .65, .15, .85]) {
        const x = box.width * fraction;
        const start = { x: box.x + x, y: box.y + y };
        if (shapes.some(rect => rect.width && rect.height &&
          start.x >= rect.left - 12 && start.x <= rect.right + 12 &&
          start.y >= rect.top - 12 && start.y <= rect.bottom + 12)) continue;
        const hit = document.elementFromPoint(start.x, start.y);
        if (element.contains(hit) && hit?.closest(".tl-canvas") && !hit.closest(".tl-shape, button, input, textarea, [contenteditable=true]")) {
          return { position: { x, y }, start };
        }
      }
    }
    return null;
  });
  if (!background) throw new Error("白板上没有可聚焦的空白位置");
  await board.click({ position: background.position });
  const shapes = board.locator(".tl-shapes");
  const before = await shapes.evaluate(element => getComputedStyle(element).transform);
  await page.keyboard.down("Space");
  try {
    const result = await measure(background.start);
    await expect.poll(() => shapes.evaluate(element => getComputedStyle(element).transform),
      { message: "平移采样期间画布视野必须发生变化" }).not.toBe(before);
    return result;
  } finally {
    await page.keyboard.up("Space");
  }
}

/** Shared pointer trajectory for desk-sized canvas performance samples. */
export async function panCanvasUntil(page: Page, until: number, start: { x: number; y: number }): Promise<void> {
  const { x, y } = start;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    let step = 0;
    while (Date.now() < until) {
      await page.mouse.move(x + Math.sin(step / 12) * 130, y + Math.cos(step / 12) * 70, { steps: 3 });
      await page.waitForTimeout(60);
      step++;
    }
  } finally {
    await page.mouse.up();
  }
}
