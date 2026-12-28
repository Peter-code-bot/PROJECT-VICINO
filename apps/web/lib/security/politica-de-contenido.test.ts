/**
 * La politica de contenido (CSP) que aplica la web, leida de next.config.ts.
 *
 * Las cabeceras se resuelven con el buscador de rutas de Next: dos reglas con
 * la misma cabecera no se suman, gana la ultima, y asi una regla pensada para
 * una sola pantalla la deja sin la politica completa.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { runtimeCaching as reglasPorDefecto } from "@ducanh2912/next-pwa";
import type { NextConfig } from "next";
import type * as PruebasDeNext from "next/experimental/testing/server";
import { WEB, cargarReal } from "../pruebas/cargar-real";

// El buscador de rutas de Next truena al cargarse si no existe esta global.
Object.assign(globalThis, { AsyncLocalStorage });
const { unstable_getResponseFromNextConfig } = createRequire(path.join(WEB, "package.json"))(
  "next/experimental/testing/server",
) as typeof PruebasDeNext;

const SITIO = "https://vicinomarket.com";
const CONECTAR = "https://conectar.vicinomarket.com";
const DSN_SINTETICO = "https://llave@o1.ingest.us.sentry.io/1";

type Regla = (typeof reglasPorDefecto)[number];
/** Directiva -> fuentes permitidas. */
type Politica = Map<string, string[]>;

/** next.config.ts tal cual, evaluado como en un despliegue de ese entorno. */
async function configuracion(entorno: "production" | "preview", supabase = "https://ref.supabase.co") {
  const nuevas = { VERCEL_ENV: entorno, NEXT_PUBLIC_SENTRY_DSN: DSN_SINTETICO, NEXT_PUBLIC_SUPABASE_URL: supabase };
  const antes = Object.fromEntries(Object.keys(nuevas).map((nombre) => [nombre, process.env[nombre]]));
  Object.assign(process.env, nuevas);
  try {
    let propias: Regla[] = [];
    const { default: nextConfig } = await cargarReal<{ default: NextConfig }>("next.config.ts", {
      stubs: {
        "@ducanh2912/next-pwa": {
          default: (opciones: { workboxOptions: { runtimeCaching: Regla[] } }) => {
            propias = opciones.workboxOptions.runtimeCaching;
            return (config: unknown) => config;
          },
        },
        "@sentry/nextjs": { withSentryConfig: (config: unknown) => config },
        "@next/bundle-analyzer": { default: () => (config: unknown) => config },
      },
    });
    return { nextConfig, propias };
  } finally {
    for (const [nombre, valor] of Object.entries(antes)) {
      if (valor === undefined) delete process.env[nombre];
      else process.env[nombre] = valor;
    }
  }
}

async function cabeceras(nextConfig: NextConfig, ruta: string, sitio = SITIO) {
  return (await unstable_getResponseFromNextConfig({ url: `${sitio}${ruta}`, nextConfig })).headers;
}

const leerPolitica = (texto: string | null): Politica =>
  new Map(
    (texto ?? "").split(";").map((trozo) => {
      const [directiva = "", ...fuentes] = trozo.trim().split(/\s+/);
      return [directiva, fuentes];
    }),
  );

async function politicaDe(...despliegue: Parameters<typeof configuracion>): Promise<Politica> {
  const { nextConfig } = await configuracion(...despliegue);
  return leerPolitica((await cabeceras(nextConfig, "/")).get("content-security-policy"));
}

/** No heredan de default-src: si faltan, el navegador no limita nada. */
const SIN_RESERVA = new Set(["form-action", "base-uri"]);

/** Lo justo de la regla del navegador: comodin, esquema suelto, host exacto y *.host. */
function cabe(politica: Politica, directiva: string, href: string): boolean {
  const reserva = SIN_RESERVA.has(directiva) ? undefined : politica.get("default-src");
  const { protocol, host } = new URL(href);
  return (politica.get(directiva) ?? reserva ?? ["*"]).some((fuente) => {
    if (fuente === "*" || fuente === protocol) return true;
    const partes = /^([a-z]+:)\/\/(\*\.)?([^/]+)$/.exec(fuente);
    if (!partes || partes[1] !== protocol) return false;
    if (partes[3] === "*") return true;
    return partes[2] ? host.endsWith(`.${partes[3]}`) : host === partes[3];
  });
}

