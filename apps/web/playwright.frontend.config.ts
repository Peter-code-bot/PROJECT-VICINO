import { defineConfig } from "@playwright/test";

// Aislado: sin .env, setup de cuentas, storageState ni servidor de produccion.
export default defineConfig({
  testDir: "./tests", workers: 1,
  testMatch: ["frontend-isolated.spec.ts", "feed-recovery.spec.ts", "mapkit-recovery.spec.ts", "comunidades-admin-isolated.spec.ts", "avisar-error-isolated.spec.ts", "graficas-vendedor-isolated.spec.ts", "recortador-isolated.spec.ts"],
  retries: 0, reporter: "list", outputDir: "../../../../reports/frontend-playwright",
  use: { channel: "chrome", headless: true, screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { viewport: { width: 375, height: 812 } } },
  ],
});
