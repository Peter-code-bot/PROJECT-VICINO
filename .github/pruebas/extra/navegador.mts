/** Monta el formulario de publicar de verdad en Chrome y mide el selector de categorías. Sale con 1 para enseñar la salida. */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const raiz = process.cwd();
const web = path.join(raiz, "apps/web");
const req = createRequire(path.join(web, "package.json"));
const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
const { chromium } = req("@playwright/test");

const mocks: Record<string, string> = {
  "next/navigation": `export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>'/vender';export const useRouter=()=>({push(){},replace(){},back(){},refresh(){}});`,
  "next/link": `import React from 'react';export default function Link({href,children,prefetch,...p}){return <a href={href} {...p}>{children}</a>}`,
  "next/image": `import React from 'react';export default function Image({fill,priority,sizes,...p}){return <img {...p}/>}`,
  "next/dynamic": `export default function dynamic(){return ()=>null}`,
  "./actions": `export const createProduct=async()=>undefined;export const updateProductFull=async()=>undefined;`,
  "@/lib/supabase/client": `export const createClient=()=>({storage:{from(){return {}}}});`,
  "@/lib/haptics": `export const hapticMedium=async()=>{}`,
  "@sentry/nextjs": `export const captureException=()=>{};export const captureMessage=()=>{}`,
  "@/lib/observability/reportar": `export const reportarError=()=>{};export const reportarMensaje=()=>{}`,
  sonner: `export const toast={error(){},success(){}}`,
  "@/components/ui/boton-regresar": `export const BotonRegresar=()=>null`,
};
const fronteras = {
  name: "fronteras",
  setup(b: any) {
    b.onResolve({ filter: /.*/ }, (a: any) => (Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined));
    b.onLoad({ filter: /.*/, namespace: "mock" }, (a: any) => ({ contents: mocks[a.path], loader: "tsx", resolveDir: web }));
  },
};
const comun = { bundle: true, write: false, minify: true, platform: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" } };

const formulario = await esbuild.build({
  ...comun, jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"), plugins: [fronteras],
  stdin: {
    resolveDir: web, loader: "tsx", contents: `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {ProductForm} from './app/(marketplace)/vender/product-form';
function Banco(){const [f,setF]=useState({n:0});window.montar=(p)=>setF(x=>({...p,n:x.n+1}));
 return f.n?<ProductForm key={f.n} userId={f.userId??('u'+f.n)} mode={f.mode??'create'} decimalesAproximada={2} initialValues={f.initial}/>:null;}
createRoot(document.getElementById('root')).render(<Banco/>);`,
  },
});
const tablas: Record<string, string> = {};
for (const [nombre, archivo] of [["pr", "packages/shared/src/constants/categories.ts"], ["antes", ".github/pruebas/extra/base/constants/categories.ts"]] as const) {
  const r = await esbuild.build({ ...comun, entryPoints: [path.join(raiz, archivo)], globalName: "tabla" });
  tablas[nombre] = r.outputFiles[0].text;
}
const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
const hoja = path.join(web, "app/globals.css");
const { css } = await postcss([req("@tailwindcss/postcss")({ base: web })]).process(readFileSync(hoja, "utf8"), { from: hoja });

const servidor = createServer((r, s) => {
  if (r.url === "/f.js") { s.setHeader("Content-Type", "text/javascript"); s.end(formulario.outputFiles[0].text); return; }
  if (r.url === "/f.css") { s.setHeader("Content-Type", "text/css"); s.end(css); return; }
  s.setHeader("Content-Type", "text/html; charset=utf-8");
  s.end(r.url === "/vacia" ? "<!doctype html><body>" : `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/f.css"><body><main id="root"></main><script src="/f.js"></script>`);
});
await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
const origen = `http://127.0.0.1:${(servidor.address() as any).port}`;
const navegador = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await navegador.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page.on("pageerror", (e: any) => console.log("ERROR DE PÁGINA", String(e).slice(0, 300)));
  await page.goto(origen);
  const montar = async (p: object) => { await page.evaluate((x: any) => (window as any).montar(x), p); await page.waitForSelector("#titulo"); };
  const abrir = () => page.locator("#categorias > button").click();
  const opciones = () => page.locator("#categorias .overflow-y-auto button span.block.text-sm").allTextContents() as Promise<string[]>;
  /** Lo que de verdad se ve en la caja, sin deslizar. */
  const aLaVista = () => page.evaluate(() => {
    const caja = document.querySelector("#categorias .overflow-y-auto")!, c = caja.getBoundingClientRect();
    return [...caja.querySelectorAll("button")].filter((b) => { const r = b.getBoundingClientRect(); return r.top >= c.top - 1 && r.bottom <= c.bottom + 1; }).map((b) => b.querySelector("span")!.textContent);
  });

  console.log("== 1. Escribir el título y abrir");
  for (const titulo of ["iPhone 13 Pro Max", "Juego de sala", "Bolsa para dama color café", "Comedor de madera", "Cama individual", "Vacante de cajera"]) {
    await montar({});
    await page.locator("#titulo").click(); await page.keyboard.type(titulo);
    await abrir();
    console.log(`${titulo} | se ven: ${(await aLaVista()).join(" · ")} | total ${(await opciones()).length}`);
  }
  console.log("posición de Empleos con «Vacante de cajera»:", (await opciones()).indexOf("Empleos") + 1);

  console.log("== 2. Cambiar el título con la lista abierta y deslizada");
  await montar({});
  await abrir();
  const caja = page.locator("#categorias .overflow-y-auto");
  await caja.evaluate((e: Element) => { e.scrollTop = 500; });
  console.log("antes:", (await aLaVista()).join(" · "));
  await page.locator("#titulo").click();
  let anterior = await aLaVista();
  for (const letra of "Tenis Nike rosa") {
    await page.keyboard.type(letra);
    const ahora = await aLaVista();
    if (ahora.join() !== anterior.join()) console.log(`tras «${await page.locator("#titulo").inputValue()}»: ${ahora.join(" · ")} (scroll ${await caja.evaluate((e: Element) => Math.round(e.scrollTop))})`);
    anterior = ahora;
  }
  const geo = await page.evaluate(() => { const t = document.querySelector("#titulo")!.getBoundingClientRect(), l = document.querySelector("#categorias .overflow-y-auto")!.getBoundingClientRect(); return { titulo: Math.round(t.top), lista: Math.round(l.top), fin: Math.round(l.bottom) }; });
  console.log("en pantalla de 844 de alto, el título queda en y y la lista en:", JSON.stringify(geo));

  console.log("== 3. Borrador recuperado");
  await montar({ userId: "borrador" });
  await page.locator("#titulo").click(); await page.keyboard.type("Pastel de chocolate"); await page.waitForTimeout(1200);
  await montar({ userId: "borrador" });
  await page.waitForTimeout(200);
  console.log("título repuesto:", await page.locator("#titulo").inputValue());
  await abrir(); console.log("se ven:", (await aLaVista()).join(" · "));

  console.log("== 4. Edición");
  await montar({ mode: "edit", initial: { id: "p", titulo: "Mesa de madera", descripcion: "", precio: 10, tipo: "producto", categories: [{ slug: "muebles", is_primary: true }], tipo_entrega: "acordar_chat", galeria_imagenes: [] } });
  await abrir(); console.log("se ven:", (await aLaVista()).join(" · "));

  console.log("== 5. Tiempo por tecla con el procesador frenado 6 veces");
  const cdp = await page.context().newCDPSession(page);
  const largo = "Hermosa carcacha equipada, impecable, papeles vigentes, factura endosada, tenencia pagada, placas Puebla, verificada".slice(0, 120);
  const erratas = "Refrijeradror samsumg duplez despachadror sinoxidable inberter funsiona perfeptamente aprobeche ultimoz dias remate".slice(0, 120);
  for (const [nombre, titulo] of [["sin título", ""], ["corto", "iPhone 13 Pro Max"], ["medio", "Comedor de madera 6 sillas color café"], ["largo", largo], ["largo con erratas", erratas]] as const) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await montar({});
    await page.locator("#titulo").fill(titulo);
    await abrir(); await abrir(); // se abre y se cierra: el título ya quedó leído
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const medir = (selector: string, base: string) => page.evaluate(async ({ selector, base }: any) => {
      const campo = document.querySelector(selector) as HTMLInputElement;
      const poner = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const tiempos: number[] = [];
      for (let i = 0; i < 14; i++) {
        const t = performance.now();
        poner.call(campo, base + "abcdefghijklmno".slice(0, i % 2 ? 1 : 2));
        campo.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise<void>((ok) => { const c = new MessageChannel(); c.port1.onmessage = () => ok(); c.port2.postMessage(0); });
        tiempos.push(performance.now() - t);
      }
      const orden = [...tiempos].sort((a, b) => a - b);
      return { primera: Math.round(tiempos[0]), mediana: Math.round(orden[7]), peor: Math.round(orden[13]) };
    }, { selector, base });
    const cerrada = await medir("#color", "");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await abrir();
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const abierta = await medir("#titulo", titulo.slice(0, 110));
    console.log(`${nombre}: escribir en Color con la lista cerrada ${JSON.stringify(cerrada)} · escribir en Título con la lista abierta ${JSON.stringify(abierta)}`);
  }

  console.log("== 6. Cargar la tabla con el procesador frenado 6 veces (página nueva cada vez)");
  for (const nombre of ["antes", "pr", "antes", "pr"]) {
    const t: number[] = [];
    for (let i = 0; i < 7; i++) {
      const p = await navegador.newPage(); await p.goto(origen + "/vacia");
      const c = await p.context().newCDPSession(p); await c.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      t.push(await p.evaluate((codigo: string) => { const a = performance.now(); (0, eval)(codigo); return performance.now() - a; }, tablas[nombre]));
      await p.close();
    }
    t.sort((a, b) => a - b);
    console.log(`${nombre}: mediana ${t[3].toFixed(1)} ms, peor ${t[6].toFixed(1)} ms, ${(tablas[nombre].length / 1024).toFixed(1)} KB minificado`);
  }
} finally { await navegador.close(); servidor.close(); }
process.exit(1);
