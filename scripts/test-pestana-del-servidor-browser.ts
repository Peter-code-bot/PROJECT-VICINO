/** Al abrir directo una pestaña de Inicio se ve lo que pinto el servidor mientras baja su codigo. Aqui, en Chrome y
 * con el componente real, que la persona no note el cambio: lo que ya movio, lo que tenia enfocado y lo que leia
 * siguen igual, y si el codigo no llega nada se borra. El muro es inventado. Sin peticiones a produccion.
 * Uso: node node_modules/tsx/dist/cli.mjs scripts/test-pestana-del-servidor-browser.ts */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const web = path.resolve(__dirname, "../apps/web");
const req = createRequire(path.join(web, "package.json"));
const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
const { chromium, expect } = req("@playwright/test");

const mocks: Record<string, string> = {
  "@/lib/observability/reportar": "export const reportarError=()=>{};",
};
const comun = `import React,{Suspense,lazy,useEffect,useState} from 'react';import {Toaster} from 'sonner';
  import {bajarPestana,PestanaDelServidor} from './components/home/pestana-diferida';
  export function Muro(){const [n,setN]=useState(0);useEffect(()=>{f.viva=true;},[]);return <section>
    <div className='carril'>{Array.from({length:20},(_,i)=><a key={i} className='tienda' href={'#t'+i}>Tienda {i}</a>)}</div>
    <button onClick={()=>setN(n+1)}>Me gusta {n}</button>{Array.from({length:30},(_,i)=><p key={i}>Publicación {i}</p>)}</section>;}
  const bajar=bajarPestana(()=>globalThis.bajar?.()??Promise.resolve(Muro));
  const Pestana=lazy(()=>bajar().then(pieza=>({default:pieza})));
  export const app=<><PestanaDelServidor bajar={bajar}><Suspense fallback={<p>esqueleto</p>}><Pestana/></Suspense></PestanaDelServidor><Toaster/></>;`;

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

const ESTILO = "body{margin:0}.carril{display:flex;overflow-x:auto}.tienda{flex:0 0 90px}p{height:60px;margin:0}";
/** Lo que se mira desde fuera. `falto`: si en algun momento no hubo muro. */
const VIGIA = `window.f={viva:false,falto:false,errores:[]};console.error=(...a)=>f.errores.push(a.map(String).join(' '));
  new MutationObserver(()=>{if(!document.querySelector('section'))f.falto=true;}).observe(document.getElementById('root'),{childList:true,subtree:true});`;

async function main() {
  const modulo = { exports: {} as { html: Promise<string> } };
  const servidor = await paquete(`${comun}import {renderToPipeableStream} from 'react-dom/server';import {PassThrough} from 'node:stream';
    export const html=new Promise((ok,mal)=>{let texto='';const salida=new PassThrough();salida.on('data',d=>{texto+=d;}).on('end',()=>ok(texto));
      const {pipe}=renderToPipeableStream(app,{onAllReady(){pipe(salida);},onError:mal});});`, "node");
  vm.runInThisContext(`(function(module,exports,require){${servidor}\n})`)(modulo, modulo.exports, req);
  const html = await modulo.exports.html;
  const cliente = await paquete(`${comun}import {hydrateRoot} from 'react-dom/client';
    window.bajar=()=>new Promise((ok,mal)=>{f.llega=()=>ok(Muro);f.falla=()=>mal(new Error('ChunkLoadError'));});
    hydrateRoot(document.getElementById('root'),app,{onRecoverableError:e=>f.errores.push(String(e))});`, "browser");

  const navegador = await chromium.launch({ channel: "chrome", headless: true });
  let pasaron = 0;
  const pasa = (nombre: string) => { pasaron++; console.log(`PASS ${nombre}`); };
  try {
    /** La pagina abierta en la pestaña, con React ya puesto y el codigo del muro todavia en camino. */
    const abrir = async (antesDeReact: () => void = () => {}) => {
      const contexto = await navegador.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
      const pagina = await contexto.newPage();
      pagina.setDefaultTimeout(8000);
      await pagina.addInitScript("window.__name=(x)=>x;");
      await pagina.route("**/*", (ruta: any) => ruta.request().isNavigationRequest()
        ? ruta.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${ESTILO}</style><body><div id="root">${html}</div><script>${VIGIA}</script></body></html>` })
        : ruta.abort());
      await pagina.goto("https://pestana-del-servidor.invalid");
      await pagina.evaluate(antesDeReact);
      await pagina.addScriptTag({ content: cliente });
      await pagina.waitForFunction("f.llega");
      return pagina;
    };
    const decir = (pagina: any, que: "llega" | "falla") => pagina.evaluate(`f.${que}()`);
    const viva = (pagina: any) => pagina.evaluate("f.viva");
    const sigueIgual = async (pagina: any) => {
      assert.equal(await pagina.evaluate("f.falto"), false, "en algun momento no hubo nada pintado");
      assert.deepEqual(await pagina.evaluate("f.errores"), []);
    };

    // 1) El codigo llega: nada de lo que ya hizo la persona se pierde.
    let p = await abrir(() => {
      document.querySelector(".carril")!.scrollLeft = 600;
      document.querySelectorAll<HTMLElement>(".tienda")[9]!.focus({ preventScroll: true });
      window.scrollTo(0, 700);
    });
    const comoVa = () => p.evaluate(() => [document.querySelector(".carril")!.scrollLeft, document.activeElement!.getAttribute("href"), window.scrollY]);
    assert.deepEqual([await comoVa(), await viva(p)], [[600, "#t9", 700], false]);
    await decir(p, "llega");
    await expect.poll(() => viva(p)).toBe(true);
    assert.deepEqual(await comoVa(), [600, "#t9", 700]);
    await p.getByRole("button", { name: "Me gusta 0" }).click();
    await expect(p.getByRole("button", { name: "Me gusta 1" })).toBeVisible();
    await sigueIgual(p);
    pasa("al llegar su codigo ya responde, y el carril, el foco y la lectura siguen donde estaban");
    await p.close();

    // 2) No llega: lo que se lee se queda, y se puede terminar sin recargar.
    p = await abrir(() => window.scrollTo(0, 700));
    await decir(p, "falla");
    const reintentar = p.getByRole("button", { name: "Reintentar" });
    await expect(reintentar).toBeVisible();
    await expect(p.getByText("Publicación 12", { exact: true })).toBeVisible();
    assert.deepEqual([await p.evaluate("scrollY"), await viva(p)], [700, false]);
    await reintentar.click();
    await decir(p, "llega");
    await expect.poll(() => viva(p)).toBe(true);
    await expect(reintentar).toHaveCount(0);
    assert.equal(await p.evaluate("scrollY"), 700);
    await sigueIgual(p);
    pasa("si no llega no se borra nada, y «Reintentar» la termina");
    await p.close();

    // 3) Llega con un dedo en la pantalla.
    p = await abrir();
    const dedo = await p.context().newCDPSession(p);
    await dedo.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 100, y: 300 }] });
    await decir(p, "llega");
    await p.waitForTimeout(400);
    assert.equal(await viva(p), false, "se quito lo que la persona estaba tocando");
    await dedo.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => viva(p)).toBe(true);
    await sigueIgual(p);
    pasa("con un dedo en la pantalla espera a que se levante");
    await p.close();

    console.log(`Pestaña del servidor: ${pasaron}/${pasaron} PASS; muro sintetico`);
  } finally { await navegador.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
