/**
 * El dominio donde un vendedor conecta sus redes, y quién puede escribir en VICINO.
 *
 *   1. En conectar.vicinomarket.com solo existe lo de RUTAS_DEL_VIAJE, y esas
 *      direcciones no existen en ningún otro dominio.
 *   2. Una escritura que viene de otro subdominio no pasa. Todo lo que hoy escribe
 *      en VICINO, sí: cada caso va con y sin Origin y Sec-Fetch-Site.
 *   3. Las dos se miran en el proxy real, y el matcher compilado con el código de
 *      Next dice dónde corre.
 *
 * Las cabeceras de cada caso son las que pide la norma (Fetch y Fetch Metadata) o
 * las que se leen en el código de quien llama. Ninguna se tomó de un teléfono, de
 * Meta ni de Apple.
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { cargarReal, WEB } from "../pruebas/cargar-real";
import { correElProxy, matcherDeProxy, quejaDeNext } from "../pruebas/matcher-de-proxy";
import {
  escribeDesdeOtroSubdominio,
  lugarDeLaPeticion,
  origenDelViaje,
  origenDeVicino,
  RUTAS_DEL_VIAJE,
  vieneDeSuPagina,
} from "./dominio-del-viaje";

const VICINO = "vicinomarket.com";
const CONECTAR = "conectar.vicinomarket.com";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
/** Fichas, cuenta, entrada, API y archivos sueltos: nada de esto es del viaje. */
const DE_VICINO = [
  "/", "/login", "/register", "/buscar", "/vender", "/vender/redes", "/perfil", "/admin", "/chat/1", "/comida/pan-dulce",
  "/auth/callback-server", "/api", "/api/session/datos", "/api/chat/como", "/api/webhooks/meta", "/api/cron/wallet-sync",
  "/sentry-tunnel", "/sw.js", "/offline.html", "/manifest.json", "/robots.txt", "/sitemap.xml", "/favicon.ico",
  "/icons/icon-128.png", "/_next/static/chunks/main.js", "/_next/image", "/.well-known/assetlinks.json",
];
/** Se parecen a las del viaje y no lo son. */
const PARECIDAS = [
  "/conectar", "/conectar/", "/conectar/tiktok", "/conectar/instagram/otra", "/conectar/instagram.rsc", "/conectar/%69nstagram",
  "/conectar/whatsapp.js/otra", "/api/redes", "/api/redes/boleto/otra", "/api/redes/boletos", "/api/redes/whatsapp", "/api/redes/whatsapp/codigos",
];

// ---------------------------------------------------------------------------
// 1. Qué existe en cada dominio
// ---------------------------------------------------------------------------

test("en conectar. solo existe lo del viaje, con mayúsculas, puerto o punto final en el dominio", () => {
  for (const host of [CONECTAR, "Conectar.VicinoMarket.com", `${CONECTAR}:443`, `${CONECTAR}.`, "conectar.localhost:3000", "conectar.localhost"]) {
    for (const ruta of RUTAS_DEL_VIAJE) assert.equal(lugarDeLaPeticion({ host, ruta, activo: true }), "viaje", `${host}${ruta}`);
    for (const ruta of [...DE_VICINO, ...PARECIDAS]) assert.equal(lugarDeLaPeticion({ host, ruta, activo: true }), "no_existe", `${host}${ruta}`);
  }
});

