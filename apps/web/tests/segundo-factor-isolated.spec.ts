/**
 * Pantalla del segundo factor, aislada: el componente real empaquetado con
 * esbuild, con `supabase.auth.mfa` simulado en el navegador y Sentry espiado.
 * Sin servidor, sin Supabase y sin red. Corre en escritorio (1280x800) y a
 * 375x812.
 *
 *   cd apps/web && npx playwright test -c tests/segundo-factor.playwright.config.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RUTA_METRICAS_PRODUCTO } from "../lib/admin/segundo-factor";

const requireLocal = createRequire(path.resolve(__dirname, "../package.json"));
const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as {
  build: (options: object) => Promise<{ outputFiles: Array<{ text: string }> }>;
};

const CLAVE = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const ORIGEN = "https://admin.test";
let script: string;
let css: string;

test.beforeAll(async () => {
  // Compilar Tailwind y empaquetar el componente tarda más que el plazo por
  // defecto de un hook cuando la máquina está ocupada.
  test.setTimeout(180_000);
  const web = path.resolve(__dirname, "..");
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (source: string, options: object) => Promise<{ css: string }> };
  const hoja = path.join(web, "app/globals.css");
  const fuente = readFileSync(hoja, "utf8").replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "../components/admin/segundo-factor";\n@source "../components/ui/button.tsx";',
  );
  css = (await postcss([tailwind()]).process(fuente, { from: hoja })).css;

  const resultado = await esbuild.build({
    stdin: {
      contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
        import {SegundoFactor} from './components/admin/segundo-factor/segundo-factor';
        window.montar = () => createRoot(document.getElementById('root')).render(<main className="mx-auto w-full max-w-md p-6"><SegundoFactor/></main>);`,
      resolveDir: web,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "segundo-factor-aislado",
        setup(build: {
          onResolve: (options: object, callback: (args: { path: string }) => object) => void;
          onLoad: (options: object, callback: () => object) => void;
        }) {
          build.onResolve({ filter: /^@\/lib\/supabase\/client$|^@sentry\/nextjs$/ }, ({ path: archivo }) => ({
            path: archivo,
            namespace: archivo.includes("sentry") ? "sentry-espia" : "supabase-falso",
          }));
          build.onLoad({ filter: /.*/, namespace: "sentry-espia" }, () => ({
            contents: "export function getClient(){ return {}; } export function captureMessage(...args){ window.sentry.push(args); } export function captureException(...args){ window.sentry.push(args); }",
            loader: "js",
          }));
          // supabase.auth.mfa con el comportamiento de supabase-js: { data, error }.
          // El escenario se configura desde la prueba en window.escenario.
          build.onLoad({ filter: /.*/, namespace: "supabase-falso" }, () => ({
            contents: `
              const SVG = '<svg width="58" height="58" xmlns="http://www.w3.org/2000/svg"><rect x="12" y="12" width="9" height="9" style="fill:black;stroke:none"/><rect x="37" y="12" width="9" height="9" style="fill:black;stroke:none"/><rect x="12" y="37" width="9" height="9" style="fill:black;stroke:none"/></svg>';
              const CLAVE = ${JSON.stringify(CLAVE)};
              const error = e => Object.assign(new Error(e.mensaje ?? 'mensaje interno de GoTrue'), e);
              const e = () => window.escenario;
              const anotar = (metodo, factorId) => window.llamadas.push(factorId ? metodo + ':' + factorId : metodo);
              let inscritos = 0;
              const mfa = {
                getAuthenticatorAssuranceLevel: async () => { anotar('aal'); return { data: { currentLevel: e().nivel }, error: null }; },
                listFactors: async () => {
                  anotar('listFactors');
                  if (e().errorFactores) return { data: null, error: error(e().errorFactores) };
                  return { data: { all: e().factores }, error: null };
                },
                unenroll: async ({ factorId }) => {
                  anotar('unenroll', factorId);
                  e().factores = e().factores.filter(f => f.id !== factorId);
                  return { data: { id: factorId }, error: null };
                },
                enroll: async ({ friendlyName }) => {
                  anotar('enroll');
                  if (e().errorInscribir) return { data: null, error: error(e().errorInscribir) };
                  const id = 'nuevo-' + (++inscritos);
                  e().factores = [...e().factores, { id, factor_type: 'totp', status: 'unverified', friendly_name: friendlyName, created_at: new Date().toISOString() }];
                  const uri = 'otpauth://totp/admin.test:admin%40vicino.mx?algorithm=SHA1&digits=6&issuer=admin.test&period=30&secret=' + CLAVE;
                  return { data: { id, type: 'totp', friendly_name: friendlyName, totp: { qr_code: 'data:image/svg+xml;utf-8,' + SVG, secret: CLAVE, uri } }, error: null };
                },
                challengeAndVerify: async ({ factorId, code }) => {
                  anotar('challengeAndVerify', factorId);
                  if (e().tardaVerificarMs) await new Promise(listo => setTimeout(listo, e().tardaVerificarMs));
                  if (code !== e().codigoBueno) return { data: null, error: error({ name: 'AuthApiError', code: 'mfa_verification_failed', status: 422, mensaje: 'Invalid TOTP code entered' }) };
                  e().nivel = 'aal2';
                  e().factores = e().factores.map(f => f.id === factorId ? { ...f, status: 'verified' } : f);
                  return { data: {}, error: null };
                },
              };
              export function createClient() { return { auth: { mfa } }; }`,
            loader: "js",
          }));
        },
      },
    ],
  });
  script = resultado.outputFiles[0]!.text;
});

