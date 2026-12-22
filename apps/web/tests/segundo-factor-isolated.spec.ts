/**
 * Pantalla del segundo factor, aislada: el componente real empaquetado con
 * esbuild, con `supabase.auth.mfa` simulado en el navegador y Sentry espiado.
 * También la de cualquier cuenta (escribir el código al entrar, o quitarlo), el aviso que lleva a ella y el diálogo de «Resolver y ocultar» en el
 * reporte de una persona, con las acciones del servidor simuladas. Sin
 * servidor, sin Supabase y sin red. Corre en escritorio (1280x800) y a 375x812.
 *
 *   cd apps/web && npx playwright test -c tests/segundo-factor.playwright.config.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RUTA_METRICAS_PRODUCTO, VUELTAS_AL_PANEL } from "../lib/admin/segundo-factor";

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
    '@import "tailwindcss" source(none);\n@source "../components/admin/segundo-factor";\n@source "../app/(auth)/segundo-factor";\n@source "../components/admin/aviso-segundo-factor.tsx";\n@source "../app/admin/moderation/report-row-actions.tsx";\n@source "../components/ui/button.tsx";',
  );
  css = (await postcss([tailwind()]).process(fuente, { from: hoja })).css;
  const acciones = [
    ...readFileSync(path.join(web, "app/admin/moderation/actions.ts"), "utf8").matchAll(/^export async function (\w+)/gm),
  ].map(([, nombre]) => nombre);

  const resultado = await esbuild.build({
    stdin: {
      contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
        import {SegundoFactor} from './components/admin/segundo-factor/segundo-factor';
        import {CodigoDeLaCuenta} from './app/(auth)/segundo-factor/codigo-de-la-cuenta';
        import {AvisoSegundoFactor} from './components/admin/aviso-segundo-factor';
        import {ReportRowActions} from './app/admin/moderation/report-row-actions';
        const pintar = nodo => createRoot(document.getElementById('root')).render(nodo);
        window.montar = destino => pintar(<main className="mx-auto w-full max-w-md p-6"><SegundoFactor {...(destino ? {destino} : {})}/></main>);
        window.montarCuenta = props => pintar(<main className="flex min-h-dvh items-center justify-center bg-auth-page-bg px-4 py-12 text-foreground"><div className="w-full max-w-sm rounded-3xl border border-border bg-auth-card p-6"><CodigoDeLaCuenta {...props}/></div></main>);
        window.montarAvisos = (volver, texto) => pintar(<main className="space-y-6 p-4"><AvisoSegundoFactor volver={volver}>{texto}</AvisoSegundoFactor><AvisoSegundoFactor/></main>);
        window.montarReporte = props => pintar(<main className="p-4"><ReportRowActions {...props}/></main>);`,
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
          onLoad: (options: object, callback: (args: { path: string }) => object) => void;
        }) {
          // El aviso y la fila de un reporte: sin Next, sin toasts y sin servidor.
          build.onResolve({ filter: /^next\/(link|navigation)$|^sonner$|^\.\/actions$|\/cerrar-sesion$/ }, ({ path: archivo }) => ({
            path: archivo,
            namespace: "panel-falso",
          }));
          build.onLoad({ filter: /.*/, namespace: "panel-falso" }, ({ path: archivo }) => ({
            contents: {
              "next/link": "import { createElement } from 'react'; export default ({ children, ...resto }) => createElement('a', resto, children);",
              "next/navigation": "export const useRouter = () => ({ refresh: () => window.llamadas.push('refresh') });",
              sonner: "const aviso = t => window.llamadas.push('aviso: ' + t); export const toast = { success: aviso, error: aviso };",
              "../confirmar-cuenta/cerrar-sesion": "import { createElement } from 'react'; export const CerrarSesion = () => createElement('button', { type: 'button', className: 'min-h-12' }, 'Cerrar sesión');",
              "./actions": `const accion = nombre => async (...datos) => { window.llamadas.push(nombre + JSON.stringify(datos)); return window.respuestas.shift() ?? { success: true }; };
                ${acciones.map((nombre) => `export const ${nombre} = accion("${nombre}");`).join("\n")}`,
            }[archivo],
            loader: "js",
            resolveDir: web,
          }));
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
                  if (e().errorVerificar) return { data: null, error: error(e().errorVerificar) };
                  if (e().tardaVerificarMs) await new Promise(listo => setTimeout(listo, e().tardaVerificarMs));
                  if (code !== e().codigoBueno) return { data: null, error: error({ name: 'AuthApiError', code: 'mfa_verification_failed', status: 422, mensaje: 'Invalid TOTP code entered' }) };
                  e().nivel = 'aal2';
                  e().factores = e().factores.map(f => f.id === factorId ? { ...f, status: 'verified' } : f);
                  return { data: {}, error: null };
                },
              };
              const refreshSession = async () => { anotar('refreshSession'); return { data: {}, error: null }; };
              export function createClient() { return { auth: { mfa, refreshSession } }; }`,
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
  errorVerificar?: { name: string; code?: string; status: number };
  errorInscribir?: { name: string; code?: string; status: number; mensaje?: string };
}

type Tema = "claro" | "oscuro";

/** La página en blanco con los estilos y los componentes cargados, sin red. */
async function abrir(page: Page, tema: Tema = "claro") {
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
}

async function montar(page: Page, escenario: Escenario, { tema, destino }: { tema?: Tema; destino?: string } = {}) {
  await abrir(page, tema);
  await page.evaluate(([datos, vuelta]) => {
    const w = window as unknown as { escenario: Escenario; llamadas: string[]; sentry: unknown[]; montar: (destino?: string) => void };
    w.escenario = datos;
    w.llamadas = [];
    w.sentry = [];
    w.montar(vuelta);
  }, [escenario, destino] as const);
}

/** La pantalla de cualquier cuenta, con los factores que la página le daría: solo los verificados. */
async function montarCuenta(page: Page, escenario: Escenario, tema?: Tema) {
  await abrir(page, tema);
  await page.evaluate((datos) => {
    const w = window as unknown as { escenario: Escenario; llamadas: string[]; sentry: unknown[]; montarCuenta: (props: object) => void };
    w.escenario = datos;
    w.llamadas = [];
    w.sentry = [];
    w.montarCuenta({ factores: datos.factores.filter((f) => f.status === "verified"), verificada: datos.nivel === "aal2", destino: "/vender" });
  }, escenario);
}

const llamadas = (page: Page) => page.evaluate(() => (window as unknown as { llamadas: string[] }).llamadas);
const avisosASentry = (page: Page) => page.evaluate(() => JSON.stringify((window as unknown as { sentry: unknown[] }).sentry));
const sinScrollHorizontal = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const OTRAS_SESIONES = "Al verificar, se cerrará tu sesión en tus otros dispositivos; solo vuelve a entrar.";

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
  // Lo que cambia para la persona se dice antes de que lo active, no después.
  const consecuencias = page.getByText(OTRAS_SESIONES);
  await expect(consecuencias).toBeVisible();
  await expect(consecuencias).toContainText("Cada vez que inicies sesión, VICINO te pedirá el código. Tienes 15 minutos para escribirlo");
  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("inscripcion.png"), fullPage: true });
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
  await expect(page.getByText(OTRAS_SESIONES)).toBeVisible();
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

test("con la sesion ya en aal2 no pide nada y enlaza al panel, o a la pagina que lo pidio", async ({ page }) => {
  for (const destino of [undefined, VUELTAS_AL_PANEL.usuarios]) {
    await montar(page, { nivel: "aal2", factores: [totp("bueno", "verified")], codigoBueno: "123456" }, { destino });
    await expect(page.getByRole("heading", { name: "Tu sesión ya está verificada" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Ir al panel" })).toHaveAttribute("href", destino ?? RUTA_METRICAS_PRODUCTO);
    // Con teléfono nuevo: quitarlo y regresar aquí a configurar otro.
    await expect(page.getByRole("link", { name: "Quita este segundo factor" })).toHaveAttribute("href", "/segundo-factor?next=%2Fadmin%2Fsegundo-factor");
    expect(await llamadas(page)).toEqual(["aal"]);
  }
});

test("al verificar se vuelve a la pagina que lo pidio", async ({ page }) => {
  const destino = VUELTAS_AL_PANEL.disputas;
  await montar(page, { nivel: "aal1", factores: [totp("bueno", "verified")], codigoBueno: "123456" }, { destino });
  await page.getByLabel("Código de 6 dígitos", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await page.waitForURL(`${ORIGEN}${destino}`);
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

for (const tema of ["claro", "oscuro"] as const) {
  test(`al entrar: con un codigo malo se queda, con el bueno sigue a donde iba (${tema})`, async ({ page }, testInfo) => {
    await montarCuenta(page, { nivel: "aal1", factores: [totp("bueno", "verified")], codigoBueno: "123456" }, tema);
    await expect(page.getByRole("heading", { name: "Escribe el código de tu app" })).toBeVisible();
    const campo = page.getByLabel("Código de 6 dígitos", { exact: true });
    await expect(campo).toBeFocused();
    expect(await sinScrollHorizontal(page)).toBe(true);
    for (const boton of await page.getByRole("button").all()) expect((await boton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: testInfo.outputPath(`codigo-${tema}.png`), fullPage: true });
    await campo.fill("654321");
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(page.getByRole("alert")).toContainText("El código no es correcto");
    await campo.fill("123456");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.waitForURL(`${ORIGEN}/vender`);
  });
}

test("quitarlo: pide el codigo, quita los demas y al final el que se uso", async ({ page }, testInfo) => {
  await montarCuenta(page, {
    nivel: "aal1",
    factores: [totp("usado", "verified"), totp("viejo", "verified", "2026-01-01T00:00:00Z"), totp("colgado", "unverified")],
    codigoBueno: "123456",
  });
  await expect(page.getByRole("radio")).toHaveCount(2);
  await page.getByRole("button", { name: "Quitar el segundo factor" }).click();
  await expect(page.getByRole("heading", { name: "Quitar el segundo factor" })).toBeVisible();
  expect(await llamadas(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("quitar.png"), fullPage: true });
  await page.getByLabel("Código de 6 dígitos", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Quitar segundo factor" }).click();
  await expect(page.getByRole("heading", { name: "Tu cuenta ya no tiene segundo factor" })).toBeFocused();
  expect(await llamadas(page)).toEqual(["challengeAndVerify:usado", "listFactors", "unenroll:viejo", "unenroll:colgado", "unenroll:usado", "refreshSession"]);
  await expect(page.getByRole("link", { name: "Continuar" })).toHaveAttribute("href", "/vender");
  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("quitado.png"), fullPage: true });
});

test("si la sesion se corto antes del codigo, entrar otra vez regresa a esta pantalla con el mismo destino", async ({ page }) => {
  await montarCuenta(page, {
    nivel: "aal1",
    factores: [totp("bueno", "verified")],
    codigoBueno: "123456",
    errorVerificar: { name: "AuthSessionMissingError", status: 400 },
  });
  await page.getByLabel("Código de 6 dígitos", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByRole("alert")).toContainText("Tu sesión terminó");
  await expect(page.getByRole("link", { name: "Iniciar sesión" })).toHaveAttribute("href", `/login?next=${encodeURIComponent("/segundo-factor?next=%2Fvender")}`);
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
  await montar(page, { nivel: "aal1", factores: [], codigoBueno: "123456" }, { tema: "oscuro" });
  await page.getByRole("button", { name: "Configurar app de autenticación" }).click();
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("escanear-oscuro.png"), fullPage: true });
});

for (const tema of ["claro", "oscuro"] as const) {
  test(`el aviso dice para que se pide, cabe y lleva a la pantalla con su vuelta (${tema})`, async ({ page }, testInfo) => {
    await abrir(page, tema);
    await page.evaluate(() => {
      (window as unknown as { montarAvisos: (volver: string, texto: string) => void }).montarAvisos(
        "denuncias",
        "Para marcar una denuncia como presentada, verifica antes tu sesión con tu segundo factor.",
      );
    });
    await expect(page.getByText("Para marcar una denuncia como presentada")).toBeVisible();
    const enlaces = page.getByRole("link", { name: "Verificar con segundo factor" });
    await expect(enlaces).toHaveCount(2);
    await expect(enlaces.nth(0)).toHaveAttribute("href", "/admin/segundo-factor?volver=denuncias");
    await expect(enlaces.nth(1)).toHaveAttribute("href", "/admin/segundo-factor");
    expect((await enlaces.nth(0).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(await sinScrollHorizontal(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`avisos-${tema}.png`) });
  });
}

test("resolver y ocultar a una persona: pide la clave, dice por que no y al aceptar cierra el reporte", async ({ page }, testInfo) => {
  const motivo = "Esta acción pide tu segundo factor. Recarga la página, pulsa «Verificar con segundo factor» y vuelve a intentarlo.";
  await abrir(page);
  await page.evaluate((error) => {
    const w = window as unknown as { llamadas: string[]; respuestas: object[]; montarReporte: (props: object) => void };
    w.llamadas = [];
    w.respuestas = [{ error }, { success: true }];
    w.montarReporte({ reportId: "reporte", targetId: "persona", targetType: "user", isAdmin: true });
  }, motivo);

  await page.getByRole("button", { name: "Resolver y ocultar" }).click();
  const dialogo = page.getByRole("dialog", { name: "Confirmar acción de seguridad" });
  await expect(dialogo).toContainText("Resolver el reporte y suspender la cuenta.");
  const clave = dialogo.getByLabel("Clave de seguridad del panel");
  await expect(clave).toBeFocused();
  await expect(dialogo.getByRole("button", { name: "Confirmar" })).toBeDisabled();
  expect(await llamadas(page)).toEqual([]);

  await page.keyboard.type("clave-de-prueba");
  await page.keyboard.press("Enter");
  await expect(dialogo.getByRole("alert")).toHaveText(motivo);
  await expect(dialogo.getByRole("button", { name: "Confirmar" })).toBeInViewport({ ratio: 1 });
  expect(await sinScrollHorizontal(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("resolver-y-ocultar.png") });

  await dialogo.getByRole("button", { name: "Confirmar" }).click();
  await expect(dialogo).toHaveCount(0);
  const resolver = 'resolveReport["reporte",{"hideTarget":true,"claveDeSeguridad":"clave-de-prueba"}]';
  expect(await llamadas(page)).toEqual([resolver, resolver, "aviso: Resuelto y ocultado", "refresh"]);
});
