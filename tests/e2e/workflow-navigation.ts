import type { Page } from "@playwright/test";

/** Hide only Next's development chrome; runtime errors remain observable by tests. */
export async function hideDevelopmentChrome(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal { display: none !important; }";
      document.head.append(style);
    });
  });
}
