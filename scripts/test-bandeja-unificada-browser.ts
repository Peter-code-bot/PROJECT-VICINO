// @ts-nocheck  (plain JS inside a .ts file: tsx strips it, nothing type-checks it)
/** BandejaUnificada (the inbox of every account on the phone) in Chrome: the
 * wiring that no node test covers. The real component is bundled with esbuild,
 * the real Tailwind CSS is compiled, and it is painted in installed Chrome with
 * the network cut except for a fake PostgREST (and, in two scenarios, a fake
 * /auth/v1/token). Invented data; nothing leaves the machine.
 *
 *   6a  the load effect has no `revision` in its dependencies: 3 revisions during
 *       a load in flight give 1 request, and one re-read afterwards.
 *   6b  a failed load with revisions: it waits for its 30 s retry; and, with a fake
 *       clock, in a long wait one revision brings the retry forward to 30 s, once,
 *       and never a second load (item 17b: the 5 minute timer that the revision
 *       cancels would have fired at about t4+300 s; the scenario runs to t4+312 s).
 *       It also checks that the fake clock moves performance.now(), which the
 *       component and the lock use as their monotonic clock (item 17a).
 *   7   a product with an empty title, and a chat without product: «Chat general».
 *       The last message goes below, in one line; a chat without messages has none.
 *   8   the skeleton while the dormant account has not answered; the empty state of
 *       today when nobody has chats.
 *   4   the skeleton and the rows share their left and right edges.
 *   3   renaming the account during a load does not restart it, and the next notice
 *       carries the new name. NOTE: this scenario's «venció» notice exercises the
 *       inbox's own fallback (its alVencida call). In the real app the notice that
 *       shows comes from the keychain's renovar (lib/cuentas/llavero.ts), which
 *       calls avisarVencida before it returns; the inbox's call only repeats it,
 *       and it is what still covers a keychain that stops notifying. To reach that
 *       fallback the scenario makes the page IGNORE writes to the vault
 *       (Storage.setItem and removeItem of vicino_cuentas_v1), so the inbox is not
 *       unmounted before it can notify. The real app never does that.
 *   2   the skeleton follows the filter.
 *   9   the active account's WhatsApp, Instagram and Messenger conversations:
 *       interleaved by date, with their own label and thread, without a menu, and
 *       counted in «Todas» and in the active account's filter, never in a dormant
 *       one's.
 *   R65 navigator.locks rejects before it runs the task: the dormant account still
 *       loads through the per-tab fallback and Sentry receives candado_rechazo
 *       once. This is the only committed browser check that reaches the real lock
 *       (lib/cuentas/candado.ts), through the real keychain.
 *
 * HOW TO RUN (by hand, not in CI). From the repository root:
 *   pnpm exec tsx scripts/test-bandeja-unificada-browser.ts
 *   T18B_BASE=1 ...        uses bandeja-unificada.tsx and chat-item-card.tsx of
 *                          commit b4a95428 (red on purpose, to see the check bite);
 *   T18B_BASE=<git ref> ...  the same with the files of that ref.
 * Needs installed Chrome (Playwright channel "chrome"), or set
 * VICINO_BROWSER_EXECUTABLE to another binary, for example the headless shell:
 * C:/Users/pc/AppData/Local/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-win64/chrome-headless-shell.exe
 * The scenarios with a fake clock (6b long wait) rely on Playwright's page.clock,
 * which also fakes performance.now(). Screenshots and informe.json go to the OS
 * temp folder (vicino-bandeja-browser).
 *
 * WHAT IT DEPENDS ON. It bundles real sources from strings that tsc does not
 * check. Whoever changes any of these must run it:
 *   - components/chat/bandeja-unificada.tsx: props activa, chatsDeActiva,
 *     externasDeActiva, alOcultarDeActiva, alVencida and vacio (masDeActiva is optional:
 *     here every list is complete); the texts «No pudimos cargar los
 *     chats de <cuenta>. Reintentando.», «Cargando tus chats», «Para <cuenta> · »,
 *     «Chat general»; the role=group aria-label «Filtrar por cuenta»;
 *   - app/(marketplace)/chat/chat-item-card.tsx (its ./actions import is replaced
 *     by a stub with hideChat) and the row links /chat/<id>,
 *     /chat/whatsapp/<id> and /chat/redes/<id>;
 *   - hooks/use-no-leidos-cuentas.ts: NoLeidosCuentasContext with { porCuenta,
 *     revision } (a Map of userId to a counter);
 *   - lib/cuentas (boveda key vicino_cuentas_v1, llavero, candado, puertos,
 *     sesion-aislada) and lib/chat/cargar-lista-de-cuenta.ts;
 *   - the endpoints it fakes: PostgREST /rest/v1/rpc/mis_chats (20261227000600) and
 *     /auth/v1/token. A T18B_BASE older than that function asks for /rest/v1/chats,
 *     which is no longer faked;
 *   - the module paths it replaces by string: next/navigation, next/link,
 *     next/image and @sentry/nextjs (captureException and captureMessage are kept
 *     in window.__sentry; getClient answers, or lib/observability/reportar would
 *     look for the native app's SDK and the notice would be lost).
 *
 * A scenario that no longer holds is a finding, not something to delete.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const lanzarChrome = (chromium) => process.env.VICINO_BROWSER_EXECUTABLE
  ? chromium.launch({ executablePath: process.env.VICINO_BROWSER_EXECUTABLE, headless: true })
  : chromium.launch({ channel: "chrome", headless: true });

async function main() {

  const raiz = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
  const web = `${raiz}/apps/web`;
  const BASE = !!process.env.T18B_BASE;
  // T18B_BASE=1 -> b4a95428; T18B_BASE=<ref git> -> los archivos de ese commit (ROJO de 18b4: 343b8e83).
  const REF_BASE = process.env.T18B_BASE === "1" ? "b4a95428" : process.env.T18B_BASE;
  const salida = path.join(os.tmpdir(), `vicino-bandeja-browser${BASE ? "-base" : ""}`);
  mkdirSync(salida, { recursive: true });
  const req = createRequire(path.join(web, "package.json"));
  const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
  const { chromium } = req("@playwright/test");
  const postcss = req(req.resolve("postcss", { paths: [req.resolve("@tailwindcss/postcss")] }));
  const tailwind = req("@tailwindcss/postcss");

  const ORIGEN = "https://arnes.test";
  const SUPABASE = "https://sintetico.supabase.invalid";
  const A = "00000000-0000-4000-8000-00000000000a";
  const B = "00000000-0000-4000-8000-00000000000b";
  const C = "00000000-0000-4000-8000-00000000000c";
  const D = "00000000-0000-4000-8000-00000000000d";

  const jwt = (sub, vida = 3600) =>
    [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + vida })).toString("base64url"),
      "firma-sintetica",
    ].join(".");
  const TOKEN_B = jwt(B);

  const perfil = (id, nombre) => ({ id, nombre, foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null });
  const PEDRO = perfil(A, "Pedro");
  const LUPE = perfil(B, "Tacos Lupe");
  const ANA = perfil(C, "Ana López");
  const JUAN = perfil(D, "Juan Pérez");
  const chat = (id, comprador, vendedor, updated_at, noComprador, noVendedor, producto, messages = []) => ({
    id, updated_at, no_leidos_comprador: noComprador, no_leidos_vendedor: noVendedor,
    oculto_para_comprador: false, oculto_para_vendedor: false, comprador, vendedor,
    ultimo_producto: producto, deleted_at_comprador: null, deleted_at_vendedor: null, messages,
  });
  // Mas largo que el renglon a 375 px: se recorta con puntos, no baja a otro.
  const MENSAJE_LARGO = "¿Siguen abiertos? Quiero dos órdenes para llevar, una sin cebolla y la otra con todo";
  const DE_A = [chat("c1", PEDRO, ANA, "2026-12-06T10:42:00Z", 2, 0, { titulo: "Bicicleta de montaña" })];
  const DE_B = [
    chat("c2", JUAN, LUPE, "2026-12-06T11:00:00Z", 0, 3, { titulo: "Orden de tacos al pastor" },
      [{ autor_id: D, texto: MENSAJE_LARGO, attachments: [], message_type: "user_text", created_at: "2026-12-06T11:00:00Z" }]),
    // Item 7: un producto con titulo vacio.
    chat("c3", ANA, LUPE, "2026-12-06T09:30:00Z", 0, 1, { titulo: "" }),
    // Y uno sin producto.
    chat("c4", PEDRO, LUPE, "2026-12-05T18:00:00Z", 0, 0, null),
  ];
  // Las conversaciones de otras redes de A, ya como filas (filaDeWhatsApp y
  // filaDeRed). Los nombres y los mensajes son largos: a 375 px se recortan, no
  // empujan la tarjeta.
  const externa = (id, origen, updated_at, unread, nombre, vistaPrevia) => ({
    id, origen, updated_at, unread, productoTitulo: null, otherUser: { id, nombre, foto: null }, vistaPrevia,
  });
  const EXTERNAS = [
    externa("w1", "whatsapp", "2026-12-06T10:50:00Z", 2, "María Fernanda de la Rosa", "¿Siguen abiertos? Quiero dos órdenes para llevar y una sin cebolla"),
    externa("i1", "instagram", "2026-12-06T10:55:00Z", 1, "@panaderia.la.esquina.de.puebla", "Vi su historia, ¿todavía tienen conchas de vainilla para mañana?"),
    externa("m1", "messenger", "2026-12-06T10:45:00Z", 0, "Francisco Javier Hernández", "[foto]"),
  ];
  const RUTA_DE_EXTERNA = { w1: "/chat/whatsapp/w1", i1: "/chat/redes/i1", m1: "/chat/redes/m1" };
  const NOMBRE_DE_EXTERNA = { w1: "WhatsApp", i1: "Instagram", m1: "Messenger" };
  const BOVEDA = [    { userId: A, email: "pedro@correo.invalid", nombre: "Pedro", username: null, foto: null, accessToken: jwt(A), refreshToken: "r-a", ultimoUso: 2000 },
    { userId: B, email: "lupe@correo.invalid", nombre: "Tacos Lupe", username: null, foto: null, accessToken: TOKEN_B, refreshToken: "r-b", ultimoUso: 1000 },
  ];

  const stubs = {
    "next/navigation": "export function useRouter(){return {refresh(){window.__refrescos=(window.__refrescos||0)+1},push(){},replace(){},prefetch(){}}} export function useSearchParams(){return new URLSearchParams()} export function usePathname(){return '/chat'}",
    "next/link": "import React from 'react'; export default function Link({href,children,prefetch,onClick,...resto}){return React.createElement('a',{href,...resto,onClick:(e)=>{if(onClick)onClick(e);e.preventDefault();window.__navego=href}},children)}",
    "next/image": "import React from 'react'; export default function Image({src,alt,width,height,sizes,...resto}){return React.createElement('img',{src,alt,width,height,...resto})}",
    "@sentry/nextjs": "export function captureException(error,contexto){window.__sentry=(window.__sentry||[]).concat([{nombre:error&&error.name,codigo:error&&error.code,contexto}])} export function captureMessage(mensaje,contexto){window.__sentry=(window.__sentry||[]).concat([{mensaje,contexto}])} export function addBreadcrumb(){} export function getClient(){return {}}",
    acciones: "export async function hideChat(){return {success:true}}",
  };
  const DE_LA_BASE = {
    "components/chat/bandeja-unificada.tsx": "apps/web/components/chat/bandeja-unificada.tsx",
    "app/(marketplace)/chat/chat-item-card.tsx": "apps/web/app/(marketplace)/chat/chat-item-card.tsx",
  };
  const plugin = {
    name: "stubs",
    setup(build) {
      build.onResolve({ filter: /^(next\/(navigation|link|image)|@sentry\/nextjs)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      build.onResolve({ filter: /^\.\/actions$/ }, (a) => (a.importer.includes("chat-item-card") ? { path: "acciones", namespace: "stub" } : undefined));
      build.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: stubs[a.path], loader: "js", resolveDir: web }));
      if (BASE) {
        build.onLoad({ filter: /(bandeja-unificada|chat-item-card)\.tsx$/ }, (a) => {
          const relativo = path.relative(web, a.path).split(path.sep).join("/");
          const enGit = DE_LA_BASE[relativo];
          if (!enGit) return undefined;
          const contents = execFileSync("git", ["-C", raiz, "show", `${REF_BASE}:${enGit}`], { encoding: "utf8" });
          return { contents, loader: "tsx", resolveDir: path.dirname(a.path) };
        });
      }
    },
  };

  const entrada = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { BandejaUnificada } from "./components/chat/bandeja-unificada";
  import { NoLeidosCuentasContext } from "./hooks/use-no-leidos-cuentas";
  const d = window.__datos;
  // Estables, como en ChatList: alVencida es el avisar de useVencidas (useCallback sin deps).
  const alOcultarDeActiva = () => {};
  const alVencida = (cuenta) => { window.__vencidas = (window.__vencidas || []).concat([cuenta.nombre]); };
  function Arnes() {
    const [revision, setRevision] = useState(() => new Map());
    window.__subirRevision = (userId) => setRevision((previo) => new Map(previo).set(userId, (previo.get(userId) ?? 0) + 1));
    return React.createElement(NoLeidosCuentasContext.Provider, { value: { porCuenta: new Map(), revision } },
      React.createElement("div", { id: "lista", className: "max-w-2xl mx-auto px-4 pt-2 pb-8 sm:pt-4" },
        React.createElement("h1", { className: "mb-5 font-heading text-2xl font-bold text-[color:var(--fg)]" }, "Mensajes"),
        React.createElement(BandejaUnificada, { activa: d.A, chatsDeActiva: d.deA, externasDeActiva: d.externas, alOcultarDeActiva,
          alVencida, vacio: React.createElement("p", { id: "vacio" }, "Sin conversaciones") })));
  }
  createRoot(document.getElementById("root")).render(React.createElement(Arnes));
  `;

  const { outputFiles } = await esbuild.build({
    stdin: { contents: entrada, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"), plugins: [plugin], logLevel: "error",
    banner: { js: "var process = { env: {} };" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA": '"1"',
      "process.env.NEXT_PUBLIC_SUPABASE_URL": JSON.stringify(SUPABASE),
      "process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY": '"anon-sintetica"',
    },
  });
  const js = outputFiles[0].text;
  process.chdir(web);
  const css = (await postcss([tailwind({ base: web })]).process(readFileSync(path.join(web, "app/globals.css"), "utf8"), { from: path.join(web, "app/globals.css") })).css;

  const navegador = await lanzarChrome(chromium);
  const informe = { modo: BASE ? `base ${REF_BASE}` : "worktree" };
  const fallos = [];
  const espera = (ms) => new Promise((r) => setTimeout(r, ms));
  function comprobar(caso, condicion, detalle) {
    if (!condicion) fallos.push(`${caso}: ${detalle}`);
  }

  // Lo que contesta mis_chats: la lista entera de B, sin otra pagina.
  const contesta = (chats) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ de: B, chats, siguiente: null }) });
  const OK_B = () => contesta(DE_B);
  const VACIA = () => contesta([]);
  const CAIDA = () => ({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "XX000", details: null, hint: null, message: "fallo sintetico" }) });

  /**
   * Abre la bandeja. `postgrest`: "retenida" deja cada peticion de B colgada
   * hasta soltarla desde aqui; si no, la funcion que contesta.
   */
  async function abrir({ ancho = 375, alto = 812, deA = DE_A, externas = [], postgrest, reloj = false, boveda = BOVEDA, authRechaza = false, authRefresca = false, locksRechaza = false }) {
    const authPeticiones = [];
    const contexto = await navegador.newContext({ viewport: { width: ancho, height: alto } });
    const pagina = await contexto.newPage();
    // Reloj falso (18b4): los temporizadores solo corren al avanzarlo (clock.runFor).
    if (reloj) await pagina.clock.install();
    // R65: navigator.locks rechaza antes de conceder, como en un documento inactivo; solo el candado de cuenta (el de auth-js sigue igual).
    // Como texto: tsx anota los nombres de las funciones (__name) y esa ayuda no existe en la pagina.
    if (locksRechaza) await pagina.addInitScript("(function () { var original = navigator.locks.request.bind(navigator.locks); Object.defineProperty(navigator.locks, 'request', { configurable: true, value: function (nombre) { if (typeof nombre === 'string' && nombre.indexOf('vicino-cuenta:') === 0) return Promise.reject(new DOMException('documento inactivo', 'InvalidStateError')); return original.apply(null, arguments); } }); })();");
    const consola = [];
    pagina.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consola.push(`${m.type()}: ${m.text()}`); });
    pagina.on("pageerror", (e) => consola.push(`pageerror: ${e.message}`));
    const peticiones = [];
    const colgadas = [];
    const fuera = [];
    await pagina.routeWebSocket(/.*/, (ws) => ws.close());
    await pagina.route("**/*", async (ruta) => {
      const url = new URL(ruta.request().url());
      if (url.origin === ORIGEN) {
        return ruta.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>` });
      }
      if (url.origin === SUPABASE && url.pathname === "/auth/v1/token" && authRefresca) {
        authPeticiones.push(url.pathname);
        const ahora = Math.floor(Date.now() / 1000);
        return ruta.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          access_token: jwt(B), token_type: "bearer", expires_in: 3600, expires_at: ahora + 3600, refresh_token: "r-b2",
          user: { id: B, aud: "authenticated", role: "authenticated", email: "lupe@correo.invalid", app_metadata: {}, user_metadata: {}, created_at: "2026-11-01T10:00:00Z" },
        }) });
      }
      if (url.origin === SUPABASE && url.pathname === "/auth/v1/token" && authRechaza) {
        authPeticiones.push(url.pathname);
        return ruta.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "invalid_grant", error_description: "Invalid Refresh Token: Refresh Token Not Found" }) });
      }
      if (url.origin === SUPABASE && url.pathname === "/rest/v1/rpc/mis_chats") {
        peticiones.push({ tokenEnUrl: url.href.includes(TOKEN_B), deB: ruta.request().headers()["authorization"] === `Bearer ${TOKEN_B}` });
        if (postgrest === "retenida") return new Promise((soltar) => colgadas.push((respuesta) => soltar(ruta.fulfill(respuesta()))));
        return ruta.fulfill(postgrest());
      }
      fuera.push(url.href);
      return ruta.abort();
    });
    await pagina.goto(ORIGEN + "/");
    await pagina.evaluate(([boveda, datos]) => {
      window.localStorage.setItem("vicino_cuentas_v1", JSON.stringify(boveda));
      window.__datos = datos;
    }, [boveda, { A, deA, externas }]);
    await pagina.addStyleTag({ content: css });
    await pagina.addScriptTag({ content: js });
    const soltarTodas = (respuesta) => { for (const soltar of colgadas.splice(0)) soltar(respuesta); };
    return { contexto, pagina, consola, peticiones, colgadas, soltarTodas, fuera, authPeticiones };
  }

  async function hasta(condicion, ms = 10_000) {
    const limite = Date.now() + ms;
    while (Date.now() < limite) {
      if (await condicion()) return true;
      await espera(50);
    }
    return false;
  }

  async function subirRevision(pagina, veces) {
    for (let i = 0; i < veces; i++) {
      await pagina.evaluate((id) => window.__subirRevision(id), B);
      await espera(150);
    }
  }

  // ---------------------------------------------------------------------------
  // Item 6a: revisiones durante una carga en vuelo.
  // ---------------------------------------------------------------------------
  {
    const caso = "6a revisiones durante la carga";
    const { contexto, pagina, consola, peticiones, colgadas, soltarTodas, fuera } = await abrir({ postgrest: "retenida" });
    await hasta(async () => peticiones.length >= 1);
    await subirRevision(pagina, 3);
    await espera(500);
    const durante = peticiones.length;
    soltarTodas(OK_B);
    const llegaronFilas = await hasta(() => pagina.locator('#lista a[href="/chat/c2"]').count().then((n) => n > 0));
    // La carga marcada sale al terminar la primera.
    await hasta(async () => colgadas.length > 0, 3_000);
    soltarTodas(OK_B);
    await espera(800);
    soltarTodas(OK_B);
    await espera(300);
    const total = peticiones.length;
    informe[caso] = { peticionesDuranteLaCarga: durante, peticionesTotales: total, llegaronFilas, consola, fuera };
    comprobar(caso, durante === 1, `3 revisiones con la carga en vuelo dieron ${durante} peticiones (esperado 1)`);
    comprobar(caso, total === 2, `en total ${total} peticiones (esperado 2: la carga y una relectura)`);
    comprobar(caso, llegaronFilas, "las filas de B no llegaron");
    comprobar(caso, peticiones.every((p) => p.deB && !p.tokenEnUrl), "una peticion sin el token de B en Authorization");
    comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // ---------------------------------------------------------------------------
  // Item 6b (corta): con la primera espera (30 s) una revision no cambia nada.
  // ---------------------------------------------------------------------------
  {
    const caso = "6b caida con revisiones";
    const { contexto, pagina, consola, peticiones, fuera } = await abrir({ postgrest: CAIDA });
    const aviso = await hasta(() => pagina.getByText("No pudimos cargar los chats de Tacos Lupe. Reintentando.").count().then((n) => n > 0));
    const antes = peticiones.length;
    await subirRevision(pagina, 3);
    await espera(1_000);
    const despues = peticiones.length;
    informe[caso] = { aviso, peticionesAntes: antes, peticionesTrasTresRevisiones: despues, consola, fuera };
    comprobar(caso, aviso, "no salio el aviso de reintento");
    comprobar(caso, antes === 1 && despues === 1, `peticiones ${antes} -> ${despues} (esperado 1 -> 1: espera su reintento de 30 s)`);
    // La consola trae el 500 de PostgREST: es el fallo sintetico del caso.
    comprobar(caso, consola.every((linea) => linea.includes("500")), `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // ---------------------------------------------------------------------------
  // Item 1 (R60, 18b4): en una espera larga, una revision adelanta el reintento
  // a 30 s, una sola vez. Reloj falso: 30 s + 60 s + 120 s de fallos llevan a
  // la espera de 5 min.
  // ---------------------------------------------------------------------------
  {
    const caso = "6b espera larga con revisiones";
    const { contexto, pagina, consola, peticiones, fuera } = await abrir({ postgrest: CAIDA, reloj: true });
    // El reloj no se adelanta hasta que la pagina leyo el fallo (sale en la consola)
    // y programo su reintento. Con que la peticion haya salido no basta: en una
    // maquina lenta el adelanto no alcanza ese reintento, y el siguiente lo dispara
    // y en el mismo salto le vence su limite de tiempo, sin llegar a pedir nada.
    const falloLeido = async (cuantos) => {
      await hasta(async () => consola.length >= cuantos);
      await espera(300);
    };
    await falloLeido(1);
    for (const [paso, ms] of [[2, 30_000], [3, 60_000], [4, 120_000]]) {
      await pagina.clock.runFor(ms + 50);
      await falloLeido(paso);
    }
    const antes = peticiones.length; // 4; la siguiente espera es de 5 min
    await pagina.clock.runFor(100_000); // quedan ~200 s: espera larga
    await subirRevision(pagina, 3);
    await espera(300);
    const trasRevisiones = peticiones.length;
    // El reloj falso sigue corriendo en tiempo real entre avances: margen de sobra.
    await pagina.clock.runFor(24_000);
    await espera(300);
    const antesDeLos30 = peticiones.length;
    await pagina.clock.runFor(8_000);
    await hasta(async () => peticiones.length >= antes + 1);
    await espera(500);
    const trasLos30 = peticiones.length;
    // El adelantado fallo: la espera siguiente es el paso siguiente (5 min), no 30 s.
    await pagina.clock.runFor(60_000);
    await espera(400);
    const trasUnMinuto = peticiones.length;
    // 17b (18c1): hasta ~t4+312 s. El temporizador de 5 min que la revision debio
    // cancelar vencia en ~t4+300 s; la espera nueva vence en ~t4+432 s. Si el viejo
    // sigue vivo, aqui sale una segunda carga.
    await pagina.clock.runFor(120_000);
    await espera(500);
    const trasElViejo = peticiones.length;
    // 17a (18c1): el componente mide con performance.now(); el reloj falso tiene que
    // moverlo tambien, o restanteMs no seguiria al tiempo del reloj falso.
    const marcaA = await pagina.evaluate(() => performance.now());
    await pagina.clock.runFor(1_000);
    const marcaB = await pagina.evaluate(() => performance.now());
    informe[caso] = { antes, trasRevisiones, antesDeLos30, trasLos30, trasUnMinuto, trasElViejo, avancePerformanceNow: marcaB - marcaA, consola, fuera };
    comprobar(caso, antes === 4, `peticiones tras 30+60+120 s de fallos: ${antes} (esperado 4)`);
    comprobar(caso, trasRevisiones === antes, `las revisiones cargaron de inmediato: ${antes} -> ${trasRevisiones}`);
    comprobar(caso, antesDeLos30 === antes, `antes de cumplirse los 30 s habia ${antesDeLos30} (esperado ${antes})`);
    comprobar(caso, trasLos30 === antes + 1, `a los 30 s: ${trasLos30} peticiones (esperado ${antes + 1}: una, nunca dos)`);
    comprobar(caso, trasUnMinuto === antes + 1, `un minuto despues del adelantado fallido: ${trasUnMinuto} (esperado ${antes + 1})`);
    comprobar(caso, trasElViejo === antes + 1, `con el reintento viejo ya vencido (~t4+312 s): ${trasElViejo} peticiones (esperado ${antes + 1}: el viejo se cancelo)`);
    comprobar(caso, marcaB - marcaA >= 900 && marcaB - marcaA <= 1_500, `performance.now() avanzo ${marcaB - marcaA} ms con clock.runFor(1000): el reloj falso no lo mueve`);
    comprobar(caso, consola.every((linea) => linea.includes("500")), `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // ---------------------------------------------------------------------------
  // Items 7 y 8: lo que ve la persona, a 375x812 y a 1280x800.
  // ---------------------------------------------------------------------------
  for (const [nombre, ancho, alto] of [["375x812", 375, 812], ["1280x800", 1280, 800]]) {
    {
      const caso = `7 titulo vacio ${nombre}`;
      const { contexto, pagina, consola, fuera } = await abrir({ ancho, alto, postgrest: OK_B });
      await pagina.waitForSelector('#lista a[href="/chat/c3"]', { timeout: 10_000 });
      const lineas = await pagina.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll("#lista a")].map((a) => [a.getAttribute("href"), a.querySelector("p")?.textContent ?? null])),
      );
      const mensajes = await pagina.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll("#lista a")].map((a) => {
          const p = a.querySelectorAll("p")[1];
          return [a.getAttribute("href"), p ? { texto: p.textContent, renglones: Math.round(p.offsetHeight / parseFloat(getComputedStyle(p).lineHeight)) } : null];
        })),
      );
      await pagina.screenshot({ path: path.join(salida, `item7-titulo-vacio-${nombre}.png`), scale: "css" });
      informe[caso] = { lineas, mensajes, consola, fuera };
      comprobar(caso, lineas["/chat/c3"] === "Para Tacos Lupe · Chat general", `titulo vacio: «${lineas["/chat/c3"]}»`);
      comprobar(caso, lineas["/chat/c4"] === "Para Tacos Lupe · Chat general", `sin producto: «${lineas["/chat/c4"]}»`);
      comprobar(caso, lineas["/chat/c2"] === "Para Tacos Lupe · Orden de tacos al pastor", `con producto: «${lineas["/chat/c2"]}»`);
      comprobar(caso, mensajes["/chat/c2"]?.texto === `Último mensaje: ${MENSAJE_LARGO}` && mensajes["/chat/c2"].renglones === 1, `ultimo mensaje: ${JSON.stringify(mensajes["/chat/c2"])}`);
      comprobar(caso, mensajes["/chat/c3"] === null && mensajes["/chat/c4"] === null, `sin mensajes: ${JSON.stringify(mensajes)}`);
      comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
      comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
      await contexto.close();
    }
    {
      const caso = `8 esqueleto mientras la dormida no contesta ${nombre}`;
      const { contexto, pagina, consola, peticiones, soltarTodas, fuera } = await abrir({ ancho, alto, deA: [], postgrest: "retenida" });
      await hasta(async () => peticiones.length >= 1);
      // El esqueleto aparece a los 200 ms (Envoltorio de loading-skeletons.tsx).
      await espera(700);
      const mientras = await pagina.evaluate(() => ({
        esqueleto: document.querySelector('#lista [role="status"]')?.textContent ?? null,
        filasDeEsqueleto: document.querySelectorAll("#lista .skeleton.rounded-full").length,
        vacio: !!document.querySelector("#vacio"),
        filtros: !!document.querySelector('[role=group][aria-label="Filtrar por cuenta"]'),
      }));
      await pagina.screenshot({ path: path.join(salida, `item8-esqueleto-${nombre}.png`), scale: "css" });
      soltarTodas(OK_B);
      await pagina.waitForSelector('#lista a[href="/chat/c2"]', { timeout: 10_000 });
      const despues = await pagina.evaluate(() => ({
        esqueleto: document.querySelector('#lista [role="status"]')?.textContent ?? null,
        vacio: !!document.querySelector("#vacio"),
      }));
      await pagina.screenshot({ path: path.join(salida, `item8-filas-${nombre}.png`), scale: "css" });
      informe[caso] = { mientras, despues, consola, fuera };
      comprobar(caso, mientras.esqueleto === "Cargando tus chats", `mientras carga: status «${mientras.esqueleto}»`);
      comprobar(caso, mientras.filasDeEsqueleto > 0 && !mientras.vacio && mientras.filtros, `mientras carga: ${JSON.stringify(mientras)}`);
      comprobar(caso, despues.esqueleto === null && !despues.vacio, `con filas: ${JSON.stringify(despues)}`);
      comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
      comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
      await contexto.close();
    }
  }

  // Item 8: si la dormida contesta sin chats y la activa no tiene, sale el vacio de hoy.
  {
    const caso = "8 sin chats en ninguna cuenta";
    const { contexto, pagina, consola, fuera } = await abrir({ deA: [], postgrest: VACIA });
    const vacio = await hasta(() => pagina.locator("#vacio").count().then((n) => n > 0));
    const esqueleto = await pagina.locator('#lista [role="status"]').count();
    informe[caso] = { vacio, esqueleto, consola, fuera };
    comprobar(caso, vacio && esqueleto === 0, `vacio ${vacio}, esqueletos ${esqueleto}`);
    comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // Item 4 (18b4, M4): el esqueleto y las filas comparten bordes izquierdo y
  // derecho, a 375x812 y 1280x800, en claro y en oscuro.
  for (const [nombre, ancho, alto] of [["375x812", 375, 812], ["1280x800", 1280, 800]]) {
    for (const tema of ["claro", "oscuro"]) {
      const caso = `4 esqueleto alineado con las filas ${nombre} ${tema}`;
      const { contexto, pagina, consola, peticiones, soltarTodas, fuera } = await abrir({ ancho, alto, deA: [], postgrest: "retenida" });
      if (tema === "oscuro") await pagina.evaluate(() => document.documentElement.classList.add("dark"));
      await hasta(async () => peticiones.length >= 1);
      await espera(700);
      const bordes = (selector) => pagina.evaluate((s) => {
        const r = document.querySelector(s)?.getBoundingClientRect();
        return r ? { izq: Math.round(r.left * 10) / 10, der: Math.round(r.right * 10) / 10 } : null;
      }, selector);
      // La tarjeta es el padre del avatar del esqueleto.
      const tarjetaReal = await pagina.evaluate(() => {
        const r = document.querySelector("#lista .skeleton.rounded-full")?.parentElement?.getBoundingClientRect();
        return r ? { izq: Math.round(r.left * 10) / 10, der: Math.round(r.right * 10) / 10 } : null;
      });
      await pagina.screenshot({ path: path.join(salida, `item4-esqueleto-${nombre}-${tema}.png`), scale: "css" });
      soltarTodas(OK_B);
      await pagina.waitForSelector('#lista a[href="/chat/c2"]', { timeout: 10_000 });
      const fila = await bordes('#lista a[href="/chat/c2"]');
      await pagina.screenshot({ path: path.join(salida, `item4-filas-${nombre}-${tema}.png`), scale: "css" });
      informe[caso] = { tarjeta: tarjetaReal, fila, consola, fuera };
      comprobar(caso, tarjetaReal && fila && tarjetaReal.izq === fila.izq && tarjetaReal.der === fila.der,
        `bordes de la tarjeta ${JSON.stringify(tarjetaReal)} y de la fila ${JSON.stringify(fila)}`);
      comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
      comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
      await contexto.close();
    }
  }

  // Item 3 (18b4, M5): renombrar la cuenta durante la carga no la reinicia, y el
  // aviso siguiente lleva el nombre nuevo. La carga termina en 401 y el /token
  // rechaza el refresh: la bandeja avisa «vencida» con el nombre que tiene.
  {
    const caso = "3 renombrar durante la carga";
    const { contexto, pagina, consola, peticiones, soltarTodas, fuera, authPeticiones } = await abrir({ postgrest: "retenida", authRechaza: true });
    await hasta(async () => peticiones.length >= 1);
    await pagina.evaluate((boveda) => {
      window.localStorage.setItem("vicino_cuentas_v1", JSON.stringify(boveda));
      window.dispatchEvent(new StorageEvent("storage", { key: "vicino_cuentas_v1" }));
    }, BOVEDA.map((c) => (c.userId === B ? { ...c, nombre: "Lupe Tacos Norte" } : c)));
    await espera(800);
    const trasRenombrar = peticiones.length;
    // El llavero quita de la boveda la cuenta vencida y la bandeja se desmonta
    // antes de avisar: aqui la boveda ignora esa escritura para ver el aviso.
    await pagina.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (clave, valor) {
        if (clave === "vicino_cuentas_v1") return;
        return original.call(this, clave, valor);
      };
      const quitar = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (clave) {
        if (clave === "vicino_cuentas_v1") return;
        return quitar.call(this, clave);
      };
    });
    soltarTodas(() => ({ status: 401, contentType: "application/json", body: JSON.stringify({ code: "PGRST301", details: null, hint: null, message: "JWT expired" }) }));
    await hasta(async () => (await pagina.evaluate(() => (window.__vencidas ?? []).length)) > 0, 5_000);
    const vencidas = await pagina.evaluate(() => window.__vencidas ?? []);
    informe[caso] = { trasRenombrar, total: peticiones.length, vencidas, authPeticiones: authPeticiones.length, consola, fuera };
    comprobar(caso, trasRenombrar === 1, `tras renombrar hay ${trasRenombrar} peticiones (esperado 1: la carga sigue)`);
    comprobar(caso, vencidas.length === 1 && vencidas[0] === "Lupe Tacos Norte", `el aviso de vencida lleva «${vencidas.join(" | ")}» (esperado el nombre nuevo)`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // Item 2 (18b4, M6): el esqueleto sigue al filtro. Activa sin chats, la dormida
  // aun sin contestar: con el filtro en la activa va el vacio, no el esqueleto.
  for (const [nombre, ancho, alto] of [["375x812", 375, 812], ["1280x800", 1280, 800]]) {
    const caso = `2 esqueleto segun el filtro ${nombre}`;
    const { contexto, pagina, consola, peticiones, soltarTodas, fuera } = await abrir({ ancho, alto, deA: [], postgrest: "retenida" });
    await hasta(async () => peticiones.length >= 1);
    await espera(700); // el esqueleto aparece a los 200 ms
    const estado = () => pagina.evaluate(() => ({
      esqueleto: !!document.querySelector('#lista [role="status"]'),
      vacio: !!document.querySelector("#vacio"),
    }));
    const todas = await estado();
    await pagina.locator('[role=group][aria-label="Filtrar por cuenta"] button', { hasText: "Pedro" }).click();
    await espera(700);
    const enActiva = await estado();
    await pagina.screenshot({ path: path.join(salida, `item2-filtro-activa-${nombre}.png`), scale: "css" });
    await pagina.locator('[role=group][aria-label="Filtrar por cuenta"] button', { hasText: "Tacos Lupe" }).click();
    await espera(700);
    const enDormida = await estado();
    soltarTodas(VACIA);
    await hasta(async () => (await estado()).vacio);
    const respondida = await estado();
    informe[caso] = { todas, enActiva, enDormida, respondida, consola, fuera };
    comprobar(caso, todas.esqueleto && !todas.vacio, `«Todas» con la dormida pendiente: ${JSON.stringify(todas)}`);
    comprobar(caso, !enActiva.esqueleto && enActiva.vacio, `filtro en la activa sin chats: ${JSON.stringify(enActiva)} (esperado el vacio)`);
    comprobar(caso, enDormida.esqueleto && !enDormida.vacio, `filtro en la dormida pendiente: ${JSON.stringify(enDormida)}`);
    comprobar(caso, !respondida.esqueleto && respondida.vacio, `con la dormida respondida y sin chats: ${JSON.stringify(respondida)}`);
    comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // ---------------------------------------------------------------------------
  // R65 (Task 18b3 review): navigator.locks rechaza antes de correr la tarea
  // (documento inactivo). La cuenta dormida sigue cargando por el respaldo por
  // pestana y Sentry recibe «candado_rechazo» una sola vez. El token de B vive
  // 2 min, asi que el llavero lo renueva: pasa por el candado real, el /token
  // responde bien y la tarea corre una sola vez.
  // ---------------------------------------------------------------------------
  {
    const caso = "R65 navigator.locks rechaza";
    const bovedaCorta = BOVEDA.map((c) => (c.userId === B ? { ...c, accessToken: jwt(B, 120) } : c));
    const { contexto, pagina, consola, fuera, authPeticiones } = await abrir({ postgrest: OK_B, boveda: bovedaCorta, locksRechaza: true, authRefresca: true });
    const llegaronFilas = await hasta(() => pagina.locator('#lista a[href="/chat/c2"]').count().then((n) => n > 0));
    await hasta(async () => authPeticiones.length >= 1 && (await pagina.evaluate(() => (window.__sentry ?? []).length)) >= 1, 5_000);
    await espera(800);
    const sentry = await pagina.evaluate(() => window.__sentry ?? []);
    const rechazos = sentry.filter((e) => e.contexto?.tags?.paso === "candado_rechazo");
    informe[caso] = { llegaronFilas, sentry, authPeticiones: authPeticiones.length, consola, fuera };
    comprobar(caso, llegaronFilas, "las filas de la dormida no llegaron con navigator.locks rechazando");
    comprobar(caso, rechazos.length === 1, `eventos candado_rechazo: ${rechazos.length} (esperado 1)`);
    comprobar(caso, sentry.length === 1, `eventos de Sentry en total: ${sentry.length} (esperado 1)`);
    comprobar(caso, authPeticiones.length === 1, `la tarea corrio ${authPeticiones.length} veces en el respaldo (esperado 1)`);
    comprobar(caso, !JSON.stringify(sentry).includes(B), "el evento de Sentry lleva el id de la cuenta");
    comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
    comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
    await contexto.close();
  }

  // ---------------------------------------------------------------------------
  // Caso 9: WhatsApp (#170), Instagram y Messenger en la bandeja. Las
  // conversaciones de las cuentas de la activa salen por fecha entre los chats, con
  // su etiqueta y su propio hilo, sin menu, y solo bajo «Todas» y el filtro de la
  // activa.
  // ---------------------------------------------------------------------------
  for (const [nombre, ancho, alto] of [["375x812", 375, 812], ["1280x800", 1280, 800]]) {
    for (const tema of ["claro", "oscuro"]) {
      const caso = `9 otras redes de la activa ${nombre} ${tema}`;
      const { contexto, pagina, consola, fuera } = await abrir({ ancho, alto, externas: EXTERNAS, postgrest: OK_B });
      if (tema === "oscuro") await pagina.evaluate(() => document.documentElement.classList.add("dark"));
      await pagina.waitForSelector('#lista a[href="/chat/c2"]', { timeout: 10_000 });
      const enlaces = () => pagina.evaluate(() => [...document.querySelectorAll("#lista a")].map((a) => a.getAttribute("href")));
      const filtrar = async (texto) => {
        await pagina.locator('[role=group][aria-label="Filtrar por cuenta"] button', { hasText: texto }).click();
        return enlaces();
      };
      const todas = await enlaces();
      const filtros = await pagina.evaluate(() => [...document.querySelectorAll('[role=group][aria-label="Filtrar por cuenta"] button')].map((b) => b.getAttribute("aria-label")));
      const filaDe = (id) => pagina.evaluate(([href, red]) => {
        const a = document.querySelector(`#lista a[href="${href}"]`);
        if (!a) return null;
        const marco = a.getBoundingClientRect();
        const partes = [...a.querySelectorAll("span, p")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 1);
        return {
          vistaPrevia: a.querySelector("p")?.textContent ?? null,
          etiqueta: [...a.querySelectorAll("span")].some((s) => s.textContent.trim() === red),
          menu: !!a.parentElement.querySelector('[aria-label="Opciones del chat"]'),
          seSale: partes.some((r) => r.left < marco.left - 0.5 || r.right > marco.right + 0.5),
        };
      }, [RUTA_DE_EXTERNA[id], NOMBRE_DE_EXTERNA[id]]);
      const filas = {};
      for (const { id } of EXTERNAS) filas[id] = await filaDe(id);
      await pagina.screenshot({ path: path.join(salida, `item9-otras-redes-${nombre}-${tema}.png`), scale: "css" });
      const enActiva = await filtrar("Pedro");
      const enDormida = await filtrar("Tacos Lupe");
      const anchoDePagina = await pagina.evaluate(() => document.documentElement.scrollWidth);
      informe[caso] = { todas, filtros, filas, enActiva, enDormida, anchoDePagina, consola, fuera };
      const { w1, i1, m1 } = RUTA_DE_EXTERNA;
      comprobar(caso, todas.join() === ["/chat/c2", i1, w1, m1, "/chat/c1", "/chat/c3", "/chat/c4"].join(), `orden en «Todas»: ${todas.join(", ")}`);
      comprobar(caso, enActiva.join() === [i1, w1, m1, "/chat/c1"].join(), `filtro de la activa: ${enActiva.join(", ")}`);
      comprobar(caso, enDormida.join() === ["/chat/c2", "/chat/c3", "/chat/c4"].join(), `filtro de la dormida: ${enDormida.join(", ")}`);
      comprobar(caso, filtros.join(" | ") === "Todas, 9 no leídos | Pedro, 5 no leídos | Tacos Lupe, 4 no leídos", `contadores: ${filtros.join(" | ")}`);
      for (const { id, vistaPrevia } of EXTERNAS) {
        const fila = filas[id];
        comprobar(caso, fila?.vistaPrevia === `Para Pedro · ${vistaPrevia}`, `vista previa de ${NOMBRE_DE_EXTERNA[id]}: «${fila?.vistaPrevia}»`);
        comprobar(caso, fila?.etiqueta && !fila.menu && !fila.seSale, `fila de ${NOMBRE_DE_EXTERNA[id]}: ${JSON.stringify(fila)}`);
      }
      comprobar(caso, anchoDePagina <= ancho, `la pagina mide ${anchoDePagina} px de ancho en una pantalla de ${ancho}`);
      comprobar(caso, consola.length === 0, `consola: ${consola.join(" | ")}`);
      comprobar(caso, fuera.length === 0, `salieron peticiones: ${fuera.join(" | ")}`);
      await contexto.close();
    }
  }

  await navegador.close();
  informe.fallos = fallos;
  writeFileSync(path.join(salida, "informe.json"), JSON.stringify(informe, null, 2));
  console.log(JSON.stringify(informe, null, 2));
  console.log(fallos.length === 0 ? "TODO BIEN" : `FALLOS (${fallos.length}):\n- ${fallos.join("\n- ")}`);
  process.exit(fallos.length === 0 ? 0 : 1);
}

// Un fallo tiene que salir con codigo 1 aunque el navegador siga abierto: process.exit corta lo que mantendria vivo a Node.
main().catch((error) => { console.error(error); process.exit(1); });