test("en cualquier otro dominio, lo del viaje no existe y lo demás sigue igual", () => {
  for (const host of [
    VICINO, "www.vicinomarket.com", "startup-marketplace-web.vercel.app", "startup-marketplace-git-rama-equipo.vercel.app", "localhost:3000",
    // Solo se parecen al del viaje.
    "conectar.vicinomarket.com.otro.example", "otroconectar.vicinomarket.com", "conectar.otro.example", "", null,
  ]) {
    for (const ruta of RUTAS_DEL_VIAJE) assert.equal(lugarDeLaPeticion({ host, ruta, activo: true }), "no_existe", `${host}${ruta}`);
    for (const ruta of DE_VICINO) assert.equal(lugarDeLaPeticion({ host, ruta, activo: true }), "vicino", `${host}${ruta}`);
  }
  // Todo /conectar es del viaje, también escrito de otra forma. De /api/redes, solo las suyas.
  for (const ruta of ["/conectar", "/conectar/", "/conectar/tiktok", "/conectar/instagram/otra", "/%63onectar/instagram", "/conectar%2Finstagram", "//conectar/instagram"]) {
    assert.equal(lugarDeLaPeticion({ host: VICINO, ruta, activo: true }), "no_existe", ruta);
  }
  for (const ruta of ["/conectarte", "/conectar-redes", "/api/redes", "/api/redes/meta/borrado", "/api/redes/boletos", "/api/redes/whatsapp", "/comida/conectar"]) {
    assert.equal(lugarDeLaPeticion({ host: VICINO, ruta, activo: true }), "vicino", ruta);
  }
});

test("con la bandera apagada no existe nada del viaje, en ningún dominio, y conectar. no sirve el sitio", () => {
  for (const host of [CONECTAR, "conectar.localhost:3000", VICINO, "localhost:3000", null]) {
    for (const ruta of RUTAS_DEL_VIAJE) assert.equal(lugarDeLaPeticion({ host, ruta, activo: false }), "no_existe", `${host}${ruta}`);
  }
  for (const ruta of DE_VICINO) {
    assert.equal(lugarDeLaPeticion({ host: CONECTAR, ruta, activo: false }), "no_existe", ruta);
    assert.equal(lugarDeLaPeticion({ host: VICINO, ruta, activo: false }), "vicino", ruta);
  }
});

test("cada sitio sabe cuál es el otro; una vista previa no tiene viaje", () => {
  assert.equal(origenDelViaje(VICINO), `https://${CONECTAR}`);
  assert.equal(origenDelViaje("localhost:3000"), "http://conectar.localhost:3000");
  assert.equal(origenDeVicino(CONECTAR), `https://${VICINO}`);
  assert.equal(origenDeVicino("conectar.localhost:3001"), "http://localhost:3001");
  for (const host of ["startup-marketplace-web.vercel.app", "www.vicinomarket.com", CONECTAR, "otro.example", "", null]) assert.equal(origenDelViaje(host), null, String(host));
  for (const host of [VICINO, "localhost:3000", "otro.example", null]) assert.equal(origenDeVicino(host), null, String(host));
});

// ---------------------------------------------------------------------------
// 2. Quién escribe
// ---------------------------------------------------------------------------

interface Caso {
  quien: string;
  ruta: string;
  metodo?: string;
  host?: string;
  origen?: string;
  sitio?: string;
}

const PROPIO = { origen: `https://${VICINO}`, sitio: "same-origin" };

