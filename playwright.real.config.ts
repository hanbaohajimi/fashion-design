import { defineConfig, devices } from "@playwright/test";

const runId = process.env.TRIAL_RUN_ID;
if (runId && !/^[a-z0-9][a-z0-9-]{0,30}$/u.test(runId)) throw new Error("隔离验收编号格式无效");
const suffix = runId ? `-${runId}` : "";

export default defineConfig({
  testDir: "./tests/real-e2e", timeout: 180_000, expect: { timeout: 30_000 }, workers: 1, retries: 0,
  outputDir: `output/playwright/real-results${suffix}`,
  reporter: [["list"], ["html", { outputFolder: `output/playwright/real-report${suffix}`, open: "never" }]],
  use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:4300", actionTimeout: 30_000, navigationTimeout: 45_000, screenshot: "only-on-failure", trace: "retain-on-failure" },
});
