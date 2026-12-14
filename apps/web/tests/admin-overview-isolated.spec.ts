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
    '@import "tailwindcss" source(none);\n@source "../components/metricas";\n@source "../components/layout/admin-sidebar.tsx";');
  css = readFileSync(requireLocal.resolve("glisse/styles.css"), "utf8") + (await postcss([tailwind()]).process(source, { from: stylesheet })).css;
  const { outputFiles } = await esbuild.build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { actividadPeriodo } from './lib/admin/actividad-panel';
      import { HistorialActividad } from './components/metricas/historial-actividad';
      import { ResumenAdmin, PorAtender, InventarioVentas } from './components/metricas/resumen-admin';
      import { VerificarAdmin } from './components/metricas/verificar-admin';
      import { AdminSidebar } from './components/layout/admin-sidebar';
      const root = createRoot(document.getElementById('root'));
      let acceso = true;
      window.fixtureNavigate = href => {
        history.pushState(null, '', href);
        window.montarAdmin(acceso);
      };
      window.montarAdmin = (permitido = true) => {
        acceso = permitido;
        const query = new URLSearchParams(location.search);
        const periodo = actividadPeriodo(query.get('vista'), query.get('desfase'), new Date('2026-12-14T03:00:00Z'));
        const inicio = Date.parse(periodo.inicio + 'T00:00:00Z');
        const largo = (Date.parse(periodo.fin + 'T00:00:00Z') - inicio) / 864e5;
        const dias = Array.from({length:largo}, (_, i) => ({
          dia:new Date(inicio + i * 864e5).toISOString().slice(0,10), activos:i === 0 ? null : i+10, visitas:i+15,
        }));
        root.render(<div className="px-4 pb-24">
          <AdminSidebar />
          <main className="space-y-5">
            <ResumenAdmin presencia={permitido ? {estado:'disponible',total:12} : {estado:'requiere_verificacion'}} cuentas={72} vendedores={36} ayer={permitido ? 24 : null} ventasMes={4} />
            {!permitido && <VerificarAdmin />}
            <PorAtender verificaciones={3} disputas={1} reportes={4} />
            <HistorialActividad datos={permitido ? {dias,ayer:24} : null} periodo={periodo} estado={permitido ? 'disponible' : 'requiere_verificacion'} />
            <InventarioVentas publicaciones={84} ventas={14} volumen={9700} />
          </main>
        </div>);
      };
      window.montarAdmin();
    `, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "admin-isolated", setup(build: {
      onResolve: (options: object, callback: (args: { path: string }) => object) => void;
      onLoad: (options: object, callback: (args: { path: string }) => object) => void;
    }) {
      build.onResolve({ filter: /^next\/(link|navigation|image)$|^@\/lib\/supabase\/client$/ }, ({ path }) => ({ path, namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        loader: "jsx", resolveDir: web,
        contents: path === "next/link"
          ? `import React from 'react'; export default function Link({href,scroll,prefetch,children,...props}){return <a {...props} href={href} onClick={e=>{e.preventDefault();window.fixtureNavigate(href)}}>{children}</a>}`
          : path === "next/navigation"
            ? "export const useRouter=()=>({push:window.fixtureNavigate,refresh:()=>window.montarAdmin()}); export const usePathname=()=>location.pathname;"
            : path === "next/image"
              ? "import React from 'react'; export default function Image({unoptimized,...props}){return <img {...props}/>;}"
              : `export const createClient=()=>({
                  rpc:()=>({abortSignal:async()=>({data:{estado:'disponible',total:12},error:null})}),
                  auth:{mfa:{
                    listFactors:async()=>({data:{totp:window.nuevoFactor?[]:[{id:'factor-fixture',status:'verified'}]},error:null}),
                    enroll:async()=>({data:{id:'factor-fixture',totp:{qr_code:'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E',secret:'clave-sintetica'}},error:null}),
                    challengeAndVerify:async({code})=>({error:code==='123456'?null:new Error('invalid fixture code')}),
                  }},
                });`,
      }));
    } }],
  });
  script = outputFiles[0].text;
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

test("monthly history, earlier month, visits and access state", async ({ page }) => {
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
  await page.evaluate(() => (window as unknown as { montarAdmin: (permitido: boolean) => void }).montarAdmin(false));
  await expect(page.getByText("Requiere segundo factor", { exact: true })).toBeVisible();
  await expect(page.getByRole("figure")).toHaveCount(0);
});

test("admin verification preserves the locked state until the challenge succeeds", async ({ page }) => {
  await page.evaluate(() => {
    const fixture = window as unknown as { montarAdmin: (permitido: boolean) => void; nuevoFactor: boolean };
    fixture.nuevoFactor = true;
    fixture.montarAdmin(false);
  });
  await page.getByRole("button", { name: "Verificar sesión" }).click();
  await expect(page.getByRole("img", { name: /vincular tu autenticador/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Configurar autenticador" }).click();
  await expect(page.getByRole("img", { name: /vincular tu autenticador/ })).toBeVisible();
  await page.getByText("Configurar en este teléfono", { exact: true }).click();
  await expect(page.locator("code")).toHaveText("clave-sintetica");
  const codigo = page.getByRole("textbox", { name: "Código de seis dígitos" });
  await codigo.fill("654321");
  await page.getByRole("button", { name: "Confirmar código" }).click();
  await expect(page.getByRole("alert")).toContainText("No se pudo verificar");
  await expect(page.getByRole("figure")).toHaveCount(0);
  await codigo.fill("123456");
  await page.getByRole("button", { name: "Confirmar código" }).click();
  await expect(page.getByRole("figure")).toBeVisible();
  await expect(page.getByRole("img", { name: /vincular tu autenticador/ })).toHaveCount(0);
  await expect(page.locator("code")).toHaveCount(0);
});