/** Todo lo que hoy llama a VICINO sin ser una visita. Ningún caso se frena, traiga o no cada cabecera. */
const LO_DE_HOY: Caso[] = [
  // Servidores y sistemas: no mandan ninguna de las dos.
  { quien: "Meta, un mensaje de Instagram o Messenger", ruta: "/api/webhooks/meta" },
  { quien: "Meta, un mensaje de WhatsApp", ruta: "/api/webhooks/whatsapp" },
  // Hoy avisa a una función de Supabase, no a la web. Si un día avisara aquí, tampoco se frena.
  { quien: "Stripe, un aviso de pago", ruta: "/api/webhooks/stripe" },
  { quien: "la base, un reporte nuevo", ruta: "/api/admin/report-webhook" },
  { quien: "Apple Wallet, alta de un pase", ruta: "/api/wallet/apple/v1/devices/d/registrations/p/s" },
  { quien: "Apple Wallet, baja de un pase", metodo: "DELETE", ruta: "/api/wallet/apple/v1/devices/d/registrations/p/s" },
  { quien: "Apple Wallet, su registro", ruta: "/api/wallet/apple/v1/log" },
  { quien: "el reloj de las tareas", metodo: "GET", ruta: "/api/cron/wallet-sync" },
  // El sitio consigo mismo. Safari 15.4 a 16.3 no manda Sec-Fetch-Site.
  { quien: "una acción del servidor", ruta: "/vender", ...PROPIO },
  { quien: "una acción del servidor en una ficha", ruta: "/comida/pan-dulce", ...PROPIO },
  { quien: "un pedido a la API", ruta: "/api/chat/como", ...PROPIO },
  { quien: "borrar la cuenta", ruta: "/api/account/delete", ...PROPIO },
  { quien: "el túnel de Sentry", ruta: "/sentry-tunnel", ...PROPIO },
  // La app abre https://vicinomarket.com dentro de su WebView: es el sitio consigo mismo.
  { quien: "la app de iPhone", ruta: "/chat/1", ...PROPIO },
  { quien: "la app de Android", ruta: "/api/chat/read", ...PROPIO },
  // Google regresa con una visita, no con una escritura.
  { quien: "el inicio con Google", metodo: "GET", ruta: "/auth/callback-server", sitio: "cross-site" },
  { quien: "una visita desde conectar.", metodo: "GET", ruta: "/vender/redes", sitio: "same-site" },
  // Otros sitios donde corre la misma web, cada uno consigo mismo.
  { quien: "una vista previa de Vercel", ruta: "/vender", host: "startup-marketplace-git-rama-equipo.vercel.app", origen: "https://startup-marketplace-git-rama-equipo.vercel.app", sitio: "same-origin" },
  { quien: "el dominio de Vercel", ruta: "/api/chat/como", host: "startup-marketplace-web.vercel.app", origen: "https://startup-marketplace-web.vercel.app", sitio: "same-origin" },
  { quien: "una computadora de desarrollo", ruta: "/vender", host: "localhost:3000", origen: "http://localhost:3000", sitio: "same-origin" },
  // Lo de fuera lo deciden, como hoy, Next y cada ruta.
  { quien: "una página de otro sitio", ruta: "/api/reports", origen: "https://otro.example", sitio: "cross-site" },
  { quien: "una página que no dice de dónde viene", ruta: "/api/reports", origen: "null", sitio: "cross-site" },
  { quien: "un sitio con un nombre parecido", ruta: "/api/reports", origen: "https://otrovicinomarket.com", sitio: "cross-site" },
];

/** Lo que viene de otro subdominio, con las dos cabeceras o con una sola. */
const DE_OTRO_SUBDOMINIO: Caso[] = [
  { quien: "la página de conectar.", ruta: "/api/chat/como", origen: `https://${CONECTAR}`, sitio: "same-site" },
  { quien: "la página de conectar. en un Safari sin Sec-Fetch-Site", ruta: "/api/chat/como", origen: `https://${CONECTAR}` },
  { quien: "la página de conectar. sin decir quién es", ruta: "/api/account/delete", origen: "null", sitio: "same-site" },
  { quien: "la página de conectar. sin Origin", ruta: "/api/account/delete", sitio: "same-site" },
  { quien: "la página de conectar. contra una acción del servidor", ruta: "/vender/redes", origen: `https://${CONECTAR}`, sitio: "same-site" },
  { quien: "la página de conectar. sin https", ruta: "/api/reports", origen: `http://${CONECTAR}`, sitio: "cross-site" },
  { quien: "otro subdominio", ruta: "/api/reports", origen: "https://preview.vicinomarket.com", sitio: "same-site" },
  { quien: "un subdominio de otro", ruta: "/api/webhooks/meta", origen: "https://a.b.vicinomarket.com" },
  // Para el navegador, localhost y conectar.localhost son dos sitios.
  { quien: "conectar. en una computadora de desarrollo", ruta: "/vender/redes", host: "localhost:3000", origen: "http://conectar.localhost:3000", sitio: "cross-site" },
  { quien: "conectar. en una computadora de desarrollo, contra la API", ruta: "/api/chat/como", host: "localhost:3000", origen: "http://conectar.localhost:3000", sitio: "cross-site" },
];