interface Escenario {
  nivel: "aal1" | "aal2";
  factores: Array<{ id: string; factor_type: string; status: string; friendly_name?: string; created_at?: string }>;
  codigoBueno: string;
  tardaVerificarMs?: number;
  errorFactores?: { name: string; code?: string; status: number };
  errorInscribir?: { name: string; code?: string; status: number; mensaje?: string };
}

async function montar(page: Page, escenario: Escenario, tema: "claro" | "oscuro" = "claro") {
  await page.route("**/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({
          contentType: "text/html",
          body: `<html lang="es" class="${tema === "oscuro" ? "dark" : ""}"><body class="bg-background text-foreground"><div id="root"></div></body></html>`,
        })
      : route.abort(),
  );
  await page.goto(`${ORIGEN}/admin/segundo-factor`);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  await page.evaluate((datos) => {
    const w = window as unknown as { escenario: Escenario; llamadas: string[]; sentry: unknown[]; montar: () => void };
    w.escenario = datos;
    w.llamadas = [];
    w.sentry = [];
    w.montar();
  }, escenario);
}

const llamadas = (page: Page) => page.evaluate(() => (window as unknown as { llamadas: string[] }).llamadas);
const avisosASentry = (page: Page) => page.evaluate(() => JSON.stringify((window as unknown as { sentry: unknown[] }).sentry));
const sinScrollHorizontal = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const totp = (id: string, status: "verified" | "unverified", created_at = "2026-12-01T10:00:00Z") => ({
  id,
  factor_type: "totp",
  status,
  friendly_name: `Autenticador ${id}`,
  created_at,
});

test("inscripcion: quita el colgado, muestra QR y clave, rechaza un codigo malo y vuelve al panel con el bueno", async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGEN });
  await montar(page, { nivel: "aal1", factores: [totp("colgado", "unverified")], codigoBueno: "123456" });

  await expect(page.getByRole("heading", { name: "Configura tu app de autenticación" })).toBeVisible();
  // Nada se inscribe solo al abrir la pantalla.
  expect(await llamadas(page)).toEqual(["aal", "listFactors"]);
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();

  const titulo = page.getByRole("heading", { name: "Agrega tu cuenta a la app" });
  await expect(titulo).toBeFocused();
  // El colgado se quita ANTES de inscribir el nuevo.
  const escrituras = (await llamadas(page)).filter((l) => l.startsWith("unenroll") || l === "enroll");
  expect(escrituras).toEqual(["unenroll:colgado", "enroll"]);

  // QR, clave y enlace, todos dentro del bloque que Sentry Replay no graba.
  const bloque = page.locator("[data-sentry-block]");
  const qr = bloque.getByRole("img", { name: "Código QR para agregar tu cuenta a la app de autenticación" });
  await expect(qr).toBeVisible();
  expect(await qr.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  expect(await qr.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
  await expect(bloque.getByText("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP")).toBeVisible();
  await expect(bloque.getByRole("link", { name: "Abrir en la app de este teléfono" })).toHaveAttribute("href", /^otpauth:\/\/totp\//);
  expect(await page.evaluate((clave) => [...document.querySelectorAll("img, a, p")].filter((n) => (n.outerHTML.includes(clave) || n.textContent?.replace(/\s/g, "").includes(clave)) && !n.closest("[data-sentry-block]")).length, CLAVE)).toBe(0);

  await bloque.getByRole("button", { name: "Copiar clave" }).click();
  await expect(page.getByText("Clave copiada.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CLAVE);

  const campo = page.getByLabel("Código de 6 dígitos de la app");
  await expect(campo).toHaveAttribute("inputmode", "numeric");
  await expect(campo).toHaveAttribute("autocomplete", "one-time-code");

  // Incompleto: no se pregunta a Supabase.
  await campo.fill("12");
  await page.getByRole("button", { name: "Verificar y activar" }).click();
  await expect(page.getByRole("alert")).toContainText("Escribe los 6 dígitos");
  expect((await llamadas(page)).some((l) => l.startsWith("challengeAndVerify"))).toBe(false);

  // Equivocado: mensaje en español, sin el texto de GoTrue, campo vacío y con el foco.
  await campo.fill("654321");
  await page.getByRole("button", { name: "Verificar y activar" }).click();
  await expect(page.getByRole("alert")).toContainText("El código no es correcto");
  await expect(page.getByRole("alert")).not.toContainText("Invalid");
  await expect(campo).toHaveValue("");
  await expect(campo).toHaveAttribute("aria-invalid", "true");
  await expect(campo).toBeFocused();

  // Pegado con espacio: se queda con los dígitos.
  await campo.evaluate((input) => {
    const datos = new DataTransfer();
    datos.setData("text", "123 456\n");
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: datos, bubbles: true, cancelable: true }));
  });
  await expect(campo).toHaveValue("123456");

  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("escanear.png"), fullPage: true });

  await page.getByRole("button", { name: "Verificar y activar" }).click();
  await page.waitForURL(`${ORIGEN}${RUTA_METRICAS_PRODUCTO}`);
});

