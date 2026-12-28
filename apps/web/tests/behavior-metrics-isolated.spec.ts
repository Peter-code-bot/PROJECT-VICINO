import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const requireLocal = createRequire(path.resolve(__dirname, "../package.json"));
const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as { build: (options: object) => Promise<{ outputFiles: Array<{ text: string }> }> };
let script: string;
let css: string;

test.beforeAll(async () => {
  const web = path.resolve(__dirname, "..");
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (plugins: unknown[]) => { process: (source: string, options: object) => Promise<{ css: string }> };
  const stylesheet = path.join(web, "app/globals.css");
  const source = readFileSync(stylesheet, "utf8")
    .replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../components/metricas";');
  css = (await postcss([tailwind()]).process(source, { from: stylesheet })).css;
  const result = await esbuild.build({
    stdin: { contents: `import React,{useRef} from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
      import {BehaviorPanel} from './components/metricas/behavior-panel';
      import {syntheticBehaviorReport} from './lib/metricas/fixtures';
      import {useVisibleImpression} from './hooks/use-visible-impression';
      import {ProductView} from './components/product/product-view'; import {recordExploreImpression,rememberExploreNavigation} from './lib/metricas/capture';
      const root=createRoot(document.getElementById('root')); let sequence=0;
      window.calls=[]; window.unique=new Set();
      window.mountMetric=(scope,state='disponible')=>flushSync(()=>root.render(<BehaviorPanel scope={scope} days={7} result={state==='disponible'?{estado:state,report:syntheticBehaviorReport()}:{estado:state}}/>));
      function Card(){const ref=useRef(null);useVisibleImpression(ref,'00000000-0000-4000-8000-000000000001','inicio');return <a href='#ficha' onClick={e=>{e.preventDefault();rememberExploreNavigation('00000000-0000-4000-8000-000000000001','inicio');window.mountDetail();}} style={{display:'block',width:100,height:100}}><div id='visible-card' ref={ref} style={{height:100}}>Tarjeta</div></a>}
      window.mountCard=()=>flushSync(()=>root.render(<Card key={++sequence}/>));
      window.mountDetail=()=>flushSync(()=>root.render(<ProductView key={++sequence} productId='00000000-0000-4000-8000-000000000001'/>));
      window.recordImpression=(publication)=>recordExploreImpression(publication,'inicio',crypto.randomUUID());
      window.setForeground=(visible)=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:visible?'visible':'hidden'});document.dispatchEvent(new Event('visibilitychange'));};
    `, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED": '"true"' },
    plugins: [{ name: "isolated-metrics", setup(build: { onResolve: (options: object, callback: (args: { path: string }) => object | null) => void; onLoad: (options: object, callback: () => object) => void }) {
      build.onResolve({ filter: /^next\/link$|^@\/lib\/supabase\/client$/ }, ({ path: file }) => ({ path: file, namespace: file.includes("supabase") ? "fake-supabase" : "fake-link" }));
      build.onLoad({ filter: /.*/, namespace: "fake-link" }, () => ({ contents: "import React from 'react';export default function Link(p){return React.createElement('a',p,p.children)}", loader: "js", resolveDir: web }));
      build.onLoad({ filter: /.*/, namespace: "fake-supabase" }, () => ({ contents: `
        const uuid = suffix => '00000000-0000-4000-8000-0000000000' + suffix;
        let account = 0;
        const user = () => ({id: uuid(account ? '98' : '99')});
        const canonical = new Map();
        let onAuth;
        window.switchAccount = () => { account = 1; onAuth?.('SIGNED_IN', {user: user()}); };
        export function createClient() {
          return {
            auth: {
              getUser: async () => { window.authChecks = (window.authChecks ?? 0) + 1; return {data: {user: user()}, error: null}; },
              onAuthStateChange: callback => { onAuth = callback; return {data: {subscription: {unsubscribe(){}}}}; }
            },
            rpc: async (name, args) => {
              window.calls.push({name,args});
              if (name === 'iniciar_sesion_metricas') {
                if (args.p_publicacion_id.includes('-0000000002')) return new Promise(() => {}); // outside the pilot, and slow to say so
                return {data: {habilitada: true, sesion_id: uuid(account ? '87' : '88'), vence_en: '2099-01-01T00:00:00Z'}, error: null};
              }
              if (name === 'registrar_evento_comportamiento') {
                const impression = args.p_evento === 'explore_impression';
                if (window.deferImpression && impression) await new Promise(resolve => { window.resolveImpression = resolve; });
                const key = impression ? args.p_sesion_id + args.p_publicacion_id + args.p_superficie : args.p_evento_id;
                window.unique.add(key);
                const id = canonical.get(key) ?? args.p_evento_id;
                canonical.set(key,id);
                return {data: {capturado: true, motivo: 'registrado', exposicion_id: impression ? id : args.p_exposicion_id}, error: null};
              }
              return {data: null,error: null};
            }
          };
        }`, loader: "js" }));
    } }],
  });
  script = result.outputFiles[0]!.text;
});

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => route.request().isNavigationRequest() ? route.fulfill({ contentType: "text/html", body: '<html lang="es"><body><div id="root"></div></body></html>' }) : route.abort());
  await page.goto("https://metricas.test/");
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
});