/** El caso como es, y sin cada una de las dos cabeceras. */
function variantes(caso: Caso): Caso[] {
  const { origen, sitio, ...sin } = caso;
  return [caso, { ...sin, origen }, { ...sin, sitio }, sin];
}
const metodoDe = ({ metodo = "POST" }: Caso) => metodo;
const nombreDe = (caso: Caso) => `${caso.quien}: ${metodoDe(caso)} ${caso.ruta} (Origin ${caso.origen ?? "—"}, Sec-Fetch-Site ${caso.sitio ?? "—"})`;
const seRechaza = (caso: Caso, metodo = metodoDe(caso)) =>
  escribeDesdeOtroSubdominio({ metodo, host: caso.host ?? VICINO, origen: caso.origen ?? null, sitio: caso.sitio ?? null });

test("nada de lo que hoy llama a VICINO se frena, con y sin Origin y Sec-Fetch-Site", () => {
  for (const caso of LO_DE_HOY.flatMap(variantes)) assert.equal(seRechaza(caso), false, nombreDe(caso));
});

test("una escritura que viene de otro subdominio se frena, con cualquiera de las dos cabeceras", () => {
  for (const caso of DE_OTRO_SUBDOMINIO) {
    for (const metodo of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(seRechaza(caso, metodo), true, `${metodo} ${nombreDe(caso)}`);
    for (const metodo of ["GET", "HEAD", "OPTIONS"]) assert.equal(seRechaza(caso, metodo), false, `${metodo} ${nombreDe(caso)}`);
  }
});

test("en conectar. solo escribe su propia página, y tiene que decirlo", () => {
  const enUnSafariViejo = { host: CONECTAR, origin: `https://${CONECTAR}` };
  const propia = { ...enUnSafariViejo, "sec-fetch-site": "same-origin" };
  for (const suya of [
    propia,
    enUnSafariViejo,
    // Un formulario puede no decir de dónde sale aunque sea de la misma página.
    { ...propia, origin: "null" },
    { host: CONECTAR, "sec-fetch-site": "same-origin" },
    { host: "conectar.localhost:3000", origin: "http://conectar.localhost:3000" },
  ]) assert.equal(vieneDeSuPagina(new Headers(suya)), true, JSON.stringify(suya));
  const ajenas: Array<Record<string, string>> = [
    { host: CONECTAR },
    { host: CONECTAR, origin: "null" },
    { host: CONECTAR, origin: `https://${VICINO}` },
    { host: CONECTAR, origin: "https://otro.example" },
    { host: CONECTAR, origin: `https://${CONECTAR}:8443` },
    ...["same-site", "cross-site", "none"].map((sitio) => ({ ...propia, "sec-fetch-site": sitio })),
  ];
  for (const ajena of ajenas) assert.equal(vieneDeSuPagina(new Headers(ajena)), false, JSON.stringify(ajena));
});

// ---------------------------------------------------------------------------
// 3. En el proxy real
// ---------------------------------------------------------------------------

/** El proxy de verdad; la sesión y el freno son dobles. `atendidas` son las que siguieron hasta updateSession. */
async function proxyCon(bandera: string | undefined) {
  const antes = process.env[BANDERA];
  if (bandera === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = bandera;
  const atendidas: string[] = [];
  try {
    const { proxy } = await cargarReal<{ proxy: (peticion: NextRequest) => Promise<Response> }>("proxy.ts", {
      stubs: {
        "@/lib/supabase/middleware": {
          updateSession: async (peticion: NextRequest) => {
            atendidas.push(peticion.nextUrl.pathname);
            return new Response("de VICINO");
          },
        },
        "@/lib/rate-limit": { getClientIp: () => "203.0.113.7", check: async () => ({ success: true }) },
      },
    });
    return { proxy, atendidas };
  } finally {
    if (antes === undefined) delete process.env[BANDERA];
    else process.env[BANDERA] = antes;
  }
}

function peticion({ ruta, host = VICINO, origen, sitio, ...caso }: Caso): NextRequest {
  // Como en `next dev`: la dirección que ve el proxy no lleva el dominio que se pidió, que solo viene en Host.
  return new NextRequest(`http://localhost:3000${ruta}`, {
    method: metodoDe({ ruta, quien: "", metodo: caso.metodo }),
    headers: { host, ...(origen ? { origin: origen } : {}), ...(sitio ? { "sec-fetch-site": sitio } : {}) },
  });
}
const cabecerasDe = ({ host = VICINO, origen, sitio }: Caso) => ({ host, ...(origen ? { origin: origen } : {}), ...(sitio ? { "sec-fetch-site": sitio } : {}) });
/** Lo que le pasa a la petición: si el proxy no corre para ella, sigue su camino. */
async function pasaPor(proxy: (peticion: NextRequest) => Promise<Response>, caso: Caso): Promise<number | "sigue"> {
  if (!correElProxy(caso.ruta, cabecerasDe(caso))) return "sigue";
  const respuesta = await proxy(peticion(caso));
  return respuesta.status === 200 ? "sigue" : respuesta.status;
}

test("el proxy deja pasar todo lo de hoy, y lo de /api no llega ni a correrlo", async () => {
  for (const bandera of [undefined, "1"]) {
    const { proxy, atendidas } = await proxyCon(bandera);
    for (const caso of LO_DE_HOY.flatMap(variantes)) assert.equal(await pasaPor(proxy, caso), "sigue", nombreDe(caso));
    assert.deepEqual([...new Set(atendidas)].sort(), ["/auth/callback-server", "/chat/1", "/comida/pan-dulce", "/vender", "/vender/redes"]);
    for (const caso of LO_DE_HOY.filter(({ ruta }) => ruta.startsWith("/api/") || ruta === "/sentry-tunnel").flatMap(variantes)) {
      assert.equal(correElProxy(caso.ruta, cabecerasDe(caso)), false, nombreDe(caso));
    }
  }
});

test("con la bandera encendida, lo que viene de otro subdominio recibe 403 y no llega a la sesión ni a la ruta", async () => {
  const { proxy, atendidas } = await proxyCon("1");
  for (const caso of DE_OTRO_SUBDOMINIO) {
    assert.equal(correElProxy(caso.ruta, cabecerasDe(caso)), true, `el proxy no corre: ${nombreDe(caso)}`);
    for (const metodo of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(await pasaPor(proxy, { ...caso, metodo }), 403, `${metodo} ${nombreDe(caso)}`);
  }
  assert.deepEqual(atendidas, []);
  const respuesta = await proxy(peticion(DE_OTRO_SUBDOMINIO[0]!));
  assert.equal(respuesta.headers.get("cache-control"), "private, no-store");
});

test("con la bandera apagada, la web de hoy no cambia: tampoco para lo que viene de otro subdominio", async () => {
  const { proxy, atendidas } = await proxyCon(undefined);
  for (const caso of DE_OTRO_SUBDOMINIO) assert.equal(await pasaPor(proxy, caso), "sigue", nombreDe(caso));
  assert.deepEqual([...new Set(atendidas)], ["/vender/redes"], "lo de /api no pasa por la sesión de las páginas");
});

test("lo de /api que el proxy sí mira sigue sin pasar por la sesión de las páginas", async () => {
  const { proxy, atendidas } = await proxyCon("1");
  const casos: Caso[] = [
    // Viven junto a las del viaje y no son de ellas.
    { quien: "Meta, una baja", ruta: "/api/redes/meta/borrado" },
    { quien: "Meta, un permiso que se quitó", ruta: "/api/redes/meta/desautorizar" },
    { quien: "una lectura desde otro subdominio", metodo: "GET", ruta: "/api/session/datos", origen: `https://${CONECTAR}`, sitio: "same-site" },
    { quien: "la raíz de la API", metodo: "GET", ruta: "/api", sitio: "same-site" },
  ];
  for (const caso of casos) {
    assert.equal(correElProxy(caso.ruta, cabecerasDe(caso)), true, nombreDe(caso));
    assert.equal(await pasaPor(proxy, caso), "sigue", nombreDe(caso));
  }
  assert.deepEqual(atendidas, []);
});

/** Una dirección de cada página y cada ruta que hay hoy en app/. */
function direccionesDeLaApp(): string[] {
  return readdirSync(path.join(WEB, "app"), { recursive: true, encoding: "utf8" })
    .map((archivo) => archivo.replaceAll("\\", "/"))
    .filter((archivo) => /(?:^|\/)(?:page\.tsx|route\.ts)$/.test(archivo))
    .map((archivo) => `/${archivo.split("/").slice(0, -1).filter((tramo) => !/^\(.*\)$/.test(tramo)).map((tramo) => (tramo.startsWith("[") ? "x" : tramo)).join("/")}`);
}

test("en conectar. toda página, ruta y archivo de VICINO da 404, con la bandera como esté", async () => {
  const deLaApp = direccionesDeLaApp();
  assert.ok(deLaApp.length > 60 && deLaApp.includes("/") && deLaApp.includes("/login"), `la lista salió mal: ${deLaApp.length}`);
  const ajenas = [...new Set([...deLaApp, ...DE_VICINO, ...PARECIDAS.filter((ruta) => ruta !== "/conectar/")])]
    .filter((ruta) => !(RUTAS_DEL_VIAJE as readonly string[]).includes(ruta));
  for (const bandera of [undefined, "1"]) {
    const { proxy, atendidas } = await proxyCon(bandera);
    for (const host of [CONECTAR, "conectar.localhost:3000"]) {
      for (const ruta of ajenas) {
        for (const metodo of ["GET", "POST"]) {
          assert.equal(await pasaPor(proxy, { quien: "", ruta, host, metodo }), 404, `${metodo} ${host}${ruta}`);
        }
      }
    }
    assert.deepEqual(atendidas, [], "ahí nunca se toca la sesión");
  }
});

test("las direcciones del viaje: apagada, 404 en todos lados; encendida, solo en conectar. y sin pasar por la sesión", async () => {
  const lugares = [CONECTAR, "conectar.localhost:3000", VICINO, "startup-marketplace-web.vercel.app", "localhost:3000"];
  for (const bandera of [undefined, "0", "true", "1"]) {
    const { proxy, atendidas } = await proxyCon(bandera);
    for (const host of lugares) {
      const existe = bandera === "1" && host.startsWith("conectar.");
      for (const ruta of RUTAS_DEL_VIAJE) {
        for (const metodo of ["GET", "POST"]) {
          const caso = { quien: "", ruta, host, metodo };
          assert.equal(correElProxy(ruta, cabecerasDe(caso)), true, `el proxy no corre en ${host}${ruta}`);
          assert.equal(await pasaPor(proxy, caso), existe ? "sigue" : 404, `${bandera}: ${metodo} ${host}${ruta}`);
        }
      }
    }
    assert.deepEqual(atendidas, []);
  }
});

test("el 404 es una página que se lee, lleva de vuelta a VICINO y no se guarda", async () => {
  const { proxy } = await proxyCon("1");
  for (const { host, ruta, inicio } of [
    { host: CONECTAR, ruta: "/login", inicio: `https://${VICINO}/` },
    { host: "conectar.localhost:3000", ruta: "/login", inicio: "http://localhost:3000/" },
    // Fuera de conectar. se regresa al mismo sitio: también en una vista previa.
    { host: VICINO, ruta: "/conectar/instagram", inicio: "/" },
    { host: "startup-marketplace-web.vercel.app", ruta: "/conectar/instagram", inicio: "/" },
  ]) {
    const respuesta = await proxy(peticion({ quien: "", ruta, host, metodo: "GET" }));
    assert.equal(respuesta.status, 404, host);
    assert.equal(respuesta.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(respuesta.headers.get("cache-control"), "private, no-store");
    const html = await respuesta.text();
    assert.match(html, /<h1>Esta página no existe<\/h1>/);
    assert.ok(html.includes(`<a href="${inicio}">Volver a VICINO</a>`), host);
  }
});

test("el matcher nombra los mismos dominios que la lista, y Next lo acepta", () => {
  const hosts = matcherDeProxy().flatMap((entrada) => (typeof entrada === "string" ? [] : entrada.has ?? [])).filter(({ type }) => type === "host").map(({ value }) => value);
  assert.deepEqual(hosts, ["conectar.vicinomarket.com", "conectar.localhost"]);
  for (const host of hosts) assert.equal(lugarDeLaPeticion({ host: host!, ruta: "/conectar/listo", activo: true }), "viaje", host);
  assert.equal(quejaDeNext(), undefined);
});