test("tras un codigo malo el aviso queda a la vista aunque el campo este al borde de la pantalla", async ({ page }) => {
  // Lo que ocupa la barra de abajo de /admin en un teléfono (--bottom-nav-h, sin zona segura).
  const barra = 98;
  await montar(page, { nivel: "aal1", factores: [], codigoBueno: "123456" });
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();
  const campo = page.getByLabel("Código de 6 dígitos de la app");
  // El campo, justo encima de la barra: el sitio del aviso queda detrás o fuera.
  const fondo = await campo.evaluate((input) => Math.ceil(window.scrollY + input.getBoundingClientRect().bottom));
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width, height: Math.min(height, fondo + barra) });
  const hueco = await campo.evaluate((input: HTMLInputElement, alto) => {
    window.scrollTo({ top: window.scrollY + input.getBoundingClientRect().bottom - (window.innerHeight - alto), behavior: "instant" });
    input.focus({ preventScroll: true });
    return window.innerHeight - alto - input.getBoundingClientRect().bottom;
  }, barra);
  expect(Math.abs(hueco)).toBeLessThanOrEqual(1);
  await page.keyboard.type("654321");
  await page.keyboard.press("Enter");
  const aviso = page.getByRole("alert");
  await expect(aviso).toContainText("El código no es correcto");
  await expect.poll(() => aviso.evaluate((caja) => window.innerHeight - caja.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(barra - 1);
  await expect(aviso).toBeInViewport({ ratio: 1 });
  await expect(campo).toBeInViewport({ ratio: 1 });
  await expect(campo).toBeFocused();
});

test("reto: con un factor verificado pide el codigo, enfoca el campo y vuelve al panel", async ({ page }) => {
  await montar(page, { nivel: "aal1", factores: [totp("bueno", "verified")], codigoBueno: "123456" });
  await expect(page.getByRole("heading", { name: "Escribe el código de tu app" })).toBeVisible();
  const campo = page.getByLabel("Código de 6 dígitos", { exact: true });
  await expect(campo).toBeFocused();
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(await sinScrollHorizontal(page)).toBe(true);
  await campo.fill("123456");
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await page.waitForURL(`${ORIGEN}${RUTA_METRICAS_PRODUCTO}`);
});

