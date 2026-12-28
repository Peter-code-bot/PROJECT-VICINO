/** El mapa del inicio se pide con la pagina: el componente real, pintado en el servidor por partes
 * (primero la espera, luego el contenido, como lo manda Next), leido por Chrome y arrancado despues.
 * Se usa el React de desarrollo a proposito: es el que avisa si lo que pinto el guion no cuadra con
 * lo que React espera. El PNG es de prueba. Sin peticiones a produccion.
 * Uso: node node_modules/tsx/dist/cli.mjs scripts/test-mapa-temprano-browser.ts */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const web = path.resolve(__dirname, "../apps/web");
const req = createRequire(path.join(web, "package.json"));
const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
const { chromium, expect } = req("@playwright/test");

const CENTRO = { lat: 19.0431, lng: -98.1982 };
const mocks: Record<string, string> = {
  "next/link": "import React from 'react';export default function Link({href,children,prefetch,...props}){return <a href={href} {...props}>{children}</a>;}",
  "next-themes": "export const useTheme=()=>({resolvedTheme:typeof window==='undefined'?undefined:window.f.tema});",
  "@/components/home/zone-card": "import React from 'react';export function ZoneCard(){return <button>Tu ubicación</button>;}",
};
// La espera no lleva centro ni guion, igual que loading.tsx; el contenido llega despues, igual que page.tsx.
const comun = `import React,{Suspense,use} from 'react';import {LocationMapPreview} from './components/map/location-map-preview';
  function Contenido({datos}){if(datos)use(datos);return <LocationMapPreview initialPosition={${JSON.stringify(CENTRO)}} viewerScope='guest' conLaPagina/>;}
  function Pagina({datos}){return <main style={{padding:12}}><Suspense fallback={<LocationMapPreview viewerScope='guest'/>}><Contenido datos={datos}/></Suspense></main>;}`;

async function paquete(contents: string, plataforma: "browser" | "node"): Promise<string> {
  const salida = await esbuild.build({
    stdin: { resolveDir: web, loader: "tsx", contents }, bundle: true, write: false, platform: plataforma,
    format: plataforma === "node" ? "cjs" : "iife", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"development"', ...(plataforma === "browser" ? { "process.env": "{}" } : {}) },
    plugins: [{ name: "fronteras", setup(b: any) {
      b.onResolve({ filter: /.*/ }, (a: any) => Object.hasOwn(mocks, a.path) ? { path: a.path, namespace: "mock" } : undefined);
      b.onLoad({ filter: /.*/, namespace: "mock" }, (a: any) => ({ contents: mocks[a.path], loader: "tsx", resolveDir: web }));
    } }],
  });
  return salida.outputFiles[0].text;
}

