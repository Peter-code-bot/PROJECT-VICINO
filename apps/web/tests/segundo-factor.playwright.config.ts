import { defineConfig } from "@playwright/test";

// Pantalla del segundo factor aislada (tests/segundo-factor-isolated.spec.ts):
// sin servidor ni Supabase. No corre en CI; se lanza a mano:
//   cd apps/web && npx playwright test -c tests/segundo-factor.playwright.config.ts
export default defineConfig({
  testDir: ".",
  testMatch: "segundo-factor-isolated.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: "list",
  outputDir: "../test-results/segundo-factor",
  use: { channel: "chrome", headless: true, screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
