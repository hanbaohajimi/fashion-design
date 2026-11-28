import type { Page } from "@playwright/test";
import { openCanvasFunction } from "./canvas-function-navigation";

const canvasEditor = (page: Page) => page.getByLabel("无限白板", { exact: true })
  .getByRole("application", { name: "tldraw", exact: true });

const shortcuts = {
  "查看全图": "Shift+Digit1",
  "缩小画布": "-",
  "放大画布": "=",
  "撤销白板操作": "ControlOrMeta+z",
  "重做白板操作": "ControlOrMeta+Shift+z",
  "分组": "ControlOrMeta+g",
  "解除分组": "ControlOrMeta+Shift+g",
  "复制所选对象": "ControlOrMeta+d",
  "移除所选摆放": "Delete",
  "左对齐": "Alt+a",
} as const;

export async function canvasAction(page: Page, name: keyof typeof shortcuts | "自由手绘") {
  if (name === "自由手绘") {
    await openCanvasFunction(page, name);
    return;
  }
  await canvasEditor(page).focus();
  await page.keyboard.press(shortcuts[name]);
}

export function canvasZoom(page: Page) {
  return canvasEditor(page).locator(".tl-shapes").evaluate(element => {
    const transform = getComputedStyle(element).transform;
    return transform === "none" ? 1 : new DOMMatrixReadOnly(transform).a;
  });
}
