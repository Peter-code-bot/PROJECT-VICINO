import { defineConfig } from "@playwright/test";

// La app compilada, sin cuentas ni base: la direccion de Supabase no existe a proposito.
// Antes hay que compilar con NEXT_DEPLOYMENT_ID=dpl_uno, que pone el ?dpl= que pone Vercel.
export default defineConfig({
  testDir: "./tests",
  testMatch: ["primera-visita.spec.ts", "direcciones.spec.ts"],
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "../../../../reports/primera-visita-playwright",
  use: { channel: "chrome", headless: true, screenshot: "only-on-failure", viewport: { width: 390, height: 844 } },
  webServer: { command: "pnpm exec next start -p 4555", url: "http://localhost:4555/offline.html", timeout: 60_000 },
});
