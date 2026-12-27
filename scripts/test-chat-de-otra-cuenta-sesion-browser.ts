// @ts-nocheck  (plain JS inside a .ts file: tsx strips it, nothing type-checks it)
/** The shell of a chat opened as another account, in Chrome: Task 16's scenarios
 * (E1-E10b), Task 18b's (F1, F2, G0-G2) and E11. It supersedes the former t16-check.
 *
 *   E1      B's chat: profile, sale, product, report and the notice open the sheet;
 *           nothing runs as A; touch targets, contrast and overflow, in four views.
 *   E2-E5   The sheet's switch: cambiarACuenta(destino, puertoCambioReal()),
 *           borrarPista, router.refresh() and router.replace(/chat/<id>) 50 ms later;
 *           the in-flight lock; the failures inside the sheet; sin_sesion to /login;
 *           when push is asked again.
 *   E6      The account is no longer in the vault: «Esa cuenta ya no está en este dispositivo.»
 *   E7      A's own chat (no provider) keeps today's paths.
 *   E8      With one account on the phone, A's chat renders the same DOM as master's
 *           chat-window.tsx (the chat every user sees, with the flag on or off), glisse
 *           ids and rim images normalized. The base is MASTER_FUSIONADO, the last commit
 *           of master merged here, or the one of the branch that changes that markup on
 *           purpose: move it with every merge that changes that file.
 *   E9-E10b «Comprobando la cuenta» and its 6 s fallbacks («Reintentar», «ya no está»).
 *   E11     Quick replies: they are B's, the chosen one waits in the box with the focus,
 *           and the arrows keep the marked one in sight.
 *   E12     One-line messages in a row, in B's chat and in A's: each «Reportar mensaje» is
 *           touched in 44 px of its own, covers no message and moves nothing.
 *   F1, F2  Item 8f. «Volver a Chats» in the shell's two notices (the chat could
 *           not open; «Esa cuenta ya no está en este dispositivo.»). The shell of
 *           commit 5383bcfd (before 8f) and the one on disk are painted with the
 *           same CSS: same texts, same boxes, same style at rest, and on hover the
 *           Button secondary hover that the hand-copied classes had lost.
 *   G0-G2   Item 8g. B's chat is open here as another account and another tab of
 *           the same browser context changes the main session (it signs in with
 *           auth.setSession(); auth-js tells this tab through its BroadcastChannel
 *           and onAuthStateChange fires here). The real SessionDataProvider, mounted
 *           as the marketplace layout mounts it, and the real browser client of
 *           lib/supabase/client.ts.
 *             G1  SIGNED_IN for the page's own account does nothing; SIGNED_IN for B
 *                 makes this tab do exactly one hard navigation to "/", with no
 *                 getSession and no account token from the shell.
 *             G2  the same for an account this tab does not hold (C).
 *             G0  control: without the provider the shell alone does not react.
 *
 * Real: ChatDeOtraCuenta, ChatWindow, HojaCambiarParaActuar (with the real
 * BottomSheet and Button), abrirChatDeOtraCuenta, the vault (localStorage) and the
 * hint (sessionStorage) and, in G0-G2, SessionDataProvider and the browser client.
 * Doubles: the router, the server actions, cambiarACuenta, the keychain, the
 * per-account clients, cargarChat, getSession (except in G0-G2), the push
 * registration, sonner and the realtime plumbing. Tokens are synthetic and the data
 * invented; every request is aborted and recorded, except the second tab's
 * /auth/v1/user, which the script answers.
 *
 * HOW TO RUN (by hand, not in CI). From the repository root:
 *   pnpm exec tsx scripts/test-chat-de-otra-cuenta-sesion-browser.ts
 *   T18B_SOLO=<regex>   runs only the scenarios whose name matches (e.g. "G1|G2").
 *   T18B_MUTACION='{"archivo":"<path under apps/web>","de":"<text>","a":"<text>"}'
 *                       rewrites one source IN THE BUNDLE ONLY (the files on disk are
 *                       never touched); the anchor must appear exactly once.
 * Needs: installed Chrome (or VICINO_BROWSER_EXECUTABLE, for example the headless
 * shell: C:/Users/pc/AppData/Local/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-win64/chrome-headless-shell.exe),
 * a Next build of apps/web (.next/static, for the fonts) and the git history (it
 * reads 5383bcfd and MASTER_FUSIONADO). Screenshots go to the OS temp folder.
 *
 * WHAT IT DEPENDS ON. It bundles real sources from strings that tsc does not
 * check. Whoever changes any of these must run it:
 *   - app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx: props chatId and
 *     activa; the notices «No pudimos cargar esta página» (PAGINA_NO_CARGO in
 *     lib/textos-de-error.ts), «Comprueba tu conexión e intenta de nuevo.»,
 *     «Esa cuenta ya no está en este dispositivo.», «Reintentar», «Volver a Chats»
 *     (href /chat, Button secondary lg), «Respondes como <cuenta>», «Comprobando la cuenta»;
 *   - app/(marketplace)/chat/[id]/chat-window.tsx and components/chat/cuenta-del-chat.tsx;
 *   - components/layout/session-data-provider.tsx: props userId and revision, and
 *     its reaction to SIGNED_IN for another user (window.location.replace("/"));
 *   - lib/supabase/client.ts (createClient) and the cookie name of its storage key;
 *   - components/chat/hoja-cambiar-para-actuar.tsx (props open, onClose, cuenta, chatId);
 *   - lib/cuentas/boveda (quitarCuenta) and lib/cuentas/llavero (SesionDeCuentaNoDisponible);
 *   - the module paths it replaces by string: next/navigation, next/link, next/image,
 *     @/lib/cuentas/puertos (including puertoCambioReal), @/lib/cuentas/cambio
 *     (nombreVisible, cambiarACuenta), @/lib/chat/cargar-chat,
 *     @/lib/chat/acciones-de-otra-cuenta, @/lib/supabase/client (replaced by a double,
 *     or wrapped around the real one in G0-G2), @/lib/auth/con-tope (TOPE_ACCION_MS,
 *     MOTIVO_TOPE, esTope, conTope), ../actions, @/lib/chat/responder-operacion,
 *     @/lib/chat/leer-operaciones, @/lib/chat/proponer-venta, @/lib/chat/producto-del-chat,
 *     @/lib/push/registro, sonner, @/hooks/use-visible-chat-read,
 *     @/hooks/use-firmas-adjuntos, @/lib/haptics, @/lib/realtime/canales-gestionados
 *     and recuperacion-conexion.
 *
 * A scenario that no longer holds is a finding, not something to delete.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { faltaZona, zonasParaTocar } from "./lib/zona-para-tocar.mjs";

const lanzarChrome = (chromium) => process.env.VICINO_BROWSER_EXECUTABLE
  ? chromium.launch({ executablePath: process.env.VICINO_BROWSER_EXECUTABLE, headless: true })
  : chromium.launch({ channel: "chrome", headless: true });

async function main() {

  const root = fileURLToPath(new URL("..", import.meta.url));
  const web = path.join(root, "apps/web");
  const idDir = path.join(web, "app", "(marketplace)", "chat", "[id]");
  const req = createRequire(path.join(web, "package.json"));
  const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
  const { chromium, expect: expectBase } = req("@playwright/test");
  // The laptop runs other sessions' builds: generous waits, the timing asserts stay exact.
  const expect = expectBase.configure({ timeout: 15000 });
  const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
  const { loadChatTestFonts } = await import(pathToFileURL(path.join(root, "scripts/lib/venta-chat-test-fonts.mjs")).href);
  const here = os.tmpdir();
  // Mutation runs: T18B_SOLO picks scenarios by name and
  // T18B_MUTACION = {"archivo","de","a"} rewrites one source IN THE BUNDLE ONLY;
  // the files on disk are never touched. A mutation run takes no screenshots.
  const SOLO = process.env.T18B_SOLO ? new RegExp(process.env.T18B_SOLO) : null;
  const MUTACION = process.env.T18B_MUTACION ? JSON.parse(process.env.T18B_MUTACION) : null;
  const shots = path.join(here, MUTACION ? "vicino-chat-sesion-mutante" : "vicino-chat-sesion-browser");
  // T18B_SUFIJO marks a fix round's screenshots (e.g. "-r1") so the earlier ones stay.
  const SUFIJO = process.env.T18B_SUFIJO ?? "";
  await mkdir(shots, { recursive: true });

  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const OTRO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const CHAT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const P = "10000000-0000-4000-8000-000000000001";
  const cuenta = (userId, nombre, ultimoUso) => ({ userId, email: userId.slice(0, 4) + "@prueba.invalid", nombre, username: null, foto: null, accessToken: "synthetic-access-" + userId.slice(0, 4), refreshToken: "synthetic-refresh-" + userId.slice(0, 4), ultimoUso });
  const VAULT_AB = [cuenta(A, "Pedro Prueba", 3), cuenta(B, "Tacos Lupe", 2)];
  const TITULO_HOJA = "Cambia a Tacos Lupe para hacer esto";
  const CAMBIAR = "Cambiar a Tacos Lupe";
  const AVISO_VENTAS = "Las ventas de este chat se manejan desde Tacos Lupe.";
  const YA_NO_ESTA = "Esa cuenta ya no está en este dispositivo.";
  const INTENCION = "Ana López quiere comprar «Mesa sintética de madera».";
  const PROPUESTA = "Ana López ha iniciado una confirmación de venta. Confirma para completar la venta.";
  // Task 18b.
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const ANTES_DE_8F = "5383bcfd";
  const MASTER_FUSIONADO = "8a22481a";
  const NO_CARGO = "No pudimos cargar esta página";
  const NO_CARGO_DETALLE = "Comprueba tu conexión e intenta de nuevo.";
  const VOLVER = "Volver a Chats";
  const ABIERTO_COMO_B = "Respondes como Tacos Lupe";
  const HTML = '<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:var(--bg);color:var(--fg)"><div id="root"></div></body></html>';
  // An invented project: the real browser client of G0-G2 talks to this origin,
  // the same one the pages are served from. Never the .env.local project.
  const SUPABASE_FALSO = { "process.env.NEXT_PUBLIC_SUPABASE_URL": '"https://t16.invalid"', "process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY": '"anon-sintetica-t18b"' };

  const producto = (creador) => ({ id: P, titulo: "Mesa sintética de madera", precio: 120, modo_precio: "precio", precio_negociable: false, imagen_principal: null, creador_id: creador, estatus: "disponible", is_hidden: false, slug: "mesa-sintetica", categoria: "muebles" });
  const mensaje = (i, autor, texto, extra = {}) => ({ id: "m" + i, chat_id: CHAT, autor_id: autor, texto, attachments: [], created_at: new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString(), leido_por_comprador: true, leido_por_vendedor: true, message_type: "user_text", ...extra });
  const filas = (yo) => [
    mensaje(1, OTRO, "Hola, ¿sigue disponible la mesa?"),
    mensaje(2, OTRO, INTENCION, { message_type: "purchase_intent", intent_status: "pending", publicacion_id: P }),
    mensaje(3, yo, "Sí, todavía la tengo."),
    mensaje(4, OTRO, PROPUESTA, { message_type: "sale_proposed", sale_confirmation_id: "s1", publicacion_id: P }),
  ];
  const datosDe = (yo) => ({ chatId: CHAT, currentUserId: yo, isBuyer: false, otherUser: { id: OTRO, nombre: "Ana López", foto: null, trust_level: "new" }, product: producto(yo), productRevision: 1, initialMessages: filas(yo), deletedAt: null });

  const accionesServidor = `const r=(n)=>async(...a)=>{const t=window.t16;t.acciones.push(n);
      if(n==='getChatProducts')return {data:[],sellers:[],sellerId:'${OTRO}'};
      if(n==='sendMessage')return {success:true,data:{id:'srv'}};
      if(n==='getMessagesBefore')return {items:[],nextCursor:null};
      return {error:'fuera del arnes'};};
    export const sendMessage=r('sendMessage');export const getMessagesBefore=r('getMessagesBefore');
    export const getChatProducts=r('getChatProducts');export const selectChatProduct=r('selectChatProduct');
    export const createSaleConfirmation=r('createSaleConfirmation');export const respondPurchaseIntent=r('respondPurchaseIntent');
    export const confirmSale=r('confirmSale');export const cancelSale=r('cancelSale');`;

  const mocks = {
    "next/navigation": `const f=()=>window.t16;
      const router={refresh:()=>{f().nav.push({t:performance.now(),op:'refresh'});},replace:(u)=>{f().nav.push({t:performance.now(),op:'replace',url:u});},
        push:(u)=>{f().nav.push({t:performance.now(),op:'push',url:u});},prefetch:()=>{},back:()=>{f().nav.push({t:performance.now(),op:'back'});},forward:()=>{}};
      export const useRouter=()=>router;export const usePathname=()=>'/chat/'+f().chatId;export const useSearchParams=()=>new URLSearchParams();
      export const notFound=()=>{throw new Error('notFound en el cliente');};export const redirect=(u)=>{throw new Error('redirect '+u);};`,
    "next/link": "import React from 'react';export default function Link({onNavigate,...p}){return React.createElement('a',p,p.children);}",
    "next/image": "import React from 'react';export default function Image({src,alt,fill,priority,...p}){return React.createElement('img',{src:typeof src==='string'?src:'',alt,...p});}",
    "@/lib/cuentas/puertos": `const f=()=>window.t16;
      export function clienteDeCuenta(userId){const t=f();t.events.push('cliente:'+userId);let c=t.clientes.get(userId);if(!c){c=t.crearCliente(userId);t.clientes.set(userId,c);}return c;}
      export function soltarClienteDeCuenta(userId){const t=f();t.events.push('soltar:'+userId);t.clientes.delete(userId);}
      export function llaveroDelTelefono(){return {token:async(userId)=>{const t=f();t.events.push('token:'+userId);return t.token(userId);}};}
      export function reportarCuentas(paso){f().events.push('reportar:'+paso);}
      const PUERTO={marca:'puerto-real'};
      export function puertoCambioReal(){f().events.push('puertoCambioReal');return PUERTO;}`,
    "@/lib/cuentas/cambio": `export function nombreVisible(c){return c.nombre.trim()||(c.username?'@'+c.username:c.email);}
      export async function cambiarACuenta(destino,puerto){const t=window.t16;t.events.push('cambiarACuenta:'+destino.userId+':'+(puerto&&puerto.marca));t.cambios.push(destino.userId);return t.resultadoCambio();}`,
    "@/lib/chat/cargar-chat": "export async function cargarChat(ctx,{chatId}){const t=window.t16;t.events.push('cargar:'+ctx.userId);return t.cargar(ctx.userId,chatId);}",
    "@/lib/chat/acciones-de-otra-cuenta": `export function accionesDeOtraCuenta(o){const t=window.t16;t.events.push('acciones:'+o.userId);
      return {enviar:async()=>{t.events.push('b-enviar');return {success:true,data:{id:'srv-b'}};},anteriores:async()=>{t.events.push('b-anteriores');return {items:[],nextCursor:null};},
        ocultar:async()=>({}),leer:async()=>{t.events.push('b-leer');return true;}};}`,
    "@/lib/supabase/client": "export const createClient=()=>{const t=window.t16;t.createClientCalls++;return t.clienteActiva;};",
    // Task 18b: since 0def4310 (18b1, item 8h) lib/cuentas/sesion-aislada.ts, which
    // the real keychain module imports, reads TOPE_ACCION_MS from here too.
    "@/lib/auth/con-tope": "export const TOPE_ACCION_MS=20000;export const MOTIVO_TOPE='tope';export const esTope=(e)=>e instanceof Error&&e.message==='tope';export const conTope=(p)=>p;",
    "../actions": accionesServidor,
    "@/lib/chat/responder-operacion": "export const responderOperacion=async()=>{window.t16.acciones.push('responderOperacion');return {error:'fuera del arnes'};};",
    "@/lib/chat/leer-operaciones": "export const leerOperaciones=async()=>{window.t16.acciones.push('leerOperaciones');return {items:[],nextCursor:null};};",
    "@/lib/chat/proponer-venta": "export const proponerVenta=async()=>{window.t16.acciones.push('proponerVenta');return {error:'fuera del arnes'};};",
    "@/lib/chat/producto-del-chat": `export const leerCatalogo=async()=>{window.t16.acciones.push('leerCatalogo');return {data:[],sellers:[],sellerId:'${OTRO}'};};
      export const elegirProducto=async()=>{window.t16.acciones.push('elegirProducto');return {error:'fuera del arnes'};};`,
    "@/lib/push/registro": "export const pedirRegistroPush=()=>{window.t16.events.push('pedirRegistroPush');};",
    "sonner": `const push=(tipo)=>(m)=>{window.t16.toasts.push(tipo+':'+m);};
      export const toast=Object.assign(push('toast'),{error:push('error'),success:push('success'),info:push('info'),warning:push('warning'),message:push('message'),dismiss:()=>{}});
      export const Toaster=()=>null;`,
    "@/hooks/use-visible-chat-read": "export const useVisibleChatRead=(chatId,userId,last,leer)=>{window.t16.leerHook={userId,conCuenta:leer!==undefined};};",
    "@/hooks/use-firmas-adjuntos": "export const useFirmasAdjuntos=()=>new Map();",
    "@/lib/haptics": "export const hapticMedium=()=>{};export const hapticLight=()=>{};",
    // lib/observability/reportar.ts reaches it since the chat reports failed photos. The real
    // one brings next/router, which esbuild cannot bundle for a browser.
    "@sentry/nextjs": `const anotar=(que)=>()=>{window.t16.events.push('sentry:'+que);};
      export const getClient=()=>({});export const captureException=anotar('captureException');export const captureMessage=anotar('captureMessage');`,
    "@/lib/realtime/canales-gestionados": "export const canalesGestionados=()=>({registrar:()=>()=>{},reintentar:()=>{}});export const refrescoCoalescido=()=>({solicitar:()=>{},cancelar:()=>{}});",
    "@/lib/realtime/recuperacion-conexion": "export const recuperacionConexion=()=>({reintentar(){},cancelar(){},pausar(){},esperando(){},confirmada(){},falloConsulta(){},estado(){}});",
  };

  // What every entry shares: the per-account clients, cargarChat and the keychain.
  const preparar = `const f=window.t16;f.boveda=boveda;
    f.crearCliente=(userId)=>{const cfg=()=>f.cfg[userId]||{};
      const realtime={accessTokenValue:null,setAuth:async(...args)=>{f.events.push('setAuth:'+userId+(args.length?':con-argumento':''));realtime.accessTokenValue=cfg().realtimeToken??null;}};
      const q={select(){return q;},eq(){return q;},maybeSingle:async()=>{f.events.push('participa:'+userId);const p=cfg().participa??'no';
        if(p==='error')return {data:null,error:{message:'synthetic'},status:0};return {data:p==='participa'?{id:f.chatId}:null,error:null};}};
      // What the account wrote for itself: no client labels, and the quick replies of cfg.
      const propias=(tabla)=>{const p={select(){return p;},eq(){return p;},maybeSingle:async()=>{f.events.push('etiquetas:'+userId);return {data:null,error:null};},
        then:(ok,mal)=>{f.events.push(tabla+':'+userId);return Promise.resolve({data:tabla==='respuestas_rapidas'?cfg().rapidas??[]:[],error:null}).then(ok,mal);}};return p;};
      return {from(tabla){return tabla==='chats'?q:propias(tabla);},realtime,marca:userId,channel(){const c={on(){return c;},subscribe(){return c;}};return c;},removeChannel:async()=>'ok',storage:{from:()=>({remove:async()=>({data:[],error:null})})}};};
    f.cargar=async(userId)=>{const cfg=f.cfg[userId]||{};const r=(cfg.cargar||[]).length?cfg.cargar.shift():cfg.cargarSiempre;
      if(r==='ok')return {estado:'ok',datos:f.datosDe(userId)};
      if(r==='error')return {estado:'error',motivo:'chat'};return {estado:'no_encontrado'};};
    f.token=async(userId)=>{const e=(f.cfg[userId]||{}).token;if(!e||e==='ok')return 'synthetic-token';throw new SesionDeCuentaNoDisponible(e);};`;

  const entry = `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {ChatDeOtraCuenta} from 'cdoc-version';
    import {ChatWindow} from 'cw-version';
    import {HojaCambiarParaActuar} from './components/chat/hoja-cambiar-para-actuar';
    import * as boveda from './lib/cuentas/boveda';
    import {SesionDeCuentaNoDisponible} from './lib/cuentas/llavero';
    ${preparar}
    f.clienteActiva={...f.crearCliente('activa'),auth:{getSession:async()=>{f.events.push('getSession');return {data:{session:f.session}};},getUser:async()=>({data:{user:null},error:null})}};
    function HojaSola(){const [open,setOpen]=useState(true);
      return <HojaCambiarParaActuar open={open} onClose={()=>{f.events.push('onClose');setOpen(false);}} cuenta={{userId:f.hojaCuenta,nombre:'Tacos Lupe'}} chatId={f.chatId}/>;}
    const marco=(hijo)=><main><div className="flex flex-col overflow-hidden h-dvh md:h-[calc(100dvh-3.5rem)]">{hijo}</div></main>;
    const raiz=createRoot(document.getElementById('root'));
    if(f.modo==='cascaron')raiz.render(marco(<ChatDeOtraCuenta chatId={f.chatId} activa={f.activa}/>));
    else if(f.modo==='activa')raiz.render(marco(<ChatWindow {...f.datosDe(f.activa)} initialSaleConfirmations={[]}/>));
    else raiz.render(<HojaSola/>);`;

  // G0-G2, this tab: the shell inside the real SessionDataProvider, as
  // app/(marketplace)/layout.tsx mounts it (userId = the page's session, A), or
  // alone for the control G0.
  const entradaSesion = `import React from 'react';import {createRoot} from 'react-dom/client';
    import {SessionDataProvider} from './components/layout/session-data-provider';
    import {ChatDeOtraCuenta} from 'cdoc-version';
    import * as boveda from './lib/cuentas/boveda';
    import {SesionDeCuentaNoDisponible} from './lib/cuentas/llavero';
    import {createClient} from '@/lib/supabase/client';
    ${preparar}
    // A recorder of every auth event this tab hears. Its callback only writes
    // down: inside onAuthStateChange auth-js holds its lock.
    createClient().auth.onAuthStateChange((evento,sesion)=>{f.events.push('auth:'+evento+':'+(sesion?sesion.user.id.slice(0,4):'-'));});
    const marco=(hijo)=><main><div className="flex flex-col overflow-hidden h-dvh md:h-[calc(100dvh-3.5rem)]">{hijo}</div></main>;
    const cascaron=<ChatDeOtraCuenta chatId={f.chatId} activa={f.activa}/>;
    createRoot(document.getElementById('root')).render(marco(f.conProveedor?<SessionDataProvider userId={f.activa} revision="">{cascaron}</SessionDataProvider>:cascaron));`;
  // G0-G2, the other tab: the same real browser client, signing in with
  // setSession(). The access token is a JWT shape with an invented subject and a
  // one-hour exp, so auth-js asks /auth/v1/user (answered by this harness) and
  // does not refresh. Returns the error message, or null.
  const entradaOtra = `import {createClient} from './lib/supabase/client';
    const b64u=(o)=>btoa(JSON.stringify(o)).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
    const jwt=(sub)=>{const ahora=Math.floor(Date.now()/1000);
      return b64u({alg:'HS256',typ:'JWT'})+'.'+b64u({sub,aud:'authenticated',role:'authenticated',iat:ahora,exp:ahora+3600})+'.c2ludGV0aWNh';};
    window.t18bOtra={entrar:async(sub)=>{const {error}=await createClient().auth.setSession({access_token:jwt(sub),refresh_token:'synthetic-refresh-'+sub.slice(0,4)});
      return error?error.message:null;}};`;
  // The shell and the provider get the REAL browser client (lib/supabase/client.ts
  // through 'cliente-real'), with each getSession() counted.
  const mocksSesion = {
    ...mocks,
    "@/lib/supabase/client": `import {createClient as real} from 'cliente-real';
      export const createClient=()=>{const t=window.t16;t.createClientCalls++;const c=real();
        if(!c.__t18b){c.__t18b=true;const g=c.auth.getSession.bind(c.auth);c.auth.getSession=(...a)=>{window.t16.events.push('getSession');return g(...a);};}
        return c;};`,
  };

  const baseText = execFileSync("git", ["show", MASTER_FUSIONADO + ":apps/web/app/(marketplace)/chat/[id]/chat-window.tsx"], { cwd: root, maxBuffer: 1 << 24 }).toString("utf8");
  // F1, F2: the shell as it was before item 8f.
  const cascaronAntesDe8f = execFileSync("git", ["show", ANTES_DE_8F + ":apps/web/app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx"], { cwd: root, maxBuffer: 1 << 24 }).toString("utf8");

  /**
   * "actual": the files on disk. "base": E8's ChatWindow of MASTER_FUSIONADO.
   * "antes8f": the shell of 5383bcfd. "sesion": entradaSesion. "otra": entradaOtra.
   */
  async function bundle(version) {
    const { contenido, dobles, extra } = version === "sesion" ? { contenido: entradaSesion, dobles: mocksSesion, extra: SUPABASE_FALSO }
      : version === "otra" ? { contenido: entradaOtra, dobles: {}, extra: SUPABASE_FALSO }
      : { contenido: entry, dobles: mocks, extra: {} };
    const result = await esbuild.build({
      stdin: { contents: contenido, resolveDir: web, loader: "tsx" },
      bundle: true, platform: "browser", format: "iife", write: false, jsx: "automatic",
      outfile: path.join(shots, "t18b-" + version + ".js"),
      tsconfig: path.join(web, "tsconfig.json"),
      banner: { js: "globalThis.process=globalThis.process||{env:{}};" },
      define: {
        "process.env.NODE_ENV": '"development"',
        "process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED": '"false"',
        "process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA": '"1"',
        // The client labels are off by default; this script checks whose they are.
        "process.env.NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE": '"1"',
        ...extra,
      },
      logLevel: "error",
      plugins: [{ name: "boundaries", setup(build) {
        if (MUTACION && (version === "actual" || version === "sesion")) {
          const objetivo = path.normalize(path.join(web, MUTACION.archivo));
          const nombre = path.basename(objetivo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          build.onLoad({ filter: new RegExp(nombre + "$") }, async (args) => {
            if (path.normalize(args.path) !== objetivo) return undefined;
            const texto = (await readFile(args.path, "utf8")).replace(/\r\n/g, "\n");
            const veces = texto.split(MUTACION.de).length - 1;
            if (veces !== 1) throw new Error(`mutation anchor found ${veces} times in ${MUTACION.archivo}`);
            return { contents: texto.replace(MUTACION.de, MUTACION.a), loader: args.path.endsWith("x") ? "tsx" : "ts", resolveDir: path.dirname(args.path) };
          });
        }
        build.onResolve({ filter: /^cw-version$/ }, () => version === "base" ? { path: "cw-base", namespace: "cw" } : { path: path.join(idDir, "chat-window.tsx") });
        build.onLoad({ filter: /.*/, namespace: "cw" }, () => ({ contents: baseText, loader: "tsx", resolveDir: idDir }));
        build.onResolve({ filter: /^cdoc-version$/ }, () => version === "antes8f" ? { path: "cdoc-antes8f", namespace: "cdoc" } : { path: path.join(idDir, "chat-de-otra-cuenta.tsx") });
        build.onLoad({ filter: /.*/, namespace: "cdoc" }, () => ({ contents: cascaronAntesDe8f, loader: "tsx", resolveDir: idDir }));
        build.onResolve({ filter: /^cliente-real$/ }, () => ({ path: path.join(web, "lib/supabase/client.ts") }));
        build.onResolve({ filter: /.*/ }, (args) => Object.hasOwn(dobles, args.path) ? { path: args.path, namespace: "mock" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: dobles[args.path], loader: "js", resolveDir: web }));
      } }],
    });
    return {
      js: result.outputFiles.find((file) => file.path.endsWith(".js")).text,
      css: result.outputFiles.filter((file) => file.path.endsWith(".css")).map((file) => file.text).join("\n"),
    };
  }
  // Built once, on first use: a T18B_SOLO run only builds what it needs.
  const bundles = new Map();
  const bundleDe = (version) => {
    if (!bundles.has(version)) bundles.set(version, bundle(version));
    return bundles.get(version);
  };
  const conE8 = !SOLO || SOLO.test("E8 A's chat renders (base)");
  const cssPath = path.join(web, "app/globals.css");
  const source = (await readFile(cssPath, "utf8")).replace('@import "tailwindcss";', [
    '@import "tailwindcss" source(none);',
    '@source "./(marketplace)/chat/**/*.tsx";',
    '@source "./not-found.tsx";',
    '@source "../components/ui/*.tsx";',
    '@source "../components/chat/*.tsx";',
    '@source "../components/product/bottom-sheet.tsx";',
    '@source "../components/moderation/*.tsx";',
    '@source "../components/shared/loading-skeletons.tsx";',
    // The CSS comes from the files on disk, not from a mutated bundle: the class
    // that mutant M26 brings back (the hand-styled green link) is kept here, so
    // it measures the real 3.66:1 and not a text-brand fallback.
    '@source inline("dark:text-brand-hi");',
    // F1, F2: the classes of the hand-styled «Volver a Chats» of 5383bcfd, so the
    // shell before 8f is painted with its own classes whatever the files hold now.
    '@source inline("' + /function VolverAChats[\s\S]*?className="([^"]+)"/.exec(cascaronAntesDe8f)[1] + '");',
  ].join("\n"));
  const globalCss = (await postcss([req("@tailwindcss/postcss")({ base: web })]).process(source, { from: cssPath })).css;
  const fonts = await loadChatTestFonts(web);

  const browser = await lanzarChrome(chromium);
  let passed = 0;
  const CFG_B_OK = { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: "synthetic-realtime-b" } };

  async function scenario(name, opts, body) {
    const { modo = "cascaron", version = "actual", vault = VAULT_AB, cfg = structuredClone(CFG_B_OK), pista = B, session = null, viewport = { width: 1280, height: 800 }, theme = "light", hojaCuenta = B, allowNetwork = [] } = opts;
    // Task 18b: `antes(context)` runs before this page loads (G0-G2 open the
    // other tab there); `persistir` keeps events and router calls in
    // sessionStorage, so they outlive a hard navigation of this tab.
    const { antes = null, persistir = false, conProveedor = true } = opts;
    // E12: what the other person writes after the usual four messages.
    const { ademas = [] } = opts;
    if (SOLO && !SOLO.test(name)) return;
    const context = await browser.newContext({ viewport });
    const extra = antes ? await antes(context) : undefined;
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    // tsx annotates function names with __name; the page does not have it and the functions sent to it need it.
    await page.addInitScript("window.__name = function (f) { return f; };");
    const errors = [], network = [], consoleErrors = [], navegaciones = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Chrome logs a console error for every request this harness aborts, including the ones a scenario allows (allowNetwork):
    // those are expected, anything else is not.
    page.on("console", (m) => { if (m.type() === "error" && !(m.text().startsWith("Failed to load resource") && allowNetwork.some((allowed) => m.location().url.includes(allowed)))) consoleErrors.push(m.text()); });
    await page.route("**/*", async (route) => {
      if (route.request().isNavigationRequest()) {
        navegaciones.push(new URL(route.request().url()).pathname);
        await route.fulfill({ contentType: "text/html", body: HTML });
      }
      else { network.push(route.request().url()); await route.abort(); }
    });
    await page.goto("https://t16.invalid/chat/" + CHAT);
    await page.evaluate(({ vault, cfg, pista, session, theme, modo, hojaCuenta, A, CHAT, datos, persistir, conProveedor }) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      localStorage.setItem("vicino_cuentas_v1", JSON.stringify(vault));
      if (pista) sessionStorage.setItem("vicino_chat_cuenta:" + CHAT, pista);
      window.t16 = { modo, activa: A, chatId: CHAT, cfg, session, hojaCuenta, events: [], acciones: [], cambios: [], nav: [], toasts: [], fetches: [], clientes: new Map(), createClientCalls: 0,
        datosDe: (userId) => ({ ...datos[userId] }), resultadoCambio: () => Promise.resolve({ ok: true, userId: hojaCuenta, nombre: "Tacos Lupe" }), conProveedor };
      if (persistir) {
        for (const lista of ["events", "nav"]) {
          const valores = window.t16[lista];
          valores.push = (...nuevos) => {
            const total = Array.prototype.push.apply(valores, nuevos);
            sessionStorage.setItem("t18b-" + lista, JSON.stringify(valores));
            return total;
          };
        }
      }
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => { window.t16.fetches.push(typeof input === "string" ? input : input.url); return original(input, init); };
    }, { vault, cfg, pista, session, theme, modo, hojaCuenta, A, CHAT, datos: Object.fromEntries([A, B].map((yo) => [yo, { ...datosDe(yo), initialMessages: [...filas(yo), ...ademas.map((texto, i) => mensaje(5 + i, OTRO, texto))] }])), persistir, conProveedor });
    const bundleFor = await bundleDe(version);
    await page.addStyleTag({ content: globalCss + "\n" + bundleFor.css + "\n" + fonts.css });
    // Fonts first: the glass measures its box on mount, and a late font changes it.
    await page.evaluate(async (families) => { await Promise.all(families.map((family) => document.fonts.load('16px "' + family + '"'))); await document.fonts.ready; }, fonts.families);
    await page.addScriptTag({ content: bundleFor.js });
    const state = () => page.evaluate(() => { const f = window.t16; return { events: [...f.events], acciones: [...f.acciones], cambios: [...f.cambios], nav: f.nav.map((n) => ({ ...n })), toasts: [...f.toasts], fetches: [...f.fetches], leerHook: f.leerHook, createClientCalls: f.createClientCalls, pista: sessionStorage.getItem("vicino_chat_cuenta:" + f.chatId) }; });
    const run = (code, arg) => page.evaluate(code, arg);
    try {
      await body({ page, state, run, viewport, theme, context, navegaciones, extra });
      assert.deepEqual(errors, [], "page errors");
      assert.deepEqual(network.filter((url) => !allowNetwork.some((allowed) => url.includes(allowed))), [], "no network");
      assert.deepEqual(consoleErrors, [], "no React errors in the console");
      passed++;
      console.log("ok   " + name + ` (${viewport.width}x${viewport.height} ${theme})`);
    } finally {
      await context.close();
    }
  }
  const count = (list, e) => list.filter((x) => x === e).length;
  const tag = (vp, theme) => `${vp.width}${theme === "dark" ? "-dark" : ""}`;
  const shot = (page, name) => MUTACION ? Promise.resolve() : page.screenshot({ path: path.join(shots, name + SUFIJO + ".png"), timeout: 60000 });
  // WCAG contrast of a control's text against what is painted behind it: the
  // element that holds the text node, its computed color, and every ancestor's
  // background composited from the root down (over white). Colors go through a
  // 1x1 canvas, so any CSS color syntax ends up as sRGB bytes.
  const contrasteDe = (locator) => locator.evaluate((control) => {
    const lienzo = document.createElement("canvas");
    lienzo.width = lienzo.height = 1;
    const ctx = lienzo.getContext("2d", { willReadFrequently: true });
    const rgba = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const sobre = (arriba, abajo) => [0, 1, 2].map((i) => arriba[i] * arriba[3] + abajo[i] * (1 - arriba[3])).concat(1);
    const conTexto = (n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    const elemento = conTexto(control) ? control : [...control.querySelectorAll("*")].find(conTexto) ?? control;
    const capas = [];
    for (let n = elemento; n; n = n.parentElement) capas.push(rgba(getComputedStyle(n).backgroundColor));
    let fondo = [255, 255, 255, 1];
    for (const capa of capas.reverse()) fondo = sobre(capa, fondo);
    const estilo = getComputedStyle(elemento);
    const texto = sobre(rgba(estilo.color), fondo);
    const luz = (c) => {
      const [r, g, b] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [claro, oscuro] = [luz(texto), luz(fondo)].sort((x, y) => y - x);
    const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();
    return { ratio: (claro + 0.05) / (oscuro + 0.05), texto: hex(texto), fondo: hex(fondo), letra: estilo.fontSize + " " + estilo.fontWeight };
  });
  const fits = async (locator, vp) => { const b = await locator.boundingBox(); return !!b && b.y >= 0 && b.y + b.height <= vp.height + 0.5 && b.x >= 0 && b.x + b.width <= vp.width + 0.5; };
  const hoja = (page) => page.getByRole("dialog", { name: TITULO_HOJA });
  const sinDesbordeHorizontal = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  const VIEWS = [[{ width: 1280, height: 800 }, "light"], [{ width: 375, height: 812 }, "light"], [{ width: 375, height: 812 }, "dark"], [{ width: 1280, height: 800 }, "dark"]];
  // Records in the page the moment a text first appears, so a slow poll from
  // here does not blur the timing of the 6 s fallback.
  const marcarCuandoAparezca = (run, texto) => run((texto) => {
    const f = window.t16;
    f.vistoEn = null;
    const mirar = () => {
      if (f.vistoEn === null && document.body.innerText.includes(texto)) {
        f.vistoEn = performance.now();
        observador.disconnect();
      }
    };
    const observador = new MutationObserver(mirar);
    observador.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, texto);
  const vistoEn = (run) => run(() => window.t16.vistoEn);

  for (const [vp, theme] of VIEWS) {
    await scenario("E1 B's chat: profile, sale, product, report and the notice open the sheet; nothing runs as A", { viewport: vp, theme }, async ({ page, state }) => {
      await expect(page.getByText("Respondes como Tacos Lupe", { exact: true })).toBeVisible();
      assert.equal(await page.locator('a[href^="/vendedor/"]').count(), 0, "no profile link as the active account");
      const perfil = page.getByRole("button", { name: "Ver perfil de Ana López" });
      const venta = page.getByRole("button", { name: "Confirmar venta" });
      const productoBoton = page.getByRole("button", { name: "Cambiar producto" });
      const reportar = page.getByRole("button", { name: "Reportar mensaje" });
      const aviso = page.getByText(AVISO_VENTAS, { exact: true });
      const cambiarAviso = page.getByRole("button", { name: CAMBIAR });
      await expect(aviso).toBeVisible();
      await expect(venta).toBeEnabled();
      await expect(reportar).toHaveCount(3);
      for (const boton of [perfil, venta, productoBoton, cambiarAviso]) await expect(boton).toHaveAttribute("aria-haspopup", "dialog");
      for (const boton of await reportar.all()) await expect(boton).toHaveAttribute("aria-haspopup", "dialog");
      assert.equal(await page.locator('[aria-haspopup="menu"]').count(), 0, "no ReportMenuButton");
      assert.equal(await page.getByRole("button", { name: "Abrir historial de ventas del chat" }).count(), 0, "no Historial");
      // R8: the intent and the sale proposal are plain read-only text.
      await expect(page.getByText(INTENCION, { exact: true })).toBeVisible();
      await expect(page.getByText(PROPUESTA, { exact: true })).toBeVisible();
      assert.equal(await page.getByText("Consultando operación…").count(), 0, "no operation placeholder");
      assert.equal(await sinDesbordeHorizontal(page), true, "no horizontal overflow");
      assert.equal(await fits(cambiarAviso, vp), true, "«Cambiar a» on screen");
      assert.ok((await cambiarAviso.boundingBox()).height >= 44, "44 px touch target (Cambiar a)");
      // Fix round 1: the panel's «Cambiar a» text reaches WCAG AA (4.5:1) in light and dark.
      const contraste = await contrasteDe(cambiarAviso);
      console.log(`     contrast «${CAMBIAR}» ${vp.width}x${vp.height} ${theme}: ${contraste.ratio.toFixed(2)}:1 (text ${contraste.texto} on ${contraste.fondo}, ${contraste.letra}; ${Math.round((await cambiarAviso.boundingBox()).height)} px tall)`);
      assert.ok(contraste.ratio >= 4.5, `«Cambiar a» contrast ${contraste.ratio.toFixed(2)}:1 is under 4.5:1 (${vp.width}x${vp.height} ${theme})`);
      await shot(page, "chat-b-" + tag(vp, theme));
      const entradas = [["perfil", perfil], ["venta", venta], ["producto", productoBoton], ["reportar", reportar.first()], ["aviso", cambiarAviso]];
      for (const [nombre, entrada] of entradas) {
        await entrada.click();
        const dialogo = hoja(page);
        await expect(dialogo, nombre).toBeVisible();
        const cambiar = dialogo.getByRole("button", { name: CAMBIAR });
        const cancelar = dialogo.getByRole("button", { name: "Cancelar" });
        await expect(cambiar).toBeEnabled();
        await expect(cancelar).toBeEnabled();
        if (nombre === "perfil") {
          await page.waitForTimeout(300);
          for (const boton of [cambiar, cancelar]) {
            assert.equal(await fits(boton, vp), true, "sheet button on screen");
            assert.ok((await boton.boundingBox()).height >= 44, "44 px touch target (sheet)");
          }
          await shot(page, "hoja-" + tag(vp, theme));
        }
        if (nombre === "producto") await page.keyboard.press("Escape");
        else await cancelar.click();
        await expect(dialogo).toHaveCount(0);
        await expect(entrada, "focus returns to " + nombre).toBeFocused();
      }
      const s = await state();
      assert.deepEqual(s.acciones, [], "no server action ran (operations, selector, sale form, ...)");
      assert.deepEqual(s.cambios, [], "Cancel and Escape never switch");
      assert.deepEqual(s.nav, [], "no navigation");
      assert.deepEqual(s.fetches, [], "fetch spy: nothing, so no /api/reports");
      assert.equal(s.leerHook.conCuenta, true, "B's own read receipt");
      assert.ok(s.events.includes("etiquetas:" + B), "the client's labels are B's own");
      assert.equal(s.createClientCalls, 0, "the cookie client is not used by the chat");
      assert.ok(!s.events.some((e) => e.endsWith(":" + A)), "the active account is never asked");
    });
  }

  await scenario("E2 a successful switch: borrarPista, router.refresh, then router.replace(/chat/<id>) 50 ms later", {}, async ({ page, state }) => {
    await page.getByRole("button", { name: "Ver perfil de Ana López" }).click();
    await hoja(page).getByRole("button", { name: CAMBIAR }).click();
    await expect.poll(async () => (await state()).nav.length).toBe(2);
    const s = await state();
    assert.ok(s.events.includes("cambiarACuenta:" + B + ":puerto-real"), "cambiarACuenta(destino from the vault, puertoCambioReal())");
    assert.deepEqual(s.cambios, [B]);
    assert.deepEqual(s.nav.map((n) => n.op + (n.url ? ":" + n.url : "")), ["refresh", "replace:/chat/" + CHAT]);
    assert.ok(s.nav[1].t - s.nav[0].t >= 45, "replace 50 ms after refresh: " + (s.nav[1].t - s.nav[0].t));
    assert.equal(s.pista, null, "the hint is gone (borrarPista)");
    await expect(hoja(page)).toHaveCount(0);
    assert.deepEqual(s.acciones, []);
    assert.ok(!s.events.includes("pedirRegistroPush"));
  });

  await scenario("E3 in flight: one call, the sheet can close, the late failure arrives by toast", {}, async ({ page, state, run }) => {
    await run(() => { window.t16.resultadoCambio = () => new Promise((resolver) => { window.t16.soltarCambio = resolver; }); });
    await page.getByRole("button", { name: "Confirmar venta" }).click();
    const cambiar = hoja(page).getByRole("button", { name: CAMBIAR });
    await cambiar.click();
    await expect(cambiar).toBeDisabled();
    await cambiar.evaluate((el) => el.click());
    assert.deepEqual((await state()).cambios, [B], "a second tap does not switch again");
    await hoja(page).getByRole("button", { name: "Cancelar" }).click();
    await expect(hoja(page)).toHaveCount(0);
    await run(() => window.t16.soltarCambio({ ok: false, motivo: "red", mensaje: "Sin conexión. Inténtalo de nuevo." }));
    await expect.poll(async () => (await state()).toasts).toEqual(["error:Sin conexión. Inténtalo de nuevo."]);
    const s = await state();
    assert.equal(count(s.events, "pedirRegistroPush"), 1, "push registration asked again");
    assert.deepEqual(s.nav, []);
    assert.equal(s.pista, B, "the hint stays");
  });

  await scenario("E4 failures with the sheet open: the message in the sheet; en_curso shows its text and does not ask for push", {}, async ({ page, state, run }) => {
    await run(() => { window.t16.resultadoCambio = () => Promise.resolve({ ok: false, motivo: "red", mensaje: "Sin conexión. Inténtalo de nuevo." }); });
    await page.getByRole("button", { name: "Cambiar producto" }).click();
    await hoja(page).getByRole("button", { name: CAMBIAR }).click();
    await expect(hoja(page).getByRole("alert")).toHaveText("Sin conexión. Inténtalo de nuevo.");
    await shot(page, "hoja-error-1280");
    await hoja(page).getByRole("button", { name: "Cancelar" }).click();
    await expect(hoja(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Cambiar producto" }).click();
    await expect(hoja(page)).toBeVisible();
    assert.equal(await hoja(page).getByRole("alert").count(), 0, "each opening starts clean");
    await run(() => { window.t16.resultadoCambio = () => Promise.resolve({ ok: false, motivo: "en_curso", mensaje: "Ya hay un cambio en curso." }); });
    await hoja(page).getByRole("button", { name: CAMBIAR }).click();
    await expect(hoja(page).getByRole("alert")).toHaveText("Ya hay un cambio en curso.");
    const s = await state();
    assert.equal(count(s.events, "pedirRegistroPush"), 1, "only the «red» failure asks for push again");
    assert.deepEqual(s.toasts, []);
    assert.deepEqual(s.nav, []);
  });

  await scenario("E5 sin_sesion: toast and /login", {}, async ({ page, state, run }) => {
    await run(() => { window.t16.resultadoCambio = () => Promise.resolve({ ok: false, motivo: "sin_sesion", mensaje: "Tu sesión venció. Vuelve a entrar." }); });
    await page.getByRole("button", { name: "Ver perfil de Ana López" }).click();
    const navegada = page.waitForURL("https://t16.invalid/login");
    await hoja(page).getByRole("button", { name: CAMBIAR }).click();
    await navegada;
    assert.equal(new URL(page.url()).pathname, "/login");
  });

  for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
    await scenario("E6 the account is no longer in the vault: «Esa cuenta ya no está en este dispositivo.», no switch", { modo: "hoja", vault: [cuenta(A, "Pedro Prueba", 3)], viewport }, async ({ page, state, viewport: vp }) => {
      await hoja(page).getByRole("button", { name: CAMBIAR }).click();
      await expect(hoja(page).getByRole("alert")).toHaveText(YA_NO_ESTA);
      const s = await state();
      assert.deepEqual(s.cambios, []);
      assert.ok(!s.events.includes("pedirRegistroPush"));
      assert.equal(await fits(hoja(page).getByRole("alert"), vp), true);
      await shot(page, "hoja-ya-no-esta-" + vp.width);
    });
  }

  await scenario("E7 A's chat (no provider) keeps today's paths: link, Historial, menu, operations, selector; the fetch spy sees /api/reports there", { modo: "activa", pista: null, allowNetwork: ["/api/reports"] }, async ({ page, state }) => {
    const enlace = page.locator(`a[href="/vendedor/${OTRO}"]`);
    await expect(enlace).toHaveAttribute("aria-label", "Ver perfil de Ana López");
    assert.equal(await enlace.getAttribute("aria-haspopup"), null);
    await expect(page.getByRole("button", { name: "Confirmar venta" })).toBeEnabled();
    assert.equal(await page.getByRole("button", { name: "Confirmar venta" }).getAttribute("aria-haspopup"), null);
    await expect(page.getByRole("button", { name: "Abrir historial de ventas del chat" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reportar mensaje" })).toHaveCount(3);
    for (const boton of await page.getByRole("button", { name: "Reportar mensaje" }).all()) await expect(boton).toHaveAttribute("aria-haspopup", "menu");
    assert.equal(await page.getByText(AVISO_VENTAS).count(), 0);
    await expect(page.getByText("Consultando operación…")).toHaveCount(2);
    let s = await state();
    assert.ok(s.acciones.includes("leerOperaciones"), "operations are fetched as today");
    await page.getByRole("button", { name: "Cambiar producto" }).click();
    await expect.poll(async () => (await state()).acciones.includes("leerCatalogo")).toBe(true);
    assert.equal(await hoja(page).count(), 0, "no switch sheet in A's chat");
    await page.getByRole("button", { name: "Reportar mensaje" }).first().click();
    await page.getByRole("menuitem", { name: "Reportar mensaje" }).click();
    await page.getByRole("radio").first().check();
    await page.getByRole("button", { name: "Enviar reporte" }).click();
    await expect.poll(async () => (await state()).fetches).toEqual(["/api/reports"]);
    s = await state();
    assert.equal(s.leerHook.conCuenta, false, "A's read receipt goes the cookie way");
  });

  // What a finger finds around each button, not the box it paints: 26 px that are touched in 44.
  const CORTOS = ["Hola", "Ok", "¿A qué hora?", "Paso por ella en la tarde, si todavía la tienes guardada", "Sí", "Gracias"];
  for (const modo of ["cascaron", "activa"]) for (const [vp, theme] of VIEWS.slice(0, 2)) {
    await scenario(`E12 one-line messages in a row (${modo}): each «Reportar mensaje» is touched in 44 px of its own, covers no message and moves nothing`, { modo, pista: modo === "activa" ? null : B, viewport: vp, theme, ademas: CORTOS }, async ({ page }) => {
      const reportar = page.getByRole("button", { name: "Reportar mensaje" });
      await expect(reportar).toHaveCount(3 + CORTOS.length);
      const zonas = await reportar.evaluateAll(zonasParaTocar);
      assert.deepEqual(faltaZona(zonas), [], "44 px touch target, and nothing on top of it");
      assert.deepEqual(zonas.filter(({ seVe }) => seVe > 26.5), [], "it still paints 26 px");
      const tapados = await page.locator("[data-message-id] p").evaluateAll((textos) => textos.filter((texto) => {
        texto.scrollIntoView({ block: "center", behavior: "instant" });
        const r = texto.getBoundingClientRect();
        return [[r.left + 1, r.top + 1], [r.right - 1, r.top + 1], [r.left + 1, r.bottom - 1], [r.right - 1, r.bottom - 1]].some(([x, y]) => document.elementFromPoint(x, y)?.closest("button"));
      }).map((texto) => texto.textContent));
      assert.deepEqual(tapados, [], "no message under a button");
      // Where everything is with the list at the end, and how much the list scrolls.
      const cajas = () => page.evaluate(() => {
        const listas = [...document.querySelectorAll("#root .overflow-y-auto")];
        for (const lista of listas) lista.scrollTop = lista.scrollHeight;
        return [...listas.map((lista) => lista.scrollWidth + "x" + lista.scrollHeight), ...[...document.querySelectorAll("#root *")].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(" "); })];
      });
      const conZona = await cajas();
      await reportar.evaluateAll((botones) => botones.forEach((boton) => boton.classList.remove("relative", ...[...boton.classList].filter((clase) => clase.startsWith("after:")))));
      assert.equal(faltaZona(await reportar.evaluateAll(zonasParaTocar)).length, zonas.length, "without it, 26 px");
      assert.deepEqual(await cajas(), conZona, "the zone moves nothing");
    });
  }

  const domDe = async (version) => {
    let html = "";
    // One account: with two, A's header also says «Respondes como», which master does not have.
    await scenario("E8 A's chat renders (" + version + ")", { modo: "activa", pista: null, vault: [cuenta(A, "Pedro Prueba", 3)], version }, async ({ page, state }) => {
      await expect(page.getByRole("button", { name: "Confirmar venta" })).toBeEnabled();
      await expect.poll(async () => (await state()).acciones.filter((a) => a === "leerOperaciones").length).toBeGreaterThan(1);
      await page.waitForTimeout(200);
      html = await page.evaluate(() => document.getElementById("root").innerHTML);
    });
    return html;
  };
  // glisse numbers its SVG filters with a module counter that depends on mount
  // timing, and paints the rim as a PNG of the measured box: neither is markup.
  const sinRuidoDeGlisse = (html) => html
    .replace(/glisse-backdrop-\d+/g, "glisse-backdrop-N")
    .replace(/url\((?:&quot;|")?data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+(?:&quot;|")?\)/g, "url(DATA)");
  const primeraDiferencia = (a, b) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return "first difference at " + i + "\n  actual: " + a.slice(Math.max(0, i - 120), i + 200) + "\n  base:   " + b.slice(Math.max(0, i - 120), i + 200);
  };
  if (conE8) {
    const crudoBase = await domDe("base");
    const crudoActual = await domDe("actual");
    const domBase = sinRuidoDeGlisse(crudoBase);
    const domActual = sinRuidoDeGlisse(crudoActual);
    assert.ok(domBase.length > 1000);
    assert.ok(domActual === domBase, "A's chat: the same DOM as master " + MASTER_FUSIONADO + "; " + primeraDiferencia(domActual, domBase));
    passed++;
    console.log("ok   E8 A's chat DOM is identical to master " + MASTER_FUSIONADO + " (" + domActual.length + " chars" + (crudoActual === crudoBase ? ", byte for byte" : ", glisse ids and rim images normalized") + ")");
  }

  await scenario("E9 the keychain says «activa» and the session is B: «Comprobando la cuenta», refresh; 6 s without replacement → «Reintentar»", { cfg: { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: null, token: "activa" } }, session: { user: { id: B } } }, async ({ page, state, run }) => {
    await expect(page.getByRole("status").filter({ hasText: "Comprobando la cuenta" })).toHaveCount(1);
    await marcarCuandoAparezca(run, "Reintentar");
    assert.equal(await page.getByRole("status").filter({ hasText: "Abriendo la conversación" }).count(), 0, "its own screen-reader text");
    await expect.poll(async () => (await state()).nav.length).toBe(1);
    let s = await state();
    assert.equal(s.nav[0].op, "refresh");
    assert.ok(s.events.indexOf("getSession") >= 0 && s.events.indexOf("getSession") > s.events.indexOf("token:" + B), "the session is asked after the keychain");
    const reintentar = page.getByRole("button", { name: "Reintentar" });
    await expect(reintentar).toBeVisible({ timeout: 30000 });
    const espera = (await vistoEn(run)) - s.nav[0].t;
    assert.ok(espera >= 6000 && espera < 8000, "fallback after ESPERA_DEL_REFRESCO_MS: " + Math.round(espera));
    // The next round opens once the keychain renews B again.
    await run(({ B }) => { window.t16.cfg[B] = { participa: "participa", cargarSiempre: "ok", realtimeToken: "rt-b" }; }, { B });
    await reintentar.click();
    await expect(page.getByText("Respondes como Tacos Lupe", { exact: true })).toBeVisible();
    s = await state();
    assert.equal(s.nav.length, 1, "no second refresh");
    assert.deepEqual(s.acciones, []);
  });

  await scenario("E9b the keychain says «activa» but the session is not B: «Reintentar» right away, no refresh", { cfg: { [B]: { participa: "participa", cargarSiempre: "ok", realtimeToken: null, token: "activa" } }, session: { user: { id: A } } }, async ({ page, state }) => {
    await expect(page.getByRole("button", { name: "Reintentar" })).toBeVisible();
    const s = await state();
    assert.deepEqual(s.nav, []);
    assert.ok(s.events.includes("getSession"));
  });

  await scenario("E9c probe error and the keychain says «activa» (no hint): same path, refresh", { pista: null, cfg: { [B]: { participa: "error", token: "activa" } }, session: { user: { id: B } } }, async ({ page, state }) => {
    await expect(page.getByRole("status").filter({ hasText: "Comprobando la cuenta" })).toHaveCount(1);
    await expect.poll(async () => (await state()).nav.map((n) => n.op)).toEqual(["refresh"]);
  });

  await scenario("E10 B leaves the vault with the session already B: «Comprobando la cuenta», refresh; 6 s without replacement → «ya no está»", { session: { user: { id: B } } }, async ({ page, state, run }) => {
    await expect(page.getByText("Respondes como Tacos Lupe", { exact: true })).toBeVisible();
    await marcarCuandoAparezca(run, YA_NO_ESTA);
    await run(({ B }) => window.t16.boveda.quitarCuenta(B), { B });
    await expect(page.getByRole("status").filter({ hasText: "Comprobando la cuenta" })).toHaveCount(1);
    assert.equal(await page.getByRole("status").filter({ hasText: "Abriendo la conversación" }).count(), 0);
    await shot(page, "comprobando-1280");
    await expect.poll(async () => (await state()).nav.length).toBe(1);
    const s = await state();
    assert.equal(s.nav[0].op, "refresh");
    assert.ok(s.events.indexOf("soltar:" + B) < s.events.indexOf("getSession"));
    await expect(page.getByRole("status").filter({ hasText: YA_NO_ESTA })).toBeVisible({ timeout: 30000 });
    const espera = (await vistoEn(run)) - s.nav[0].t;
    assert.ok(espera >= 6000 && espera < 8000, "fallback after ESPERA_DEL_REFRESCO_MS: " + Math.round(espera));
  });

  await scenario("E10b B leaves the vault and the session is A: «ya no está» right away, no refresh", { session: { user: { id: A } } }, async ({ page, state, run }) => {
    await expect(page.getByText("Respondes como Tacos Lupe", { exact: true })).toBeVisible();
    await run(({ B }) => window.t16.boveda.quitarCuenta(B), { B });
    await expect(page.getByRole("status").filter({ hasText: YA_NO_ESTA })).toBeVisible();
    assert.deepEqual((await state()).nav, []);
  });

  const RAPIDAS = ["Entregas", "Garantía", "Horario", "Mayoreo", "Pagos", "Tallas", "Ubicación"].map((nombre, i) => ({ id: "r" + i, nombre, texto: "Texto de " + nombre + "." }));
  for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
    await scenario("E11 quick replies: B's own; the chosen one waits in the box with the focus; the arrows keep the marked one in sight", { viewport, cfg: { [B]: { ...CFG_B_OK[B], rapidas: RAPIDAS } } }, async ({ page, state }) => {
      const caja = page.getByPlaceholder("Escribe como Tacos Lupe");
      const lista = page.getByRole("dialog", { name: "Respuestas rápidas" });
      await page.getByRole("button", { name: "Respuestas rápidas", exact: true }).click();
      await lista.getByRole("button", { name: /^Horario/ }).click();
      await expect(lista).toHaveCount(0);
      await expect(caja).toHaveValue("Texto de Horario.");
      // The sheet gives the focus back to its button when it leaves the page; the box takes it after that.
      await expect(caja).toBeFocused();

      await caja.fill("/");
      const marcada = page.getByRole("option", { selected: true });
      await expect(marcada).toContainText("Entregas");
      for (let i = 1; i < RAPIDAS.length; i++) await caja.press("ArrowDown");
      await expect(marcada).toContainText("Ubicación");
      const cabe = await marcada.evaluate((opcion) => {
        const [o, l] = [opcion, opcion.parentElement].map((e) => e.getBoundingClientRect());
        return o.top >= l.top && o.bottom <= l.bottom;
      });
      assert.equal(cabe, true, "the marked reply is in sight");
      await caja.press("Enter");
      await expect(caja).toHaveValue("Texto de Ubicación.");

      const s = await state();
      assert.deepEqual(s.acciones, [], "nothing was sent");
      assert.ok(s.events.includes("respuestas_rapidas:" + B), "asked as B");
      assert.ok(!s.events.some((e) => e.endsWith(":" + A)), "the active account is never asked");
    });
  }

  // ---------------------------------------------------------------------------
  // Task 18b, item 8f. «Volver a Chats» takes its classes from
  // clasesDeBoton("secondary", "lg") instead of a hand-made copy, and both texts
  // of the notice come from PAGINA_NO_CARGO (lib/textos-de-error.ts). The brief:
  // no visual change except the restored hover. Each notice is measured in the
  // shell of 5383bcfd ("antes8f") and in the files on disk ("actual"), with the
  // same CSS for both.
  const CFG_B_ERROR = { [B]: { participa: "participa", cargarSiempre: "error", realtimeToken: "synthetic-realtime-b" } };
  /** What the eye sees of the link, plus its transition, which only Button has. */
  const estiloDe = (locator) => locator.evaluate((a) => {
    const e = getComputedStyle(a);
    return {
      display: e.display, alignItems: e.alignItems, justifyContent: e.justifyContent, height: e.height, paddingLeft: e.paddingLeft, paddingRight: e.paddingRight,
      borderRadius: e.borderTopLeftRadius, backgroundColor: e.backgroundColor, color: e.color, fontFamily: e.fontFamily, fontSize: e.fontSize, fontWeight: e.fontWeight,
      lineHeight: e.lineHeight, boxShadow: e.boxShadow, cursor: e.cursor, textDecoration: e.textDecorationLine, transition: e.transitionProperty + " " + e.transitionDuration,
    };
  });
  /** Every box of the notice, to a tenth of a pixel. */
  const cajasDelAviso = (page) => page.locator("section").first().evaluate((aviso) => [aviso, ...aviso.querySelectorAll("h1, p, button, a")].map((n) => {
    const r = n.getBoundingClientRect();
    return n.tagName.toLowerCase() + " " + [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(",");
  }));
  /** The shadow of Button's secondary hover as this page computes it: inset 0 0 0 1px var(--brand-tint-strong). */
  const sombraDelHover = (page) => page.evaluate(() => {
    const muestra = document.createElement("div");
    muestra.style.boxShadow = "inset 0 0 0 1px var(--brand-tint-strong)";
    document.body.append(muestra);
    const sombra = getComputedStyle(muestra).boxShadow;
    muestra.remove();
    return sombra;
  });
  async function medirVolver(page, nombre) {
    const enlace = page.getByRole("link", { name: VOLVER });
    await expect(enlace).toBeVisible();
    await expect(enlace).toHaveAttribute("href", "/chat");
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    const reposo = await estiloDe(enlace);
    const cajas = await cajasDelAviso(page);
    await shot(page, nombre);
    await enlace.hover();
    // Button's transition lasts 150 ms: read once it is over.
    await page.waitForTimeout(400);
    const encima = await estiloDe(enlace);
    await shot(page, nombre + "-hover");
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    const despues = await estiloDe(enlace);
    return { reposo, cajas, encima, despues, esperada: await sombraDelHover(page) };
  }
  const sinTransicion = ({ transition, ...resto }) => resto;
  // Tailwind 4 writes box-shadow as five layers (inset shadow, inset ring, ring
  // offset, ring, shadow); the unused ones compute to transparent and zero.
  const capasVisibles = (sombra) => sombra.split(/,(?![^(]*\))/).map((capa) => capa.trim())
    .filter((capa) => capa !== "rgba(0, 0, 0, 0) 0px 0px 0px 0px").join(", ");
  function compararVolver(medidas, donde) {
    const { antes8f: antes, actual } = medidas;
    assert.deepEqual(sinTransicion(actual.reposo), sinTransicion(antes.reposo), donde + ": «Volver a Chats» at rest looks as before 8f");
    assert.deepEqual(actual.cajas, antes.cajas, donde + ": every box of the notice where it was");
    assert.equal(antes.encima.boxShadow, antes.reposo.boxShadow, donde + ": before 8f the hover did nothing");
    assert.notEqual(actual.encima.boxShadow, actual.reposo.boxShadow, donde + ": the hover is back");
    assert.equal(capasVisibles(actual.encima.boxShadow), actual.esperada, donde + ": Button's secondary hover, inset 1px --brand-tint-strong");
    assert.equal(actual.despues.boxShadow, actual.reposo.boxShadow, donde + ": and it leaves with the pointer");
    console.log(`     ${donde}: shadow at rest «${capasVisibles(actual.reposo.boxShadow)}», on hover «${capasVisibles(actual.encima.boxShadow)}»; transition «${antes.reposo.transition}» -> «${actual.reposo.transition}»`);
  }

  for (const [vp, theme] of VIEWS) {
    const medidas = {};
    for (const version of ["antes8f", "actual"]) {
      await scenario(`F1 item 8f: the chat could not open: the notice and «Volver a Chats» (${version})`, { version, cfg: structuredClone(CFG_B_ERROR), viewport: vp, theme }, async ({ page, state }) => {
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(NO_CARGO);
        await expect(page.getByRole("status").filter({ hasText: NO_CARGO_DETALLE })).toHaveText(NO_CARGO_DETALLE);
        await expect(page.getByRole("button", { name: "Reintentar" })).toBeVisible();
        assert.equal(await sinDesbordeHorizontal(page), true, "no horizontal overflow");
        medidas[version] = await medirVolver(page, `f1-no-cargo-${tag(vp, theme)}-${version}`);
        const s = await state();
        assert.deepEqual(s.nav, []);
        assert.deepEqual(s.acciones, []);
      });
    }
    if (medidas.antes8f && medidas.actual) {
      compararVolver(medidas, `F1 ${vp.width}x${vp.height} ${theme}`);
      passed++;
      console.log(`ok   F1 item 8f: the notice as in 5383bcfd, plus the hover (${vp.width}x${vp.height} ${theme})`);
    }
  }

  for (const vp of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
    const medidas = {};
    for (const version of ["antes8f", "actual"]) {
      await scenario(`F2 item 8f: «${YA_NO_ESTA}» and «Volver a Chats» (${version})`, { version, session: { user: { id: A } }, viewport: vp }, async ({ page, run }) => {
        await expect(page.getByText(ABIERTO_COMO_B, { exact: true })).toBeVisible();
        await run(({ B }) => window.t16.boveda.quitarCuenta(B), { B });
        await expect(page.getByRole("status").filter({ hasText: YA_NO_ESTA })).toBeVisible();
        medidas[version] = await medirVolver(page, `f2-ya-no-esta-${vp.width}-${version}`);
      });
    }
    if (medidas.antes8f && medidas.actual) {
      compararVolver(medidas, `F2 ${vp.width}x${vp.height} light`);
      passed++;
      console.log(`ok   F2 item 8f: the notice as in 5383bcfd, plus the hover (${vp.width}x${vp.height} light)`);
    }
  }

  // ---------------------------------------------------------------------------
  // Task 18b, item 8g. B's chat is open in this tab as another account, and B
  // becomes the main session in another tab. The brief's first check: does
  // auth-js already tell this tab, and does something already refresh the page?
  // It does. auth-js 2.99.3 posts each auth event to the other tabs of the
  // origin on a BroadcastChannel named after its storage key, and those tabs
  // fire onAuthStateChange with it. The marketplace layout's SessionDataProvider
  // answers an event for a user other than the page's own (A), except
  // INITIAL_SESSION and except while THIS tab marks its own switch, with
  // cache.clear() and window.location.replace("/"). So nothing in the app
  // changes: G1 and G2 pin that, and G0 shows that the shell alone does not
  // react, so the reaction is the provider's. The change is seen from the event
  // itself: the keychain is never asked.
  const usuarioDelJwt = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")).sub;
  async function abrirOtraPestana(context) {
    const otra = await context.newPage();
    const registro = [], errores = [];
    otra.on("pageerror", (e) => errores.push(e.message));
    otra.on("console", (m) => { if (m.type() === "error") errores.push(m.text()); });
    await otra.route("**/*", async (route) => {
      const request = route.request();
      if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: HTML });
      const url = new URL(request.url());
      if (request.method() === "GET" && url.pathname === "/auth/v1/user") {
        const id = usuarioDelJwt((request.headers().authorization ?? "").replace(/^Bearer /, ""));
        registro.push("user:" + id.slice(0, 4));
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id, aud: "authenticated", role: "authenticated", email: id.slice(0, 4) + "@prueba.invalid", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-11-01T10:00:00Z" }) });
      }
      registro.push("abortada:" + request.method() + " " + url.pathname);
      return route.abort();
    });
    await otra.goto("https://t16.invalid/");
    await otra.addScriptTag({ content: (await bundleDe("otra")).js });
    return {
      registro,
      errores,
      /** setSession() in the other tab: its auth-js saves the cookie, emits SIGNED_IN and posts it to the other tabs. */
      entrar: async (userId) => {
        const error = await otra.evaluate((id) => window.t18bOtra.entrar(id), userId);
        assert.equal(error, null, "setSession in the other tab");
      },
    };
  }
  /** This tab's events and router calls, kept in sessionStorage (`persistir`): they outlive the hard navigation. */
  const persistido = (page) => page.evaluate(() => ({
    events: JSON.parse(sessionStorage.getItem("t18b-events") ?? "[]"),
    nav: JSON.parse(sessionStorage.getItem("t18b-nav") ?? "[]"),
  }));
  const delAuth = (events) => events.filter((e) => e.startsWith("auth:"));
  const delCascaron = (events) => events.filter((e) => e === "getSession" || e.startsWith("token:"));
  /** B's chat open as another account, and this tab's client done starting (its INITIAL_SESSION, for A). */
  async function abiertoComoB(page, state) {
    await expect(page.getByText(ABIERTO_COMO_B, { exact: true })).toBeVisible();
    await expect.poll(async () => delAuth((await state()).events)).toContain("auth:INITIAL_SESSION:aaaa");
    const inicio = await state();
    console.log("     this tab's auth events on opening: " + delAuth(inicio.events).join(", "));
    return inicio.events.length;
  }
  // The other tab signs in as A first: this tab then opens with A's cookie, the
  // page's own session, as when the server rendered it for A.
  const conOtraPestana = (extra = {}) => ({
    version: "sesion",
    persistir: true,
    antes: async (context) => {
      const otra = await abrirOtraPestana(context);
      await otra.entrar(A);
      return otra;
    },
    ...extra,
  });

  await scenario("G1 item 8g: SIGNED_IN for A from the other tab does nothing; SIGNED_IN for B: exactly one hard navigation, to /, and nothing from the shell", conOtraPestana(), async ({ page, state, navegaciones, extra: otra }) => {
    const marca = await abiertoComoB(page, state);
    assert.ok((await page.evaluate(() => document.cookie)).includes("sb-t16-auth-token"), "this tab opened with A's session cookie");
    // A signs in again in the other tab (a new tab, a reload): the page's own user.
    await otra.entrar(A);
    await page.waitForTimeout(2000);
    const conA = await state();
    assert.deepEqual(delAuth(conA.events.slice(marca)), ["auth:SIGNED_IN:aaaa"], "auth-js told this tab: SIGNED_IN for A");
    assert.deepEqual(navegaciones, ["/chat/" + CHAT], "SIGNED_IN for A: no navigation");
    await expect(page.getByText(ABIERTO_COMO_B, { exact: true })).toBeVisible();
    assert.deepEqual(conA.nav, [], "SIGNED_IN for A: no router call");
    assert.deepEqual(delCascaron(conA.events.slice(marca)), [], "SIGNED_IN for A: no getSession, no account token");
    // B becomes the main session in the other tab.
    const navegada = page.waitForURL("https://t16.invalid/");
    await otra.entrar(B);
    await navegada;
    await page.waitForTimeout(1500);
    const final = await persistido(page);
    assert.deepEqual(delAuth(final.events.slice(marca)), ["auth:SIGNED_IN:aaaa", "auth:SIGNED_IN:bbbb"], "auth-js told this tab: SIGNED_IN for B");
    assert.deepEqual(navegaciones, ["/chat/" + CHAT, "/"], "SIGNED_IN for B: exactly one hard navigation, to /");
    assert.deepEqual(final.nav, [], "no router.refresh() nor any router call: the shell did not react");
    assert.deepEqual(delCascaron(final.events.slice(marca)), [], "no getSession and no account token, in the callback or after it");
    assert.deepEqual(otra.registro, ["user:aaaa", "user:aaaa", "user:bbbb"], "the other tab: one /auth/v1/user per sign-in, nothing else");
    assert.deepEqual(otra.errores, [], "the other tab: no errors");
    await shot(page, "g1-tras-signed-in-b");
  });

  await scenario("G2 item 8g: SIGNED_IN for C, an account this tab does not hold: the same hard navigation to /", conOtraPestana(), async ({ page, state, navegaciones, extra: otra }) => {
    const marca = await abiertoComoB(page, state);
    const navegada = page.waitForURL("https://t16.invalid/");
    await otra.entrar(C);
    await navegada;
    await page.waitForTimeout(1500);
    const final = await persistido(page);
    assert.deepEqual(delAuth(final.events.slice(marca)), ["auth:SIGNED_IN:cccc"]);
    assert.deepEqual(navegaciones, ["/chat/" + CHAT, "/"], "exactly one hard navigation, to /");
    assert.deepEqual(final.nav, []);
    assert.deepEqual(delCascaron(final.events.slice(marca)), []);
    assert.deepEqual(otra.registro, ["user:aaaa", "user:cccc"]);
    assert.deepEqual(otra.errores, []);
  });

  await scenario("G0 item 8g, control: without SessionDataProvider the shell alone does not react to SIGNED_IN for B", conOtraPestana({ conProveedor: false }), async ({ page, state, navegaciones, extra: otra }) => {
    const marca = await abiertoComoB(page, state);
    await otra.entrar(B);
    await page.waitForTimeout(3000);
    const s = await state();
    assert.deepEqual(delAuth(s.events.slice(marca)), ["auth:SIGNED_IN:bbbb"], "the event reaches this tab");
    assert.deepEqual(navegaciones, ["/chat/" + CHAT], "no navigation");
    await expect(page.getByText(ABIERTO_COMO_B, { exact: true })).toBeVisible();
    assert.deepEqual(s.nav, [], "no router call");
    assert.deepEqual(delCascaron(s.events.slice(marca)), []);
    assert.deepEqual(otra.errores, []);
  });

  await browser.close();
  if (passed === 0) throw new Error("no scenario ran: T18B_SOLO matches nothing");
  console.log(`PASA ${passed} checks; screenshots in ${shots}`);
}

// A failure must exit with code 1 even with the browser open: process.exit ends what would keep Node alive.
main().catch((error) => { console.error(error); process.exit(1); });
