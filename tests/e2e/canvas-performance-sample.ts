import { expect, type Locator, type Page } from "@playwright/test";
import { panCanvasUntil, withCanvasPan } from "./canvas-performance-pan";

/** Measure each gesture for the same 30 seconds using the browser's native clock. */
export async function sampleFrames(
  page: Page,
  operation: (until: number) => Promise<void>,
  event: "pointermove" | "input" | "wheel",
) {
  const duration = 30_000;
  const frames = page.evaluate(({ event, duration }) =>
    new Promise<{ intervals: number[]; responses: number[] }>(resolve => {
      const intervals: number[] = [], responses: number[] = [];
      let start = 0, previous = 0, done = false;
      const respond = () => {
        const at = performance.now();
        requestAnimationFrame(() => { if (!done) responses.push(performance.now() - at); });
      };
      window.addEventListener(event, respond, true);
      const step = (now: number) => {
        if (!start) start = now;
        if (previous) intervals.push(now - previous);
        previous = now;
        if (now - start < duration) requestAnimationFrame(step);
        else {
          done = true;
          window.removeEventListener(event, respond, true);
          resolve({ intervals, responses });
        }
      };
      requestAnimationFrame(step);
    }), { event, duration });
  const [values] = await Promise.all([frames, operation(Date.now() + duration)]);
  expect(values.responses.length, `采样期间必须包含 ${event} 事件`).toBeGreaterThan(0);
  const sorted = [...values.responses].sort((a, b) => a - b);
  return {
    fps: 1000 * values.intervals.length / values.intervals.reduce((sum, n) => sum + n, 0),
    over33_3Percent: values.intervals.filter(n => n > 33.3).length / values.intervals.length * 100,
    eventToFrameP95Ms: sorted[Math.floor(sorted.length * .95)] ?? null,
    ...values,
  };
}

export function sampleCanvasPan(page: Page) {
  return withCanvasPan(page, start =>
    sampleFrames(page, until => panCanvasUntil(page, until, start), "pointermove"));
}

// Preserve the field names used by the existing JSON reports.
export async function samplePointerPan(page: Page) {
  const { eventToFrameP95Ms, ...sample } = await sampleCanvasPan(page);
  return { ...sample, pointerToFrameP95Ms: eventToFrameP95Ms };
}

export async function sampleCanvasOrList(page: Page, list?: Locator) {
  const scroll = async (element: Locator) => {
    const box = await element.boundingBox();
    if (!box) throw new Error("测量区域尚未显示");
    await page.mouse.move(box.x + box.width * .6, box.y + box.height * .5);
    let direction = 1;
    let moved = false;
    return sampleFrames(page, async until => {
      while (Date.now() < until) {
        const edge = await element.evaluate(node => ({ top: node.scrollTop, end: node.scrollHeight - node.clientHeight }));
        if (edge.top > 0) moved = true;
        if (edge.top >= edge.end - 2) direction = -1;
        else if (edge.top <= 0) direction = 1;
        await page.mouse.wheel(0, 110 * direction);
        await page.waitForTimeout(60);
      }
      expect(moved, "列表须从起点实际滚动").toBe(true);
    }, "wheel");
  };
  const { eventToFrameP95Ms, ...sample } = list ? await scroll(list) : await sampleCanvasPan(page);
  return { ...sample, inputToFrameP95Ms: eventToFrameP95Ms };
}