test("seller expands publications with identical titles and distinguishes suppression", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { mountMetric: (scope: string) => void }).mountMetric("vendedor"));
  await expect(page.getByRole("heading", { name: "Comportamiento de tus publicaciones" })).toBeVisible();
  await expect(page.getByText("Muestra insuficiente", { exact: true }).first()).toBeVisible();
  await expect(page.locator("summary")).toHaveCount(2);
  await page.locator("summary").first().click();
  await expect(page.getByText("Los visitantes de distintas publicaciones", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "7 días", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("El selector cambia el periodo de ventas y unidades.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("admin has D7 denominator, acquisition dimensions and separate active definitions", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { mountMetric: (scope: string) => void }).mountMetric("admin"));
  await expect(page.getByRole("heading", { name: "Retención exacta D7" })).toBeVisible();
  await expect(page.getByText("5 / 10 (50 %)")).toBeVisible();
  await expect(page.getByText("whatsapp · qr:")).toBeVisible();
  await expect(page.getByText("Activos por acciones", { exact: true })).toBeVisible();
  await expect(page.getByText("Con visita autenticada", { exact: true })).toBeVisible();
  await expect(page.getByText("Con rol vendedor", { exact: true })).toBeVisible();
  await expect(page.getByText("Ventas y unidades:", { exact: false })).toHaveCount(0);
  await expect(page.getByText("El selector cambia el periodo de ventas y unidades.", { exact: false })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => (window as unknown as { mountMetric: (scope: string, state: string) => void }).mountMetric("admin", "requiere_verificacion"));
  await expect(page.getByRole("status")).toContainText("segundo factor");
  await page.evaluate(() => (window as unknown as { mountMetric: (scope: string, state: string) => void }).mountMetric("admin", "error"));
  await expect(page.getByRole("status")).toContainText("No pudimos cargar");
  await expect(page.locator("dd")).toHaveCount(0);
});

test("same-tab reload uses the prior opaque session for impression deduplication", async ({ page }) => {
  const mount = () => page.evaluate(() => (window as unknown as { mountCard: () => void }).mountCard());
  const sessionRequests = () => page.evaluate(() => {
    const { calls } = window as unknown as { calls: Array<{ name: string; args?: { p_sesion_id?: string } }> };
    return calls.filter(call => call.name === "iniciar_sesion_metricas").map(call => call.args?.p_sesion_id ?? null);
  });
  await mount();
  await expect.poll(sessionRequests).toEqual([null]);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("vicino:behavior-session:v1"))).toContain("00000000-0000-4000-8000-000000000088");
  await page.reload();
  await page.addScriptTag({ content: script });
  await mount();
  await expect.poll(sessionRequests).toEqual(["00000000-0000-4000-8000-000000000088"]);
});

test("listings outside the pilot do not hold back the one inside it", async ({ page }) => {
  const inside = "00000000-0000-4000-8000-000000000001";
  await page.evaluate(inside => {
    const { recordImpression } = window as unknown as { recordImpression: (publication: string) => void };
    for (let card = 10; card < 20; card++) recordImpression(`00000000-0000-4000-8000-0000000002${card}`);
    recordImpression(inside);
  }, inside);
  await expect.poll(() => page.evaluate(() => {
    const { calls } = window as unknown as { calls: Array<{ name: string; args: { p_publicacion_id: string } }> };
    return calls.filter(call => call.name === "registrar_evento_comportamiento").map(call => call.args.p_publicacion_id);
  })).toEqual([inside]);
  expect(await page.evaluate(() => (window as unknown as { authChecks: number }).authChecks)).toBe(1);
});

