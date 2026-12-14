// @ts-nocheck  (plain JS inside a .ts file: tsx strips it, nothing type-checks it)
/** The shell of a chat opened as another account (ChatDeOtraCuenta), in Chrome.
 * Real code: ChatDeOtraCuenta, HojaCambiarParaActuar (the sheet the shell imports),
 * abrirChatDeOtraCuenta, the vault (localStorage), the hint (sessionStorage),
 * useCuentas, not-found.tsx, loading.tsx and Button.
 * The page is rendered with renderToString and then hydrated with hydrateRoot.
 * Doubles: ChatWindow (records its mounts, its props and the provider value),
 * the per-account clients (from, realtime.setAuth), the keychain, cargarChat,
 * accionesDeOtraCuenta, getSession, the router, cambiarACuenta, the push
 * registration and sonner (the sheet uses the last three). Tokens are synthetic and every
 * request is aborted and recorded: none is made.
 *
 * What it pins (Task 15): the stable provider value (one identity across every
 * render, actions built once), the exit order (ChatWindow unmounts, then the
 * client is released, then getSession), the frozen round while the chat is open,
 * the hydration guard of the probe effect, R30 (setAuth() once and without an
 * argument, before ChatWindow mounts) and D15 (medirNavegacion false).
 *
 * HOW TO RUN (by hand, not in CI). From the repository root:
 *   pnpm exec tsx scripts/test-chat-de-otra-cuenta-browser.ts
 * Needs:
 *   - installed Chrome (Playwright channel "chrome"). To use another binary, for
 *     example the headless shell of this laptop, set VICINO_BROWSER_EXECUTABLE:
 *     C:/Users/pc/AppData/Local/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-win64/chrome-headless-shell.exe
 *   - a Next build of apps/web (apps/web/.next/static): the real Inter and Outfit
 *     faces come from it (scripts/lib/venta-chat-test-fonts.mjs).
 * Screenshots go to the OS temp folder (vicino-chat-de-otra-cuenta-browser).
 *
 * WHAT IT DEPENDS ON. This check bundles real sources from strings that tsc does
 * not check. Whoever changes any of these must run it:
 *   - app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx: props chatId and
 *     activa; what it passes to ChatWindow (currentUserId, medirNavegacion,
 *     readinessToken, initialSaleConfirmations, chatId); the texts «Abriendo la
 *     conversación», «Esa cuenta ya no está en este teléfono.», «Volver a Chats»,
 *     «Reintentar»;
 *   - components/chat/cuenta-del-chat.tsx: useCuentaDelChat() and the fields of
 *     the value (userId, nombre, foto, esOtraCuenta, supabase, leer, acciones,
 *     pedirCambio);
 *   - lib/chat/sondear-cuenta (abrirChatDeOtraCuenta, rondaDelCascaron),
 *     lib/chat/pista-de-cuenta and lib/cuentas/boveda (guardarCuenta, actualizarTokens, quitarCuenta);
 *   - lib/cuentas/llavero: SesionDeCuentaNoDisponible and its motivos;
 *   - components/chat/hoja-cambiar-para-actuar.tsx (the real sheet is bundled);
 *   - the module paths it replaces by string: next/navigation, next/link,
 *     ./chat-window, @/lib/cuentas/puertos (clienteDeCuenta, soltarClienteDeCuenta,
 *     llaveroDelTelefono, reportarCuentas, puertoCambioReal), @/lib/cuentas/cambio
 *     (nombreVisible, cambiarACuenta), @/lib/push/registro, sonner,
 *     @/lib/chat/cargar-chat, @/lib/chat/acciones-de-otra-cuenta,
 *     @/lib/supabase/client and @/lib/auth/con-tope (conTope, TOPE_ACCION_MS,
 *     MOTIVO_TOPE, esTope).
 *
 * MUTATIONS. Six edits of chat-de-otra-cuenta.tsx must make it fail (each one, applied
 * alone to the file on disk and reverted after the run, was killed at HEAD):
 *   M1  const valor = useMemo<CuentaDelChat>(...) becomes a plain call that is
 *       evaluated on every render. Killed by «one provider value identity across
 *       every render».
 *   M2  const acciones = useMemo(() => accionesDeOtraCuenta({...}), [userId, nombre,
 *       supabase]) becomes the bare call, rebuilt on every render. Same assertion.
 *   M3  const saliendo = salida?.estado === "comprobando" ? salida.userId : null
 *       becomes ... ? (soltarClienteDeCuenta(salida.userId), salida.userId) : null
 *       (the client is released during render, with ChatWindow still painted).
 *       Killed by «ChatWindow unmounts before the client is released».
 *   M4  const abiertaEn = vuelta !== null && vuelta.resultado.estado === "abierto" ?
 *       vuelta.ronda : null becomes const abiertaEn: string | null = null (the
 *       round is not frozen while the chat is open). Killed by «one provider value
 *       identity across every render».
 *   M5  the probe effect loses its «if (!montado) return;» hydration guard. Killed
 *       by «found by probing (no hint)».
 *   M6  the medirNavegacion={false} line passed to ChatWindow is deleted (navigation
 *       measured in another account's chat). Killed by the props deepEqual, where
 *       medir must be false.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";

const lanzarChrome = (chromium) => process.env.VICINO_BROWSER_EXECUTABLE
  ? chromium.launch({ executablePath: process.env.VICINO_BROWSER_EXECUTABLE, headless: true })
  : chromium.launch({ channel: "chrome", headless: true });

async function main() {

  const root = fileURLToPath(new URL("..", import.meta.url));
  const web = path.join(root, "apps/web");
  const req = createRequire(path.join(web, "package.json"));
  const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
  const { chromium, expect } = req("@playwright/test");
  const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
  const { loadChatTestFonts } = await import(pathToFileURL(path.join(root, "scripts/lib/venta-chat-test-fonts.mjs")).href);
  const shots = path.join(os.tmpdir(), "vicino-chat-de-otra-cuenta-browser");
  await mkdir(shots, { recursive: true });

  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const CHAT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const cuenta = (userId, nombre, ultimoUso) => ({ userId, email: userId.slice(0, 4) + "@prueba.invalid", nombre, username: null, foto: null, accessToken: "synthetic-access-" + userId.slice(0, 4), refreshToken: "synthetic-refresh-" + userId.slice(0, 4), ultimoUso });
  const VAULT_AB = [cuenta(A, "Pedro Prueba", 3), cuenta(B, "Tacos Lupe", 2)];
  const VAULT_ABC = [...VAULT_AB, cuenta(C, "Ropa Mía", 1)];
  const YA_NO_ESTA = "Esa cuenta ya no está en este teléfono.";

  const mocks = {
    "next/navigation": "const router={refresh:()=>{window.t15.events.push('refresh');},push:()=>{}};export const useRouter=()=>router;",
    "next/link": "import React from 'react';export default function Link({href,children,...p}){return React.createElement('a',{href,...p},children);}",
    "./chat-window": `import React,{useEffect} from 'react';import {useCuentaDelChat} from './components/chat/cuenta-del-chat';
      export function ChatWindow(props){const f=window.t15;const valor=useCuentaDelChat();
        f.renders.push({currentUserId:props.currentUserId,medir:props.medirNavegacion,ready:props.readinessToken,hasReady:'readinessToken' in props,sales:props.initialSaleConfirmations,chatId:props.chatId,valor});
        useEffect(()=>{f.events.push('mount:'+props.currentUserId);return()=>{f.events.push('unmount:'+props.currentUserId);};},[]);
        return React.createElement('div',{'data-testid':'chat-b',className:'p-4'},'Chat como '+(valor?valor.nombre:'?'));}`,
    "@/lib/cuentas/puertos": `const t=()=>window.t15;
      export function clienteDeCuenta(userId){const f=t();f.events.push('cliente:'+userId);let c=f.clientes.get(userId);if(!c){c=f.crearCliente(userId);f.clientes.set(userId,c);}return c;}
      export function soltarClienteDeCuenta(userId){const f=t();f.events.push('soltar:'+userId);f.clientes.delete(userId);}
      export function llaveroDelTelefono(){return {token:async(userId)=>{const f=t();f.events.push('token:'+userId);return f.token(userId);}};}
      export function reportarCuentas(paso){t().events.push('reportar:'+paso);}
      export function puertoCambioReal(){return {marca:'puerto-real'};}`,
    // The sheet of «Cambia a <cuenta> para hacer esto» (Task 16) is real now; these are its imports.
    "@/lib/cuentas/cambio": "export function nombreVisible(c){return c.nombre.trim()||(c.username?'@'+c.username:c.email);} export async function cambiarACuenta(){return {ok:true};}",
    "@/lib/push/registro": "export const pedirRegistroPush=()=>{};",
    sonner: "export const toast=Object.assign(()=>{},{error(){},success(){},info(){},warning(){},message(){},dismiss(){}});export const Toaster=()=>null;",
    "@/lib/chat/cargar-chat": "export async function cargarChat(ctx,{chatId}){const f=window.t15;f.events.push('cargar:'+ctx.userId);return f.cargar(ctx.userId,chatId,ctx.supabase);}",
    "@/lib/chat/acciones-de-otra-cuenta": "export function accionesDeOtraCuenta(o){window.t15.events.push('acciones:'+o.userId);return {enviar:async()=>({success:true}),anteriores:async()=>({items:[],nextCursor:null}),ocultar:async()=>({}),leer:async()=>true};}",
    "@/lib/supabase/client": "const c={auth:{getSession:async()=>{window.t15.events.push('getSession');return {data:{session:window.t15.session}};}}};export const createClient=()=>c;",
    "@/lib/auth/con-tope": "export const TOPE_ACCION_MS=20000;export const MOTIVO_TOPE='tope';export const esTope=(e)=>e instanceof Error&&e.message==='tope';export const conTope=(p)=>p;",
  };

  const entry = `import React from 'react';import {hydrateRoot} from 'react-dom/client';import {renderToString} from 'react-dom/server';
    import {ChatDeOtraCuenta} from './app/(marketplace)/chat/[id]/chat-de-otra-cuenta';
    import * as boveda from './lib/cuentas/boveda';
    import {SesionDeCuentaNoDisponible} from './lib/cuentas/llavero';
    const f=window.t15;f.boveda=boveda;
    f.crearCliente=(userId)=>{const cfg=f.cfg[userId]||{};
      const realtime={accessTokenValue:null,setAuth:async(...args)=>{f.events.push('setAuth:'+userId+(args.length?':con-argumento':''));realtime.accessTokenValue=cfg.realtimeToken??null;}};
      const q={select(){return q;},eq(){return q;},maybeSingle:async()=>{f.events.push('participa:'+userId);const p=cfg.participa??'no';
        if(p==='error')return {data:null,error:{message:'synthetic'},status:0};return {data:p==='participa'?{id:f.chatId}:null,error:null};}};
      return {from(){return q;},realtime,marca:userId};};
    f.cargar=async(userId)=>{const cfg=f.cfg[userId]||{};const r=(cfg.cargar||[]).length?cfg.cargar.shift():cfg.cargarSiempre;
      if(r==='ok')return {estado:'ok',datos:{chatId:f.chatId,currentUserId:'ignored',initialMessages:[]}};
      if(r==='error')return {estado:'error',motivo:'chat'};return {estado:'no_encontrado'};};
    f.token=async(userId)=>{const e=(f.cfg[userId]||{}).token;if(!e||e==='ok')return 'synthetic-token';throw new SesionDeCuentaNoDisponible(e);};
    const app=<main><div className="flex flex-col overflow-hidden h-dvh md:h-[calc(100dvh-3.5rem)]"><ChatDeOtraCuenta chatId={f.chatId} activa={f.activa}/></div></main>;
    const root=document.getElementById('root');
    root.innerHTML=renderToString(app);
    f.serverHtmlHasSkeleton=root.innerHTML.includes('Abriendo la conversación');
    hydrateRoot(root,app,{onRecoverableError:(e)=>f.recoverable.push(String(e&&e.message||e))});`;

  const result = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, platform: "browser", format: "iife", write: false, jsx: "automatic",
    outfile: path.join(shots, "t15.js"),
    tsconfig: path.join(web, "tsconfig.json"),
    banner: { js: "globalThis.process=globalThis.process||{env:{}};" },
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED": '"false"',
      "process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA": '"1"',
    },
    logLevel: "error",
    plugins: [{ name: "boundaries", setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "mock" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: mocks[args.path], loader: "js", resolveDir: web }));
    } }],
  });
  const js = result.outputFiles.find((file) => file.path.endsWith(".js")).text;
  const bundleCss = result.outputFiles.filter((file) => file.path.endsWith(".css")).map((file) => file.text).join("\n");
  const cssPath = path.join(web, "app/globals.css");
  const source = (await readFile(cssPath, "utf8")).replace('@import "tailwindcss";', [
    '@import "tailwindcss" source(none);',
    '@source "./(marketplace)/chat/**/*.tsx";',
    '@source "./not-found.tsx";',
    '@source "../components/ui/button.tsx";',
    '@source "../components/shared/loading-skeletons.tsx";',
  ].join("\n"));
  const globalCss = (await postcss([req("@tailwindcss/postcss")({ base: web })]).process(source, { from: cssPath })).css;
  const fonts = await loadChatTestFonts(web);

  const browser = await lanzarChrome(chromium);
  let passed = 0;
  async function scenario(name, { vault = VAULT_AB, cfg = {}, pista = null, session = null, viewport = { width: 1280, height: 800 }, theme = "light" }, body) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [], network = [], consoleErrors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleErrors.push(m.text()); });
    await page.route("**/*", async (route) => {
      if (route.request().isNavigationRequest()) await route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:var(--bg);color:var(--fg)"><div id="root"></div></body></html>' });
      else { network.push(route.request().url()); await route.abort(); }
    });
    await page.goto("https://t15.invalid/chat/" + CHAT);
    await page.evaluate(({ vault, cfg, pista, session, theme, A, CHAT }) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      localStorage.setItem("vicino_cuentas_v1", JSON.stringify(vault));
      if (pista) sessionStorage.setItem("vicino_chat_cuenta:" + CHAT, pista);
      window.t15 = { activa: A, chatId: CHAT, cfg, session, events: [], renders: [], recoverable: [], clientes: new Map() };
    }, { vault, cfg, pista, session, theme, A, CHAT });
    await page.addStyleTag({ content: globalCss + "\n" + bundleCss + "\n" + fonts.css });
    await page.addScriptTag({ content: js });
    await page.evaluate(async (families) => { await Promise.all(families.map((family) => document.fonts.load('16px "' + family + '"'))); await document.fonts.ready; }, fonts.families);
    const state = () => page.evaluate(() => {
      const f = window.t15;
      const valores = [...new Set(f.renders.map((r) => r.valor))];
      const v = f.renders[0]?.valor;
      return {
        events: [...f.events], recoverable: [...f.recoverable], serverHtmlHasSkeleton: f.serverHtmlHasSkeleton,
        renders: f.renders.length, valores: valores.length,
        props: f.renders.map((r) => ({ currentUserId: r.currentUserId, medir: r.medir, ready: r.ready, hasReady: r.hasReady, sales: r.sales, chatId: r.chatId })),
        valor: v ? { userId: v.userId, nombre: v.nombre, foto: v.foto, esOtraCuenta: v.esOtraCuenta, clienteEsElDelRegistro: v.supabase === f.clientes.get(v.userId), clienteDe: v.supabase?.marca, leerEsElDeAcciones: v.leer === v.acciones.leer, pedirCambio: typeof v.pedirCambio } : null,
      };
    });
    const run = (code, arg) => page.evaluate(code, arg);
    try {
      await body({ page, state, run });
      assert.deepEqual(errors, [], "page errors");
      assert.deepEqual(network, [], "no network");
      assert.deepEqual(consoleErrors, [], "no React errors or warnings in the console");
      const s = await state();
      assert.deepEqual(s.recoverable, [], "no hydration errors");
      assert.equal(s.serverHtmlHasSkeleton, true, "the server pass paints the loading skeleton");
      passed++;
      console.log("ok   " + name + ` (${viewport.width}x${viewport.height} ${theme})`);
    } finally {
      await context.close();
    }
  }
  const count = (events, e) => events.filter((x) => x === e).length;
  const idx = (events, e) => events.indexOf(e);
  const shot = (page, name) => page.screenshot({ path: path.join(shots, name + ".png") });
  const chatB = (page) => page.getByTestId("chat-b");
  const tag = (vp, theme) => `${vp.width}${theme === "dark" ? "-dark" : ""}`;
  const fits = async (page, locator, vp) => { const b = await locator.boundingBox(); return b && b.y >= 0 && b.y + b.height <= vp.height && b.x >= 0 && b.x + b.width <= vp.width; };

  const VIEWS = [[{ width: 1280, height: 800 }, "light"], [{ width: 375, height: 812 }, "light"], [{ width: 375, height: 812 }, "dark"]];
  const CFG_B_OK = { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: "synthetic-realtime-b" } };

  for (const [vp, theme] of VIEWS) {
    await scenario("S1 opens as B; provider value and ChatWindow survive vault changes; B leaves → unmount, then release, then «ya no está»", { cfg: structuredClone(CFG_B_OK), viewport: vp, theme }, async ({ page, state, run }) => {
      await expect(chatB(page)).toHaveText("Chat como Tacos Lupe");
      let s = await state();
      assert.equal(count(s.events, "participa:" + B), 1, "found by probing (no hint)");
      assert.equal(count(s.events, "cargar:" + B), 1);
      assert.equal(count(s.events, "setAuth:" + B), 1, "setAuth() once, without argument");
      assert.ok(!s.events.some((e) => e.endsWith(":con-argumento")));
      assert.ok(idx(s.events, "setAuth:" + B) < idx(s.events, "mount:" + B), "R30 before mounting");
      assert.equal(count(s.events, "acciones:" + B), 1, "accionesDeOtraCuenta once per account");
      assert.equal(count(s.events, "mount:" + B), 1);
      assert.ok(!s.events.some((e) => e.startsWith("cliente:" + A) || e.startsWith("token:" + A)), "the active account is never asked");
      assert.deepEqual(s.valor, { userId: B, nombre: "Tacos Lupe", foto: null, esOtraCuenta: true, clienteEsElDelRegistro: true, clienteDe: B, leerEsElDeAcciones: true, pedirCambio: "function" });
      for (const p of s.props) assert.deepEqual(p, { currentUserId: B, medir: false, ready: undefined, hasReady: true, sales: [], chatId: CHAT });
      const rendersBefore = s.renders;
      // Another account enters, then B's tokens rotate: same round, same value, same ChatWindow.
      await run(({ C }) => { window.t15.boveda.guardarCuenta({ userId: C, email: "cccc@prueba.invalid", nombre: "Ropa Mía", username: null, foto: null, accessToken: "synthetic-access-c", refreshToken: "synthetic-refresh-c" }); }, { C });
      await expect.poll(async () => (await state()).renders).toBeGreaterThan(rendersBefore);
      await run(({ B }) => { window.t15.boveda.actualizarTokens(B, { accessToken: "synthetic-access-b2", refreshToken: "synthetic-refresh-b2" }); }, { B });
      await expect.poll(async () => (await state()).renders).toBeGreaterThan(rendersBefore + 1);
      s = await state();
      assert.equal(s.valores, 1, "one provider value identity across every render");
      assert.equal(count(s.events, "mount:" + B), 1, "ChatWindow never remounted");
      assert.equal(count(s.events, "acciones:" + B), 1);
      assert.equal(count(s.events, "cargar:" + B), 1, "no new round while open");
      assert.ok(!s.events.some((e) => e.startsWith("participa:" + C)), "the new account is not probed");
      // B leaves the vault with the chat open; the main session is still A.
      await run(({ B }) => window.t15.boveda.quitarCuenta(B), { B });
      const aviso = page.getByRole("status").filter({ hasText: YA_NO_ESTA });
      await expect(aviso).toBeVisible();
      await expect(chatB(page)).toHaveCount(0);
      const volver = page.getByRole("link", { name: "Volver a Chats" });
      await expect(volver).toHaveAttribute("href", "/chat");
      s = await state();
      assert.ok(idx(s.events, "unmount:" + B) >= 0 && idx(s.events, "unmount:" + B) < idx(s.events, "soltar:" + B), "ChatWindow unmounts before the client is released: " + s.events.join(","));
      assert.ok(idx(s.events, "soltar:" + B) < idx(s.events, "getSession"));
      assert.equal(count(s.events, "soltar:" + B), 1);
      assert.ok(!s.events.includes("refresh"));
      assert.equal(await fits(page, volver, vp), true, "«Volver a Chats» fully on screen");
      assert.ok((await volver.boundingBox()).height >= 44, "44 px touch target");
      await shot(page, "ya-no-esta-" + tag(vp, theme));
    });
  }

  await scenario("S2 B leaves and the main session is already B → router.refresh(), skeleton meanwhile", { cfg: structuredClone(CFG_B_OK), session: { user: { id: B } } }, async ({ page, state, run }) => {
    await expect(chatB(page)).toBeVisible();
    await run(({ B }) => window.t15.boveda.quitarCuenta(B), { B });
    await expect.poll(async () => (await state()).events.includes("refresh")).toBe(true);
    await expect(page.getByText("Abriendo la conversación")).toHaveCount(1);
    await expect(page.getByText(YA_NO_ESTA)).toHaveCount(0);
    const s = await state();
    assert.ok(idx(s.events, "unmount:" + B) < idx(s.events, "soltar:" + B));
  });

  for (const [vp, theme] of VIEWS) {
    await scenario("S3 load error → «Reintentar» → opens", { cfg: { [B]: { participa: "participa", cargar: ["error"], cargarSiempre: "ok", realtimeToken: "synthetic-realtime-b" } }, viewport: vp, theme }, async ({ page, state }) => {
      await expect(page.getByRole("heading", { name: "No pudimos cargar esta página" })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Comprueba tu conexión e intenta de nuevo." })).toBeVisible();
      const boton = page.getByRole("button", { name: "Reintentar" });
      const volver = page.getByRole("link", { name: "Volver a Chats" });
      assert.equal(await fits(page, boton, vp), true);
      assert.equal(await fits(page, volver, vp), true);
      assert.ok((await boton.boundingBox()).height >= 44, "44 px touch target (Reintentar)");
      assert.ok((await volver.boundingBox()).height >= 44, "44 px touch target (Volver)");
      let s = await state();
      assert.equal(count(s.events, "mount:" + B), 0);
      assert.equal(count(s.events, "token:" + B), 1, "the keychain is asked why");
      await shot(page, "error-" + tag(vp, theme));
      await boton.click();
      await expect(chatB(page)).toHaveText("Chat como Tacos Lupe");
      s = await state();
      assert.equal(count(s.events, "cargar:" + B), 2);
      assert.equal(count(s.events, "mount:" + B), 1);
    });

    await scenario("S4 nobody on the phone participates → today's not-found screen", { cfg: { [B]: { participa: "no" } }, viewport: vp, theme }, async ({ page, state }) => {
      await expect(page.getByText("La página que buscas no existe o fue movida.")).toBeVisible();
      await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
      const inicio = page.getByRole("link", { name: "Volver al inicio" });
      assert.equal(await fits(page, inicio, vp), true);
      const s = await state();
      assert.equal(count(s.events, "cargar:" + B), 0);
      assert.equal(count(s.events, "mount:" + B), 0);
      await shot(page, "nadie-" + tag(vp, theme));
    });
  }

  await scenario("S5 probe error leaves «Reintentar»; B then leaves the vault → new round on its own → not found", { cfg: { [B]: { participa: "error" } } }, async ({ page, state, run }) => {
    await expect(page.getByRole("button", { name: "Reintentar" })).toBeVisible();
    await run(({ B }) => window.t15.boveda.quitarCuenta(B), { B });
    await expect(page.getByText("La página que buscas no existe o fue movida.")).toBeVisible();
    const s = await state();
    assert.equal(count(s.events, "participa:" + B), 1, "B is not probed again once it left");
    assert.equal(count(s.events, "soltar:" + B), 0, "the shell only releases the account of an OPEN chat");
  });

  await scenario("S6 R30: no Realtime token and the account is «fuera» → it drops out, ChatWindow never mounts", { cfg: { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: null, token: "fuera" } } }, async ({ page, state }) => {
    await expect(page.getByText("La página que buscas no existe o fue movida.")).toBeVisible();
    const s = await state();
    assert.equal(count(s.events, "setAuth:" + B), 1);
    assert.equal(count(s.events, "mount:" + B), 0);
  });

  await scenario("S6b R30: no Realtime token and «sin_red» → «Reintentar», ChatWindow never mounts", { cfg: { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: null, token: "sin_red" } } }, async ({ page, state }) => {
    await expect(page.getByRole("button", { name: "Reintentar" })).toBeVisible();
    const s = await state();
    assert.equal(count(s.events, "mount:" + B), 0);
  });

  await scenario("S7 a hint for C opens with C without probing anyone", { vault: VAULT_ABC, pista: C, cfg: { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: "rt-b" }, [C]: { participa: "participa", cargarSiempre: "ok", realtimeToken: "rt-c" } } }, async ({ page, state }) => {
    await expect(chatB(page)).toHaveText("Chat como Ropa Mía");
    const s = await state();
    assert.ok(!s.events.some((e) => e.startsWith("participa:")), "no probe with a usable hint: " + s.events.join(","));
    assert.equal(count(s.events, "cargar:" + C), 1);
    assert.equal(s.valor.userId, C);
  });

  await browser.close();
  console.log(`PASA ${passed}/${passed}: el cascaron real hidratado en Chrome; dobles para ChatWindow, clientes, llavero, cargarChat y getSession`);
}

// Un fallo tiene que salir con codigo 1 aunque el navegador siga abierto: process.exit corta lo que mantendria vivo a Node.
main().catch((error) => { console.error(error); process.exit(1); });