test("reto con varios factores: deja elegir y verifica el elegido", async ({ page }) => {
  await montar(page, {
    nivel: "aal1",
    factores: [totp("viejo", "verified", "2026-01-01T00:00:00Z"), totp("nuevo", "verified", "2026-12-01T00:00:00Z")],
    codigoBueno: "123456",
  });
  const radios = page.getByRole("radio");
  await expect(radios).toHaveCount(2);
  await expect(page.getByRole("radio", { name: "Autenticador nuevo" })).toBeChecked();
  await page.getByRole("radio", { name: "Autenticador viejo" }).check();
  await page.getByLabel("Código de 6 dígitos", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await page.waitForURL(`${ORIGEN}${RUTA_METRICAS_PRODUCTO}`);
});

test("si la verificacion acaba bien despues del tope, la pantalla se va sola al panel", async ({ page }) => {
  await page.clock.install();
  await montar(page, { nivel: "aal1", factores: [totp("bueno", "verified")], codigoBueno: "123456", tardaVerificarMs: 60_000 });
  await page.getByLabel("Código de 6 dígitos", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await page.clock.fastForward(21_000);
  await expect(page.getByRole("alert")).toContainText("Tardó demasiado");
  await page.clock.fastForward(60_000);
  await page.waitForURL(`${ORIGEN}${RUTA_METRICAS_PRODUCTO}`);
});

test("generar otro QR con la verificacion viva no quita el factor: espera a que acabe y se va al panel", async ({ page }) => {
  await page.clock.install();
  await montar(page, { nivel: "aal1", factores: [], codigoBueno: "123456", tardaVerificarMs: 30_000 });
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();
  await page.getByLabel("Código de 6 dígitos de la app").fill("123456");
  await page.getByRole("button", { name: "Verificar y activar" }).click();
  await page.clock.fastForward(21_000);
  await expect(page.getByRole("alert")).toContainText("Tardó demasiado");
  await page.getByRole("button", { name: "Generar otro código QR" }).click();
  await expect(page.getByRole("button", { name: "Configurar app de autenticación" })).toBeDisabled();
  expect((await llamadas(page)).filter((l) => l.startsWith("unenroll") || l === "enroll")).toEqual(["enroll"]);
  await page.clock.fastForward(10_000);
  await page.waitForURL(`${ORIGEN}${RUTA_METRICAS_PRODUCTO}`);
});

test("con la sesion ya en aal2 no pide nada y enlaza al panel", async ({ page }) => {
  await montar(page, { nivel: "aal2", factores: [totp("bueno", "verified")], codigoBueno: "123456" });
  await expect(page.getByRole("heading", { name: "Tu sesión ya está verificada" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ir al panel" })).toHaveAttribute("href", RUTA_METRICAS_PRODUCTO);
  expect(await llamadas(page)).toEqual(["aal"]);
});

test("sin sesion: lo dice y ofrece volver a entrar, sin reintentos ni avisos a Sentry", async ({ page }) => {
  await montar(page, {
    nivel: "aal1",
    factores: [],
    codigoBueno: "123456",
    errorFactores: { name: "AuthSessionMissingError", status: 400 },
  });
  await expect(page.getByRole("alert")).toContainText("Tu sesión terminó");
  await expect(page.getByRole("link", { name: "Iniciar sesión" })).toHaveAttribute("href", "/login?next=%2Fadmin%2Fsegundo-factor");
  await expect(page.getByRole("button", { name: "Intentar de nuevo" })).toHaveCount(0);
  expect(await avisosASentry(page)).toBe("[]");
});

test("un fallo inesperado al inscribir se reporta solo con etiquetas, sin clave ni mensaje", async ({ page }) => {
  await montar(page, {
    nivel: "aal1",
    factores: [],
    codigoBueno: "123456",
    errorInscribir: { name: "AuthApiError", code: "algo_raro", status: 500, mensaje: `secret=${CLAVE} code=123456` },
  });
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();
  await expect(page.getByRole("alert")).toContainText("No pudimos preparar la inscripción");
  await expect(page.getByRole("alert")).not.toContainText(CLAVE);
  const avisos = await avisosASentry(page);
  expect(JSON.parse(avisos)).toEqual([
    [
      "Segundo factor: fallo inesperado",
      { level: "warning", tags: { pantalla: "segundo-factor", etapa: "preparar", motivo: "desconocido", codigo: "algo_raro", estado: "500" } },
    ],
  ]);
  expect(avisos).not.toContain(CLAVE);
  expect(avisos).not.toContain("123456");
  // Se puede reintentar desde la misma pantalla.
  await expect(page.getByRole("button", { name: "Configurar app de autenticación" })).toBeEnabled();
});

test("en modo oscuro la pantalla de escanear se ve completa a cualquier ancho", async ({ page }, testInfo) => {
  await montar(page, { nivel: "aal1", factores: [], codigoBueno: "123456" }, "oscuro");
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("escanear-oscuro.png"), fullPage: true });
});