async function main() {
  const modulo = { exports: {} as { html: Promise<string> } };
  const servidor = await paquete(`${comun}import {renderToPipeableStream} from 'react-dom/server';import {PassThrough} from 'node:stream';
    export const html=new Promise((ok,mal)=>{let texto='';const salida=new PassThrough();salida.on('data',d=>{texto+=d;}).on('end',()=>ok(texto));
      const {pipe}=renderToPipeableStream(<Pagina datos={new Promise(r=>setTimeout(r,30))}/>,{onShellReady(){pipe(salida);},onError:mal});});`, "node");
  vm.runInThisContext(`(function(module,exports,require){${servidor}\n})`)(modulo, modulo.exports, req);
  const html = await modulo.exports.html;
  assert.match(html, /<div hidden id="S:0">/, "la prueba necesita que el contenido llegue despues de la espera");
  assert.equal(html.split("/api/map-preview").length - 1, 1, "el guion va una vez: en el contenido, no en la espera");
  const cliente = await paquete(`${comun}import {hydrateRoot} from 'react-dom/client';window.arrancar=()=>hydrateRoot(document.getElementById('root'),<Pagina/>,{onRecoverableError:e=>window.f.errores.push(String(e))});`, "browser");

  // Antes del contenido: el tema ya puesto (como next-themes) y un proveedor de mapas que anota y contesta a voluntad.
  const cabeza = (tema: string, red: string) => `<script>Object.defineProperty(navigator,'connection',{value:{effectiveType:'${red}'}});window.f={tema:'${tema}',pedidos:[],errores:[],cambios:[],mayor:[],soltar:null,falla:false};
    new PerformanceObserver(l=>l.getEntries().forEach(e=>f.mayor.push(e.url))).observe({type:'largest-contentful-paint',buffered:true});
    document.documentElement.setAttribute('data-theme','${tema}');
    const png=new Promise(r=>{const c=document.createElement('canvas');c.width=1280;c.height=720;const x=c.getContext('2d');x.fillStyle='#8bd7f5';x.fillRect(0,0,1280,720);c.toBlob(r,'image/png')});
    window.fetch=(url,o)=>new Promise((ok,mal)=>{f.pedidos.push({url,cuerpo:o.body,antes:!window.arrancado});o.signal&&o.signal.addEventListener('abort',()=>mal(new DOMException('x','AbortError')));
      const contestar=async()=>ok(f.falla?new Response('no',{status:503}):new Response(await png,{headers:{'Content-Type':'image/png'}}));if(f.alMomento)contestar();else f.soltar=contestar;});
    console.error=(...a)=>f.errores.push(a.map(String).join(' '));</script>`;
  const vigilar = `<script>new MutationObserver(l=>l.forEach(m=>f.cambios.push(m.target.tagName+'.'+m.attributeName+'='+m.target.getAttribute(m.attributeName)))).observe(document.querySelector('#root img'),{attributes:true});</script>`;

  const navegador = await chromium.launch({ channel: "chrome", headless: true });
  let pasaron = 0;
  const pasa = (nombre: string) => { pasaron++; console.log(`PASS ${nombre}`); };
  try {
    const abrir = async (tema = "light", red = "4g") => {
      const pagina = await navegador.newPage({ viewport: { width: 375, height: 812 } });
      pagina.setDefaultTimeout(8000);
      await pagina.addInitScript("window.__name=(x)=>x;");
      await pagina.route("**/*", (ruta: any) => ruta.request().isNavigationRequest()
        ? ruta.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><style>[hidden]{display:none!important}.absolute{position:absolute}.relative{position:relative}.inset-0{inset:0}.block{display:block}.aspect-video{aspect-ratio:16/9}.w-full{width:100%}.h-auto{height:auto}</style><body>${cabeza(tema, red)}<div id="root">${html}</div>${vigilar}</body></html>` })
        : ruta.abort());
      await pagina.goto("https://mapa-temprano.invalid");
      await pagina.addScriptTag({ content: cliente });
      return pagina;
    };
    const f = (pagina: any) => pagina.evaluate(() => (window as any).f);
    const arrancar = (pagina: any) => pagina.evaluate(() => { (window as any).arrancado = true; (window as any).arrancar(); });
    const soltar = (pagina: any) => pagina.evaluate(() => (window as any).f.soltar());
    const pintada = (pagina: any) => expect.poll(() => pagina.locator("img").evaluate((i: HTMLImageElement) => !i.hidden && i.complete && i.naturalWidth)).toBe(1280);
    const espera = (pagina: any) => pagina.getByText("Cargando tu zona…");

    // 1) La imagen llega antes que la app.
    let p = await abrir();
    let estado = await f(p);
    assert.deepEqual(estado.pedidos, [{ url: "/api/map-preview", cuerpo: JSON.stringify({ center: { lat: 19.043, lng: -98.198 }, theme: "light" }), antes: true }]);
    await expect(espera(p)).toBeVisible();
    await soltar(p); await pintada(p); await expect(espera(p)).toBeHidden();
    const antes = await p.locator("img").getAttribute("src");
    await expect.poll(async () => (await f(p)).mayor.at(-1)).toBe(antes);
    const mayores = (await f(p)).mayor.length;
    pasa("el mapa se pide al leer la pagina y se ve sin que la app haya arrancado");
    await p.evaluate(() => {
      const f = (window as any).f, imagen = document.querySelector("#root img") as HTMLImageElement;
      f.cambios.length = 0; f.cuadros = 0; f.apagada = 0;
      const mirar = () => { f.cuadros++; if (!imagen.isConnected || imagen.hidden || !imagen.complete || !imagen.naturalWidth) f.apagada++; requestAnimationFrame(mirar); };
      requestAnimationFrame(mirar);
    });
    await arrancar(p);
    await expect.poll(async () => (await p.evaluate(() => (window as any).vicinoMapa))).toBe(null);
    await expect(espera(p)).toHaveCount(0); await pintada(p);
    await expect.poll(async () => (await f(p)).cuadros).toBeGreaterThan(20);
    estado = await f(p);
    assert.equal(estado.pedidos.length, 1, "la app pidio el mapa otra vez");
    assert.equal(estado.apagada, 0, "hubo cuadros sin mapa al arrancar la app");
    assert.equal(estado.mayor.length, mayores, "al arrancar la app, Chrome volvio a contar el mapa como recien pintado (LCP)");
    assert.equal(await p.locator("img").getAttribute("src"), antes);
    assert.deepEqual(estado.cambios.filter((c: string) => c === "IMG.hidden=" || c === "IMG.src=null"), [], "el mapa se apago al arrancar la app");
    assert.deepEqual(estado.errores, []);
    pasa("la app toma esa misma imagen: una sola peticion, sin parpadeo y sin avisos de React");
    await p.close();

    // 2) La app arranca primero.
    p = await abrir("dark"); await arrancar(p);
    await expect.poll(async () => (await p.evaluate(() => (window as any).vicinoMapa))).toBe(null);
    await expect(espera(p)).toBeVisible(); assert.equal((await f(p)).pedidos.length, 1);
    await soltar(p); await pintada(p); await expect(espera(p)).toHaveCount(0);
    estado = await f(p); assert.equal(estado.pedidos.length, 1); assert.deepEqual(estado.errores, []);
    assert.equal(JSON.parse(estado.pedidos[0].cuerpo).theme, "dark");
    pasa("si la app arranca antes, espera la peticion que ya iba en camino");

    // 3) Cambiar de zona despues pide la nueva y no deja la anterior a la vista.
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("vicino_location_updated", { detail: { lat: 20.5, lng: -99.1 } })));
    await expect(espera(p)).toBeVisible(); await expect(p.locator("img")).toBeHidden();
    await soltar(p); await pintada(p);
    estado = await f(p); assert.equal(estado.pedidos.length, 2); assert.deepEqual(JSON.parse(estado.pedidos[1].cuerpo).center, { lat: 20.5, lng: -99.1 });
    pasa("cambiar de zona pide el mapa nuevo como siempre");
    await p.close();

    // 4) Si falla, el aviso y el boton de siempre.
    p = await abrir(); await p.evaluate(() => { (window as any).f.falla = true; }); await soltar(p);
    await expect(espera(p)).toBeVisible(); await arrancar(p);
    await expect(p.getByText("Vista previa no disponible")).toBeVisible();
    assert.equal((await f(p)).pedidos.length, 1, "reintento solo tras el fallo");
    await p.evaluate(() => { (window as any).f.falla = false; }); await p.getByRole("button", { name: "Reintentar" }).click();
    await soltar(p); await pintada(p); assert.equal((await f(p)).pedidos.length, 2); assert.deepEqual((await f(p)).errores, []);
    pasa("si falla, sale el aviso con Reintentar y no se repite sola");
    await p.close();

    // 5) El tema que vio la pagina no es el de la app: gana la app.
    p = await abrir("light"); await p.evaluate(() => { (window as any).f.tema = "dark"; }); await soltar(p); await pintada(p);
    await arrancar(p); await expect(p.locator("img")).toBeHidden(); await expect(espera(p)).toBeVisible();
    await soltar(p); await pintada(p);
    estado = await f(p); assert.equal(estado.pedidos.length, 2); assert.equal(JSON.parse(estado.pedidos[1].cuerpo).theme, "dark");
    pasa("si la app iba a pedir otra imagen, se quita la adelantada y se pide la correcta");
    await p.close();

    // 6) Con una red muy lenta la app baja primero y pide el mapa al arrancar.
    p = await abrir("light", "2g"); assert.equal((await f(p)).pedidos.length, 0); await expect(espera(p)).toBeVisible();
    await arrancar(p); await expect.poll(async () => (await f(p)).pedidos.length).toBe(1);
    await soltar(p); await pintada(p); await expect(espera(p)).toHaveCount(0);
    estado = await f(p); assert.equal(estado.pedidos.length, 1); assert.equal(estado.pedidos[0].antes, false); assert.deepEqual(estado.errores, []);
    pasa("con una red muy lenta no se adelanta: la app lo pide al arrancar, como siempre");
    await p.close();

    console.log(`Mapa temprano: ${pasaron}/${pasaron} PASS; proveedor sintetico`);
  } finally { await navegador.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