test("la politica bloquea en toda ruta, sin que ninguna regla la pise", async () => {
  const { nextConfig } = await configuracion("production");
  const esperada = (await cabeceras(nextConfig, "/")).get("content-security-policy");
  assert.match(esperada ?? "", /^default-src 'self'; /);

  // sw.js cuenta: el service worker obedece la politica con la que llego.
  for (const ruta of ["/chat/1", "/mapa", "/seller/verificacion", "/pagar/1", "/comunidades/unirse/x", "/sw.js"]) {
    const recibidas = await cabeceras(nextConfig, ruta);
    assert.equal(recibidas.get("content-security-policy"), esperada, ruta);
    assert.equal(recibidas.get("content-security-policy-report-only"), null, ruta);
  }
});

test("las paginas de conectar. llevan una mas cerrada: sus guiones, su formulario y nada de otro sitio", async () => {
  const { nextConfig } = await configuracion("production");
  // La que abre la ventana de WhatsApp va aparte, abajo. En VICINO esa direccion no existe, y va cerrada como las demas.
  const cerradas = ["/conectar/instagram", "/conectar/messenger", "/conectar/listo", "/conectar/viaje.js", "/conectar/whatsapp.js", "/conectar/whatsapp/otra"];
  for (const [sitio, ruta] of [...cerradas.map((ruta) => [CONECTAR, ruta] as const), [SITIO, "/conectar/instagram"], [SITIO, "/conectar/whatsapp"]] as const) {
    const recibidas = await cabeceras(nextConfig, ruta, sitio);
    const politica = leerPolitica(recibidas.get("content-security-policy"));
    assert.deepEqual(politica.get("default-src"), ["'none'"], ruta);
    // Un guion escrito en la pagina, o por quien la abre, no corre.
    assert.deepEqual(politica.get("script-src"), ["'self'"], ruta);
    assert.deepEqual([politica.get("connect-src"), politica.get("form-action")], [["'self'"], ["'self'"]], ruta);
    assert.deepEqual([politica.get("frame-ancestors"), politica.get("base-uri")], [["'none'"], ["'none'"]], ruta);
    for (const [directiva, fuentes] of politica) {
      for (const fuente of fuentes) assert.match(fuente, /^(?:'none'|'self'|data:|'unsafe-inline')$/, `${ruta}: ${directiva} ${fuente}`);
    }
    assert.equal(cabe(politica, "img-src", `${CONECTAR}/icons/icon-128.png`), false, ruta);
    assert.equal(recibidas.get("x-robots-tag"), "noindex, nofollow", ruta);
    assert.equal(recibidas.get("x-frame-options"), "DENY", ruta);
    assert.match(recibidas.get("strict-transport-security") ?? "", /includeSubDomains/, ruta);
  }
  // Sin decir de donde viene. «Listo» si se lo dice a si misma: Safari 15 no tiene
  // otra forma de saber que su formulario sale de esa pagina.
  assert.equal((await cabeceras(nextConfig, "/conectar/instagram", CONECTAR)).get("referrer-policy"), "no-referrer");
  assert.equal((await cabeceras(nextConfig, "/conectar/listo", CONECTAR)).get("referrer-policy"), "same-origin");
  for (const ruta of ["/", "/conectarte", "/vender/redes", "/api/redes/meta/borrado"]) {
    assert.match((await cabeceras(nextConfig, ruta)).get("content-security-policy") ?? "", /^default-src 'self'; /, ruta);
  }
});

/** De donde sale el script de Facebook, y con quien habla. */
const DE_FACEBOOK: Array<[directiva: string, href: string]> = [
  ["script-src", "https://connect.facebook.net/en_US/sdk.js"],
  ["connect-src", "https://www.facebook.com/x/oauth/status"],
  ["frame-src", "https://www.facebook.com/dialog/oauth"],
  ["frame-src", "https://staticxx.facebook.com/x/connect/xd_arbiter/"],
];

