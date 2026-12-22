import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));
let script: string;
let css: string;

test.beforeAll(async () => {
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] }));
  const tailwind = requireLocal("@tailwindcss/postcss");
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] }));
  const stylesheet = path.join(web, "app/globals.css");
  const source = readFileSync(stylesheet, "utf8").replace('@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "../components/metricas";\n@source "../components/layout/admin-sidebar.tsx";\n@source "../components/layout/admin-shell.tsx";');
  css = readFileSync(requireLocal.resolve("glisse/styles.css"), "utf8") + (await postcss([tailwind()]).process(source, { from: stylesheet })).css;
  const { outputFiles } = await esbuild.build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { actividadPeriodo } from './lib/admin/actividad-panel';
      import { ActivacionResumen } from './components/metricas/activacion-panel';
      import { activacionSchema } from './lib/admin/activacion-panel';
      import { RecorridoCompraPanel } from './components/metricas/recorrido-compra-panel';
      import { recorridoCompraSchema } from './lib/admin/recorrido-compra-panel';
      import { HistorialActividad } from './components/metricas/historial-actividad';
      import { ResumenAdmin, PorAtender, InventarioVentas } from './components/metricas/resumen-admin';
      import { AdminSidebar } from './components/layout/admin-sidebar';
      import { AdminShell } from './components/layout/admin-shell';
      import { EncabezadoEstadisticas, EstadisticasPanel } from './components/metricas/estadisticas-panel';
      const root = createRoot(document.getElementById('root'));
      let hayDatos = true;
      let activacion = { estado: 'disponible', inicio: '2026-11-30', fin: '2026-12-07', altas: 10, activadas: 5 };
      let compra = { estado: 'disponible', inicio: '2026-11-30', fin: '2026-12-07', tocaron: 15, intencion: 10, chat: 5 };
      window.montarActivacion = valor => {
        const dato = activacionSchema.safeParse(valor);
        activacion = dato.success ? dato.data : { estado: 'error' };
        window.montarAdmin(hayDatos);
      };
      window.montarRecorridoCompra = valor => {
        const dato = recorridoCompraSchema.safeParse(valor);
        compra = dato.success ? dato.data : { estado: 'error' };
        window.montarAdmin(hayDatos);
      };
      window.fixtureNavigate = href => {
        history.pushState(null, '', href);
        window.montarAdmin(hayDatos);
      };
      window.montarAdmin = (disponible = true) => {
        hayDatos = disponible;
        if (location.pathname === '/admin/estadisticas') {
          const query = new URLSearchParams(location.search);
          root.render(<AdminShell esAdmin>{query.get('seccion') === 'general' ? <>
            <EncabezadoEstadisticas titulo="Indicadores generales" />
            <ActivacionResumen dato={activacion} /><RecorridoCompraPanel dato={compra} />
          </> : <EstadisticasPanel seccion={query.get('seccion')} subseccion={query.get('subseccion')} />}</AdminShell>);
          return;
        }
        const query = new URLSearchParams(location.search);
        const periodo = actividadPeriodo(query.get('vista'), query.get('desfase'), new Date('2026-12-14T03:00:00Z'));
        const inicio = Date.parse(periodo.inicio + 'T00:00:00Z');
        const largo = (Date.parse(periodo.fin + 'T00:00:00Z') - inicio) / 864e5;
        const dias = Array.from({length:largo}, (_, i) => ({
          dia:new Date(inicio + i * 864e5).toISOString().slice(0,10), activos:i === 0 ? null : i+10, visitas:i+15,
        }));
        root.render(<div className="px-4 pb-24">
          <AdminSidebar esAdmin />
          <main className="space-y-5">
            <ResumenAdmin presencia={disponible ? {estado:'disponible',total:12} : {estado:'error'}} cuentas={72} vendedores={36} ayer={disponible ? 24 : null} ventasMes={4} />
            <PorAtender verificaciones={3} disputas={1} reportes={4} />
            <HistorialActividad datos={disponible ? {dias,ayer:24} : null} periodo={periodo} estado={disponible ? 'disponible' : 'error'} />
            <InventarioVentas publicaciones={84} ventas={14} volumen={9700} />
          </main>
        </div>);
      };
      window.montarModerador = () => {
        history.pushState(null, '', '/admin/moderation');
        root.render(<AdminShell esAdmin={false}><div>Moderación</div></AdminShell>);
      };
      window.montarAdmin();
    `, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{ name: "admin-isolated", setup(build: {
      onResolve: (options: object, callback: (args: { path: string }) => object) => void;
      onLoad: (options: object, callback: (args: { path: string }) => object) => void;
    }) {
      build.onResolve({ filter: /^next\/(link|navigation)$|^@\/lib\/supabase\/client$/ }, ({ path }) => ({ path, namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        loader: "jsx", resolveDir: web,
        contents: path === "next/link"
          ? `import React from 'react'; export default function Link({href,scroll,prefetch,children,...props}){return <a {...props} href={href} onClick={e=>{e.preventDefault();window.fixtureNavigate(href)}}>{children}</a>}`
          : path === "next/navigation"
            ? "export const useRouter=()=>({push:window.fixtureNavigate}); export const usePathname=()=>location.pathname;"
            : "export const createClient=()=>({rpc:()=>({abortSignal:async()=>({data:{estado:'disponible',total:12},error:null})})});",
      }));
    } }],
  });
  script = outputFiles[0].text;
});

test("purchase telemetry displays only publishable weekly steps", async ({ page }) => {
  await page.getByRole("link", { name: "Estadísticas" }).click();
  await page.getByRole("link", { name: /^Indicadores generales/ }).click();
  const compra = page.getByRole("region", { name: "Quiero comprarlo" });
  await expect(compra.locator("dd")).toHaveText(["15", "10", "5"]);
  const base = { inicio: "2026-11-30", fin: "2026-12-07" };
  for (const [dato, estado] of [
    [{ ...base, estado: "sin_medicion" }, "Sin medición"],
    [{ ...base, estado: "muestra_insuficiente", tocaron: 6 }, "Muestra insuficiente"],
    [{ ...base, estado: "disponible", tocaron: 12, intencion: 10, chat: 5 }, "No disponible"],
  ] as const) {
    await page.evaluate((valor) => (window as unknown as { montarRecorridoCompra: (dato: unknown) => void }).montarRecorridoCompra(valor), dato);
    await expect(compra.getByRole("status")).toHaveText(estado);
    await expect(compra.locator("dd")).toHaveCount(0);
  }
});

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.project.name === "mobile") await page.setViewportSize({ width: 320, height: 780 });
  await page.route("**/*", route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>' })
    : route.abort());
  await page.goto("https://metricas.test/admin");
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
});

test("balanced cards, information and admin links at narrow and wide viewports", async ({ page }, testInfo) => {
  await expect(page.getByRole("heading", { name: "Activos ahora" })).toBeVisible();
  const resumen = page.getByRole("region", { name: "Resumen" });
  const tamanos = await resumen.locator(".tabular-nums").evaluateAll(nodes => nodes.slice(0, 2).map(node => getComputedStyle(node).fontSize));
  expect(tamanos).toEqual(["42px", "42px"]);
  const info = page.getByRole("button", { name: "Información sobre Cuentas registradas" });
  expect((await info.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  if (testInfo.project.name === "mobile") {
    await info.dispatchEvent("pointerdown", { pointerType: "touch" });
  } else {
    await info.press("Enter");
  }
  await expect(page.getByRole("dialog", { name: "Cuentas registradas" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(info).toHaveAttribute("aria-expanded", "false");
  const nav = page.getByRole("navigation", { name: "Administración" });
  await expect(nav.getByRole("link", { name: "Panel", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Verificaciones", exact: true })).toHaveAttribute("href", "/admin/verifications");
  await expect(resumen.getByRole("link", { name: /Ver cuentas registradas/ })).toHaveAttribute("href", "/admin/users");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("monthly history, earlier month, visits and unavailable activity", async ({ page }) => {
  await expect(page.getByRole("link", { name: "Semanal" })).toHaveAttribute("aria-current", "true");
  await page.getByRole("link", { name: "Mensual" }).click();
  await expect(page).toHaveURL(/vista=mensual/);
  await expect(page.getByText("Día con más actividad registrada")).toBeVisible();
  await page.getByLabel("Mes", { exact: true }).selectOption("1");
  await expect(page).toHaveURL(/desfase=1/);
  await page.getByLabel("Métrica", { exact: true }).selectOption("visitas");
  await expect(page.getByText("Día con más visitas registradas")).toBeVisible();
  await page.getByText("Ver cifras por día", { exact: true }).click();
  await expect(page.locator("details dd")).toHaveCount(30);
  await page.evaluate(() => (window as unknown as { montarAdmin: (disponible: boolean) => void }).montarAdmin(false));
  await expect(page.getByText("No se pudo consultar el historial.", { exact: true })).toBeVisible();
  await expect(page.getByRole("figure")).toHaveCount(0);
});

test("statistics navigation and a privacy-safe first cohort", async ({ page }, testInfo) => {
  const nav = page.getByRole("navigation", { name: "Administración" });
  const enlace = nav.getByRole("link", { name: "Estadísticas" });
  await enlace.click();
  await expect(page).toHaveURL(/\/admin\/estadisticas$/);
  await expect(enlace).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Estadísticas", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Inicio Tarjetas/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Mi tienda Publicaciones/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await enlace.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
  if (testInfo.project.name === "mobile") {
    const anchos = await nav.getByRole("link").evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
    expect(anchos).toHaveLength(7);
    expect(Math.min(...anchos)).toBeGreaterThanOrEqual(44);
    const barraEstrecha = await nav.locator(".barra-vidrio").boundingBox();
    expect(barraEstrecha).not.toBeNull();
    expect(barraEstrecha?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((barraEstrecha?.x ?? 0) + (barraEstrecha?.width ?? 0)).toBeLessThanOrEqual(320);
    await page.setViewportSize({ width: 390, height: 844 });
    const barra = await nav.locator(".barra-vidrio").boundingBox();
    expect(barra).not.toBeNull();
    expect((barra?.x ?? -1)).toBeGreaterThanOrEqual(0);
    expect((barra?.x ?? 0) + (barra?.width ?? 0)).toBeLessThanOrEqual(390);
  }

  await page.getByRole("link", { name: /^Indicadores generales/ }).click();
  await expect(page.getByText("5 de 10 cuentas")).toBeVisible();
  const base = { inicio: "2026-11-30", fin: "2026-12-07" };
  for (const [dato, texto] of [
    [{ ...base, estado: "cobertura_parcial" }, "Cobertura parcial"],
    [{ ...base, estado: "muestra_insuficiente" }, "Muestra insuficiente"],
    [{ ...base, estado: "disponible", altas: 10, activadas: 2 }, "No disponible"],
  ] as const) {
    await page.evaluate((valor) => (window as unknown as { montarActivacion: (dato: unknown) => void }).montarActivacion(valor), dato);
    await expect(page.getByRole("status")).toHaveText(texto);
    await expect(page.getByText(/\d+ de \d+ cuentas/)).toHaveCount(0);
  }
});

test("moderator sidebar exposes only Moderación and hides all admin sections", async ({ page }, testInfo) => {
  await page.evaluate(() => (window as unknown as { montarModerador: () => void }).montarModerador());
  await expect(page).toHaveURL(/\/admin\/moderation$/);
  await expect(page.getByText("Panel de moderación", { exact: true })).toBeVisible();
  await expect(page.getByText("Panel de admin", { exact: true })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Administración" });
  const links = nav.getByRole("link");
  await expect(links).toHaveCount(testInfo.project.name === "mobile" ? 1 : 2);
  await expect(nav.getByRole("link", { name: "Moderación" })).toHaveAttribute("href", "/admin/moderation");
  if (testInfo.project.name !== "mobile") {
    await expect(nav.getByRole("link", { name: "Moderación" })).toHaveAttribute("aria-current", "page");
  }
  for (const oculto of ["Panel", "Estadísticas", "Usuarios", "Verificaciones", "Comunidades", "Comunidad", "Disputas"]) {
    await expect(nav.getByRole("link", { name: oculto })).toHaveCount(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
