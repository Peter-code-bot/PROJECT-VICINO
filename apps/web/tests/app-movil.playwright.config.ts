import { defineConfig } from "@playwright/test";

// Sin servidor ni sesion, como reviews-ui.playwright.config.ts. Desde apps/web:
//   pnpm exec playwright test -c tests/app-movil.playwright.config.ts
export default defineConfig({
  testDir: ".",
  testMatch: ["app-movil-isolated.spec.ts", "tabletas-isolated.spec.ts", "filas-de-inicio-isolated.spec.ts", "aviso-y-barra-isolated.spec.ts", "ventana-de-reporte-isolated.spec.ts"],
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "../test-results/app-movil",
  use: {
    channel: "chrome",
    headless: true,
    screenshot: "only-on-failure",
  },
});
