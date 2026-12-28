import { defineConfig } from "@playwright/test";

// Publicar con fotos y las citas, en computadora y en telefono. Sin servidor ni sesion. Desde apps/web:
//   pnpm exec playwright test -c tests/publicar-y-citas.playwright.config.ts
export default defineConfig({
  testDir: ".",
  testMatch: ["publicar-con-fotos-isolated.spec.ts", "citas-isolated.spec.ts"],
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "../test-results/publicar-y-citas",
  use: { channel: "chrome", headless: true, screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