test("Facebook cabe solo en la pagina de conectar. que abre la ventana de WhatsApp", async () => {
  const { nextConfig } = await configuracion("production");
  for (const sitio of [CONECTAR, "http://conectar.localhost:3000"]) {
    const recibidas = await cabeceras(nextConfig, "/conectar/whatsapp", sitio);
    const politica = leerPolitica(recibidas.get("content-security-policy"));
    for (const [directiva, href] of DE_FACEBOOK) assert.equal(cabe(politica, directiva, href), true, `${sitio}: ${directiva} ${href}`);

    // Lo demas, igual de cerrado que en las otras.
    const deInstagram = leerPolitica((await cabeceras(nextConfig, "/conectar/instagram", sitio)).get("content-security-policy"));
    const deMas = new Set(["script-src", "connect-src", "frame-src"]);
    assert.deepEqual([...politica].filter(([directiva]) => !deMas.has(directiva)), [...deInstagram].filter(([directiva]) => !deMas.has(directiva)));
    for (const directiva of deMas) {
      for (const href of ["https://ajeno.example/", "https://otrofacebook.com/", "https://facebook.com.ajeno.example/", "http://www.facebook.com/"]) assert.equal(cabe(politica, directiva, href), false, `${directiva} ${href}`);
      assert.equal((politica.get(directiva) ?? []).some((fuente) => /unsafe|\*|^https:$|^data:/.test(fuente)), false, directiva);
    }
    assert.equal(cabe(politica, "script-src", "https://www.facebook.com/x.js"), false, "de facebook.com no corre nada");
    assert.equal(recibidas.get("referrer-policy"), "no-referrer");
    assert.equal(recibidas.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(recibidas.get("x-frame-options"), "DENY");
  }

  const enOtroLado: Array<[sitio: string, ruta: string]> = [
    ...["/", "/vender/redes", "/chat/1", "/conectar/whatsapp"].map((ruta): [string, string] => [SITIO, ruta]),
    ...["/conectar/instagram", "/conectar/messenger", "/conectar/listo", "/conectar/whatsapp.js"].map((ruta): [string, string] => [CONECTAR, ruta]),
    ["https://conectar.vicinomarket.com.ajeno.example", "/conectar/whatsapp"], ["https://otroconectar.vicinomarket.com", "/conectar/whatsapp"],
  ];
  for (const [sitio, ruta] of enOtroLado) {
    const politica = leerPolitica((await cabeceras(nextConfig, ruta, sitio)).get("content-security-policy"));
    for (const [directiva, href] of DE_FACEBOOK) assert.equal(cabe(politica, directiva, href), false, `${sitio}${ruta}: ${directiva} ${href}`);
  }
});

test("nada corta la relacion con la ventana que se abre", async () => {
  const { nextConfig } = await configuracion("production");
  for (const [sitio, ruta] of [[CONECTAR, "/conectar/whatsapp"], [CONECTAR, "/conectar/instagram"], [SITIO, "/vender/redes"]] as const) {
    assert.equal((await cabeceras(nextConfig, ruta, sitio)).get("cross-origin-opener-policy"), null, ruta);
  }
});

test("una pagina con un codigo en la direccion no se la dice a otro sitio ni a los buscadores", async () => {
  const { nextConfig } = await configuracion("production");
  for (const ruta of ["/comunidades/unirse/x", "/borrado-de-datos/x"]) {
    const recibidas = await cabeceras(nextConfig, ruta);
    assert.equal(recibidas.get("referrer-policy"), "no-referrer", ruta);
    assert.equal(recibidas.get("x-robots-tag"), "noindex, nofollow", ruta);
    // Lo demas de cada pagina sigue puesto.
    assert.equal(recibidas.get("x-frame-options"), "DENY", ruta);
    assert.match(recibidas.get("content-security-policy") ?? "", /^default-src 'self'; /, ruta);
  }
  assert.equal((await cabeceras(nextConfig, "/eliminar-cuenta")).get("referrer-policy"), "strict-origin-when-cross-origin");
});

test("en produccion lo bloqueado se avisa a Sentry; en una vista previa, no", async () => {
  const produccion = await politicaDe("production");
  assert.deepEqual(produccion.get("report-uri"), ["https://o1.ingest.us.sentry.io/api/1/security/?sentry_key=llave"]);

  const previa = await politicaDe("preview");
  assert.deepEqual(previa.get("default-src"), ["'self'"]);
  assert.equal(previa.has("report-uri"), false);
});

test("cabe lo que la app usa y no lo ajeno", async () => {
  const politica = await politicaDe("production");

  const usa:Array<[directiva: string, href: string]> = [
    ["img-src", "https://ref.supabase.co/storage/v1/object/public/product-media/a.jpg"],
    ["img-src", "https://lh3.googleusercontent.com/a/foto"],
    ["img-src", `blob:${SITIO}/1`],
    ["img-src", "data:image/png;base64,AA"],
    ["media-src", "https://ref.supabase.co/storage/v1/object/public/product-media/a.mp4"],
    ["media-src", `blob:${SITIO}/1`],
    ["connect-src", "https://ref.supabase.co/rest/v1/chats"],
    ["connect-src", "wss://ref.supabase.co/realtime/v1/websocket"],
    ["connect-src", "https://o1.ingest.us.sentry.io/api/1/envelope/"],
    // MapKit se actualiza solo (5.x.x), asi que cabe todo lo que Apple documenta.
    ["script-src", "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.js"],
    ["img-src", "https://cdn.apple-mapkit.com/ti/tile"],
    ["connect-src", "https://cdn.apple-mapkit.com/ma/bootstrap"],
    ["connect-src", `blob:${SITIO}/1`],
    ["worker-src", "https://cdn.apple-mapkit.com/mk/5.x.x/worker.js"],
    ["frame-src", "https://cdn.apple-mapkit.com/v1/place"],
    ["script-src", "https://js.stripe.com/clover/stripe.js"],
    ["frame-src", "https://js.stripe.com/v3/elements-inner.html"],
    ["worker-src", `blob:${SITIO}/1`],
  ];
  for (const [directiva, href] of usa) assert.equal(cabe(politica, directiva, href), true, `${directiva} ${href}`);

  // Lo inyecta el navegador interno de Instagram (VICINO-WEB-1J).
  assert.equal(cabe(politica, "script-src", "https://connect.facebook.net/en_US/pcm.js"), false);
  for (const directiva of [
    "script-src", "style-src", "img-src", "media-src", "font-src", "connect-src", "frame-src", "worker-src", "object-src",
    "form-action", "base-uri",
  ]) {
    assert.equal(cabe(politica, directiva, "https://ajeno.example/"), false, directiva);
  }
  assert.equal(cabe(politica, "connect-src", "wss://ajeno.example/"), false);
  assert.deepEqual(politica.get("frame-ancestors"), ["'none'"]);
});

test("con un Supabase en esta maquina la app tambien cabe, y solo entonces", async () => {
  for (const maquina of ["127.0.0.1:54321", "localhost:54321"]) {
    const local = await politicaDe("preview", `http://${maquina}`);
    assert.equal(cabe(local, "connect-src", `http://${maquina}/rest/v1/chats`), true, maquina);
    assert.equal(cabe(local, "connect-src", `ws://${maquina}/realtime/v1/websocket`), true, maquina);
    assert.equal(cabe(local, "img-src", `http://${maquina}/storage/v1/object/public/a.jpg`), true, maquina);
    assert.equal(cabe(local, "media-src", `http://${maquina}/storage/v1/object/public/a.mp4`), true, maquina);
  }

  const produccion = await politicaDe("production");
  assert.equal([...produccion.values()].flat().some((fuente) => /^(http|ws):/.test(fuente)), false);
});

/**
 * La regla del service worker que contesta un GET, o undefined si lo deja pasar.
 * Mismo orden que next-pwa (las propias y despues las suyas que nadie redefinio
 * por cacheName) y mismo criterio que Workbox: gana la primera, y una expresion
 * regular solo vale para otro sitio si casa desde el principio de la URL.
 */
function reglaQueContesta(propias: Regla[], href: string): string | undefined {
  const redefinidas = new Set(propias.map((regla) => regla.options?.cacheName));
  const reglas = [...propias, ...reglasPorDefecto.filter((regla) => !redefinidas.has(regla.options?.cacheName))];
  const url = new URL(href);
  const sameOrigin = url.origin === SITIO;
  const opciones = { url, sameOrigin, request: new Request(href), event: {} };
  return reglas.find(({ method = "GET", urlPattern }) => {
    if (method !== "GET") return false;
    if (urlPattern instanceof RegExp) {
      const casa = urlPattern.exec(href);
      return casa !== null && (sameOrigin || casa.index === 0);
    }
    return typeof urlPattern === "function" && Boolean(urlPattern(opciones as unknown as Parameters<typeof urlPattern>[0]));
  })?.options?.cacheName ?? undefined;
}

test("el service worker no vuelve a pedir lo de otros sitios, salvo lo de Supabase", async () => {
  const { propias } = await configuracion("production");

  // Lo que repite con fetch se mide contra connect-src, no contra img-src o
  // script-src: bloquearia fotos y scripts que la pagina si permite.
  for (const href of [
    "https://lh3.googleusercontent.com/a/foto",
    "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.js",
    "https://js.stripe.com/clover/stripe.js",
    // El traductor de Chrome (VICINO-WEB-1T, -1S y -1V).
    "https://www.gstatic.com/images/branding/product/1x/translate_24dp.png",
    "https://fonts.gstatic.com/s/i/productlogos/translate/v14/24px.svg",
    "https://fonts.googleapis.com/css2?family=Roboto",
    "https://translate.google.com/gen204",
    "https://ref.supabase.co.ajeno.example/a.jpg",
  ]) {
    assert.equal(reglaQueContesta(propias, href), undefined, href);
  }

  const foto = "https://ref.supabase.co/storage/v1/object/public/product-media/a.jpg";
  assert.equal(reglaQueContesta(propias, foto), "cross-origin");
  assert.equal(reglaQueContesta(propias, "https://ref.supabase.co/rest/v1/chats"), "supabase-sin-cache");
});
