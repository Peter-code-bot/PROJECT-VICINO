import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "profile-edit-isolated.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: "list",
  outputDir: "test-results/profile-edit",
  use: { screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { channel: "chrome", viewport: { width: 1280, height: 800 } } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"], channel: "chrome", viewport: { width: 375, height: 812 } } },
    { name: "mobile-webkit", use: { ...devices["iPhone SE"] } },
  ],
});
