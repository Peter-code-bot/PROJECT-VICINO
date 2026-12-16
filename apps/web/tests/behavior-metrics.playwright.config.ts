import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".", testMatch: ["behavior-metrics-isolated.spec.ts", "admin-overview-isolated.spec.ts", "sesiones-admin-isolated.spec.ts"], workers: 1, retries: 0,
  reporter: "list", outputDir: "../test-results/behavior-metrics",
  use: { channel: "chrome", headless: true, screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