test("switching accounts discards the previous account's in-flight exposure", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { deferImpression: boolean; mountCard: () => void };
    w.deferImpression = true;
    w.mountCard();
  });
  await page.waitForFunction(() => typeof (window as unknown as { resolveImpression?: () => void }).resolveImpression === "function");
  await page.evaluate(() => {
    const w = window as unknown as { switchAccount: () => void; resolveImpression: () => void; deferImpression: boolean };
    w.switchAccount();
    w.deferImpression = false;
    w.resolveImpression();
  });
  expect(await page.evaluate(() => sessionStorage.getItem("vicino:behavior-session:v1"))).toBeNull();
  await page.getByText("Tarjeta", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const { calls } = window as unknown as { calls: Array<{ args?: { p_evento: string; p_sesion_id: string; p_exposicion_id: string | null; p_superficie: string } }> };
    const opening = calls.find(call => call.args?.p_evento === "listing_open")?.args;
    return opening && [opening.p_sesion_id, opening.p_exposicion_id, opening.p_superficie];
  })).toEqual(["00000000-0000-4000-8000-000000000087", null, "detalle"]);
});

test("visible impressions require continuous foreground exposure; remount deduplicates in session", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { mountCard: () => void }).mountCard());
  // La exposición pide un segundo seguido: se esconde lejos de él y se mira cuando ya habría pasado.
  await page.waitForTimeout(400);
  await page.evaluate(() => (window as unknown as { setForeground: (visible: boolean) => void }).setForeground(false));
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { calls: Array<{ name: string }> }).calls.filter(c => c.name === "registrar_evento_comportamiento").length)).toBe(0);
  await page.evaluate(() => (window as unknown as { setForeground: (visible: boolean) => void }).setForeground(true));
  await expect.poll(() => page.evaluate(() => (window as unknown as { unique: Set<string> }).unique.size)).toBe(1);
  await page.evaluate(() => (window as unknown as { mountCard: () => void }).mountCard());
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => (window as unknown as { unique: Set<string> }).unique.size)).toBe(1);
});

test("detail resume is not a navigation, while a second mount is a second opening", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { mountDetail: () => void }).mountDetail());
  await page.waitForTimeout(200);
  await page.evaluate(() => { const w = window as unknown as { setForeground: (v: boolean) => void }; w.setForeground(false); w.setForeground(true); });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as unknown as { calls: Array<{ name: string }> }).calls.filter(c => c.name === "registrar_evento_comportamiento").length)).toBe(1);
  await page.evaluate(() => (window as unknown as { mountDetail: () => void }).mountDetail());
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as unknown as { calls: Array<{ name: string }> }).calls.filter(c => c.name === "registrar_evento_comportamiento").length)).toBe(2);
});

test("click after eligibility waits for its own pending exposure acknowledgement", async ({ page }) => {
  await page.evaluate(() => { const w = window as unknown as { deferImpression: boolean; mountCard: () => void }; w.deferImpression = true; w.mountCard(); });
  await page.waitForFunction(() => typeof (window as unknown as { resolveImpression?: () => void }).resolveImpression === "function");
  await page.getByText("Tarjeta", { exact: true }).click();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as unknown as { calls: Array<{ name: string; args?: { p_evento: string } }> }).calls.filter(c => c.args?.p_evento === "listing_open").length)).toBe(0);
  await page.evaluate(() => (window as unknown as { resolveImpression: () => void }).resolveImpression());
  await expect.poll(() => page.evaluate(() => (window as unknown as { calls: Array<{ args?: { p_evento: string } }> }).calls.filter(c => c.args?.p_evento === "listing_open").length)).toBe(1);
  const linked = await page.evaluate(() => {
    const calls = (window as unknown as { calls: Array<{ args?: { p_evento: string; p_evento_id: string; p_exposicion_id: string } }> }).calls;
    return calls.find(c => c.args?.p_evento === "listing_open")?.args?.p_exposicion_id === calls.find(c => c.args?.p_evento === "explore_impression")?.args?.p_evento_id;
  });
  expect(linked).toBe(true);
});
