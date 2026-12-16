import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";
import { quedaHuella } from "../pruebas/huella";
import { REDACTADO, sanitizeBodySupabase } from "./saneo-supabase";
import { sanearBreadcrumb, sanearEvento } from "./saneo-ubicacion";

// Datos sinteticos. Centro de Puebla (zona por defecto de la app): coordenada de ciudad.
const LAT = "19.0414";
const LNG = "-98.2063";
const COOKIE_ZONA = "19.041,-98.206";
const UNIVERSIDAD = "Universidad Sintetica de Prueba";
const SUPABASE_SINTETICO = "https://sintetico.supabase.invalid";

type Item = [{ type: string }, Record<string, unknown>];
type Sobre = [unknown, Item[]];
type Miga = { category?: string; data?: Record<string, unknown> };

const requerir = createRequire(import.meta.url);
/** El SDK de navegador que trae @sentry/nextjs (el 10.43 de la raiz es el de la app nativa). */
const requerirDeNext = createRequire(path.join(path.dirname(requerir.resolve("@sentry/nextjs/package.json")), "package.json"));
const SentryNavegador = requerirDeNext("@sentry/react") as typeof import("@sentry/react");
const versionNext = (requerir("@sentry/nextjs/package.json") as { version: string }).version;

function itemsDe(sobres: Sobre[], tipo: string): Array<Record<string, unknown>> {
  return sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === tipo).map(([, item]) => item);
}

/** Falla si una huella sigue en los sobres. Fuera stacktrace: son lineas de codigo fuente de este archivo, no datos del evento. */
function sinHuellas(sobres: Sobre[], huellas: readonly string[]): void {
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  for (const huella of huellas) {
    assert.ok(!quedaHuella(todo, huella), `quedo ${huella} en lo que se mandaria a Sentry`);
  }
}

test("sinHuellas no confunde la hora de las transacciones con la zona", () => {
  // Las horas que pone el SDK: llevan "19.04" y "98.20" y no son fugas.
  const conHoras: Sobre = [
    { sent_at: "2026-12-06T10:30:19.045Z" },
    [[{ type: "transaction" }, { start_timestamp: 1796500019.045, timestamp: 1796500098.2041 }]],
  ];
  assert.doesNotThrow(() => sinHuellas([conHoras], ["19.04", "98.20"]));
  // La zona en la URL de una miga, si quedara: eso si es fuga.
  const conZona: Sobre = [{}, [[{ type: "event" }, { breadcrumbs: [{ category: "navigation", data: { to: `/rankings?lat=${LAT}&lng=${LNG}` } }] }]]];
  assert.throws(() => sinHuellas([conZona], ["19.04"]), /quedo 19\.04/);
  assert.throws(() => sinHuellas([conZona], ["98.20"]), /quedo 98\.20/);
});

/**
 * Las mismas opciones que instrumentation-client.ts, sobre el SDK de navegador
 * real. Lo que el navegador hace distinto del servidor: guarda el atributo
 * db.body como objeto dentro de la transaccion y mete los breadcrumbs tambien
 * en las transacciones. En Node no hay window.location, asi que un procesador
 * pone request como lo pondria HttpContext. Transporte falso: sin red.
 */
test("el SDK de navegador manda breadcrumbs, errores y transacciones sin coordenadas ni university_name", async () => {
  assert.equal(SentryNavegador.SDK_VERSION, versionNext, "no es el SDK de navegador de @sentry/nextjs");
  const sobres: Sobre[] = [];
  SentryNavegador.init({
    dsn: "https://sintetico@sintetico.invalid/3",
    transport: () => ({
      send: async (sobre) => {
        sobres.push(sobre as unknown as Sobre);
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
    tracesSampleRate: 1,
    defaultIntegrations: false,
    integrations: [
      supabaseIntegration(SupabaseClient, SentryNavegador, {
        tracing: true,
        breadcrumbs: false,
        errors: true,
        sanitizeBody: sanitizeBodySupabase,
      }),
    ],
    beforeBreadcrumb: sanearBreadcrumb,
    beforeSend: (evento) => sanearEvento(evento),
    beforeSendTransaction: sanearEvento,
  });
  SentryNavegador.addEventProcessor((evento) => ({
    ...evento,
    request: {
      url: `https://vicinomarket.com/rankings?lat=${LAT}&lng=${LNG}`,
      headers: { Referer: `https://vicinomarket.com/buscar?lat=${LAT}&lng=${LNG}&radio=5000`, "User-Agent": "sintetico" },
    },
  }));

  // Las RPC responden bien (solo dejan su span); las escrituras fallan (span y error).
  const fetchFalso: typeof fetch = async (entrada) =>
    String(entrada).includes("/rest/v1/rpc/")
      ? new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } })
      : new Response(JSON.stringify({ code: "23514", message: "sintetico", details: "sintetico", hint: null }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });

  try {
    // Las tres formas que dejan las integraciones del navegador.
    SentryNavegador.addBreadcrumb({ category: "navigation", data: { from: "/", to: `/rankings?lat=${LAT}&lng=${LNG}` } });
    SentryNavegador.addBreadcrumb({
      category: "fetch",
      type: "http",
      data: { method: "GET", url: `/api/session/home?#vicino_location=${COOKIE_ZONA};vicino_radius=10000`, status_code: 200 },
    });
    SentryNavegador.addBreadcrumb({
      category: "xhr",
      type: "http",
      data: { method: "GET", url: `https://api.apple-mapkit.com/v1/reverseGeocode?loc=${LAT},${LNG}`, status_code: 200 },
    });
    SentryNavegador.startSpan(
      { name: "/rankings", op: "navigation", forceTransaction: true, attributes: { "url.full": `https://vicinomarket.com/rankings?lat=${LAT}&lng=${LNG}` } },
      () => {},
    );
    // La escritura de verification-upload.tsx; la integracion crea su span y captura el error.
    const { error } = await supabase
      .from("seller_verification")
      .update({ status: "pending", document_type: "Credencial Universitaria", university_name: UNIVERSIDAD })
      .eq("id", "00000000-0000-4000-8000-000000000000");
    assert.equal(error?.code, "23514");
    // La RPC que hooks/use-request-page.ts llama desde el navegador con la zona.
    await supabase.rpc("feed_nearby_requests_v2", { user_lat: Number(LAT), user_lng: Number(LNG), radius_meters: 5000 });
    await SentryNavegador.flush(3_000);

    const errores = itemsDe(sobres, "event");
    assert.equal(errores.length, 1);
    const evento = errores[0] ?? {};
    assert.deepEqual((evento.contexts as { supabase?: { body?: unknown } }).supabase?.body, {
      status: "pending",
      document_type: "Credencial Universitaria",
      university_name: REDACTADO,
    });
    assert.deepEqual(evento.request, {
      url: "https://vicinomarket.com/rankings",
      headers: { Referer: "https://vicinomarket.com/buscar", "User-Agent": "sintetico" },
    });
    assert.deepEqual(
      (evento.breadcrumbs as Miga[]).map((miga) => [miga.category, miga.data?.to ?? miga.data?.url]),
      [
        ["navigation", "/rankings"],
        ["fetch", "/api/session/home"],
        ["xhr", "https://api.apple-mapkit.com/v1/reverseGeocode"],
      ],
    );

    const transacciones = itemsDe(sobres, "transaction");
    const datos = transacciones.flatMap((transaccion) => [
      (transaccion.contexts as { trace?: { data?: Record<string, unknown> } }).trace?.data ?? {},
      ...((transaccion.spans as Array<{ data?: Record<string, unknown> }> | undefined) ?? []).map((span) => span.data ?? {}),
    ]);
    const navegacion = datos.find((dato) => dato["sentry.op"] === "navigation");
    assert.equal(navegacion?.["url.full"], "https://vicinomarket.com/rankings");
    const escritura = datos.find((dato) => dato["db.table"] === "seller_verification");
    assert.deepEqual(escritura?.["db.body"], {
      status: "pending",
      document_type: "Credencial Universitaria",
      university_name: REDACTADO,
    });
    const rpc = datos.find((dato) => dato["db.table"] === "feed_nearby_requests_v2");
    assert.deepEqual(rpc?.["db.body"], { user_lat: REDACTADO, user_lng: REDACTADO, radius_meters: REDACTADO });

    sinHuellas(sobres, ["19.04", "98.20", UNIVERSIDAD]);
  } finally {
    await SentryNavegador.close(2_000);
  }
});

/**
 * Los filtros de PostgREST no pasan por sanitizeBody: la integracion los pone
 * en db.query (span) y en contexts.supabase.query (error). Y el fetch del
 * navegador a *.supabase.co deja su URL completa en la miga y en el span
 * http.client. Mismo SDK real, transporte falso.
 */
test("el navegador manda los filtros, las URL de Supabase y el p_query del mapa sin coordenadas", async () => {
  const sobres: Sobre[] = [];
  SentryNavegador.init({
    dsn: "https://sintetico@sintetico.invalid/4",
    transport: () => ({
      send: async (sobre) => {
        sobres.push(sobre as unknown as Sobre);
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
    tracesSampleRate: 1,
    defaultIntegrations: false,
    integrations: [
      supabaseIntegration(SupabaseClient, SentryNavegador, {
        tracing: true,
        breadcrumbs: true,
        errors: true,
        sanitizeBody: sanitizeBodySupabase,
      }),
    ],
    beforeBreadcrumb: sanearBreadcrumb,
    beforeSend: (evento) => sanearEvento(evento),
    beforeSendTransaction: sanearEvento,
  });
  const peticiones: string[] = [];
  const fetchFalso: typeof fetch = async (entrada) => {
    peticiones.push(String(entrada));
    return new Response(JSON.stringify({ code: "57014", message: "sintetico", details: "sintetico", hint: null }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  };
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
  const urlConFiltros = `${SUPABASE_SINTETICO}/rest/v1/products_services?select=id&ubicacion_lat=gte.${LAT}&ubicacion_lng=lte.${LNG}`;

  try {
    await SentryNavegador.startSpan({ name: "/mapa", op: "navigation", forceTransaction: true }, async () => {
      // Una caja alrededor de la zona, como filtros de PostgREST.
      const { error } = await supabase
        .from("products_services")
        .select("id")
        .gte("ubicacion_lat", Number(LAT))
        .lte("ubicacion_lng", Number(LNG));
      assert.equal(error?.code, "57014");
      // Una RPC con las coordenadas anidadas en su unico argumento.
      await supabase.rpc("search_map_publications_v1", {
        p_query: { center: { lat: Number(LAT), lng: Number(LNG) }, radius_meters: 5000, q: "pan" },
      });
    });
    // Lo que deja la instrumentacion de fetch del navegador para esa misma peticion.
    SentryNavegador.addBreadcrumb({
      category: "fetch",
      type: "http",
      data: { method: "GET", url: urlConFiltros, status_code: 500 },
    });
    SentryNavegador.startSpan(
      {
        name: `GET ${urlConFiltros}`,
        op: "http.client",
        forceTransaction: true,
        attributes: {
          url: urlConFiltros,
          "http.url": urlConFiltros,
          "url.full": urlConFiltros,
          "http.query": `?select=id&ubicacion_lat=gte.${LAT}`,
          "server.address": "sintetico.supabase.invalid",
        },
      },
      () => {},
    );
    SentryNavegador.captureException(new Error("sintetico-despues-del-fetch"));
    await SentryNavegador.flush(3_000);
    assert.ok(peticiones.some((peticion) => peticion.includes(`ubicacion_lat=gte.${LAT}`)), "la consulta no llevaba el filtro");

    const errores = itemsDe(sobres, "event");
    assert.equal(errores.length, 3);
    const supabaseDe = (evento: Record<string, unknown>) =>
      (evento.contexts as { supabase?: { query?: unknown; body?: unknown } } | undefined)?.supabase;
    const conConsulta = errores.find((evento) => supabaseDe(evento)?.query !== undefined);
    assert.deepEqual(supabaseDe(conConsulta ?? {})?.query, [
      "select(id)",
      `gte(ubicacion_lat, ${REDACTADO})`,
      `lte(ubicacion_lng, ${REDACTADO})`,
    ]);
    // El SDK normaliza el error a profundidad 3, asi que aqui p_query llega como "[Object]";
    // la forma completa ya redactada la prueba saneo-supabase.test.ts. Lo que importa: sin coordenadas.
    assert.ok(errores.some((evento) => supabaseDe(evento)?.body !== undefined), "falta el error de la RPC del mapa");
    const ultimo = errores.find((evento) => JSON.stringify(evento.exception).includes("sintetico-despues-del-fetch"));
    // Las migas de la prueba anterior siguen en el scope: la de este fetch es la ultima.
    const migaFetch = ((ultimo?.breadcrumbs as Miga[] | undefined) ?? []).filter((miga) => miga.category === "fetch").at(-1);
    assert.equal(migaFetch?.data?.url, `${SUPABASE_SINTETICO}/rest/v1/products_services`);

    // En Node el SDK de navegador pierde el span activo tras un await: cada span puede ser su propia transaccion.
    const transacciones = itemsDe(sobres, "transaction");
    const datos = transacciones.flatMap((transaccion) => [
      (transaccion.contexts as { trace?: { data?: Record<string, unknown> } }).trace?.data ?? {},
      ...((transaccion.spans as Array<{ data?: Record<string, unknown> }> | undefined) ?? []).map((span) => span.data ?? {}),
    ]);
    const consulta = datos.find((dato) => dato["db.table"] === "products_services");
    assert.deepEqual(consulta?.["db.query"], [
      "select(id)",
      `gte(ubicacion_lat, ${REDACTADO})`,
      `lte(ubicacion_lng, ${REDACTADO})`,
    ]);
    const fetchSpan = datos.find((dato) => dato["server.address"] === "sintetico.supabase.invalid");
    assert.equal(fetchSpan?.["url.full"], `${SUPABASE_SINTETICO}/rest/v1/products_services`);
    assert.equal(fetchSpan?.url, `${SUPABASE_SINTETICO}/rest/v1/products_services`);
    assert.equal(fetchSpan?.["http.query"], undefined);
    assert.ok(
      transacciones.some((transaccion) => transaccion.transaction === `GET ${SUPABASE_SINTETICO}/rest/v1/products_services`),
      "falta la transaccion del fetch con su nombre sin query",
    );

    sinHuellas(sobres, ["19.04", "98.20"]);
    // La cabecera del sobre lleva el contexto de muestreo (trace.transaction): el nombre del span raiz.
    const cabeceras = sobres.map((sobre) => sobre[0] as { trace?: { transaction?: string } });
    assert.ok(cabeceras.some((cabecera) => cabecera.trace?.transaction === `GET ${SUPABASE_SINTETICO}/rest/v1/products_services`));
  } finally {
    await SentryNavegador.close(2_000);
  }
});

/** El token del enlace de invitacion no debe llegar a Sentry desde el navegador. */
test("el evento enviado no lleva el token", async () => {
  const token = "0123456789abcdef".repeat(4);
  const ruta = `/comunidades/unirse/${token}`;
  const sobres: Sobre[] = [];
  SentryNavegador.init({
    dsn: "https://sintetico@sintetico.invalid/5",
    transport: () => ({
      send: async (sobre) => {
        sobres.push(sobre as unknown as Sobre);
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
    tracesSampleRate: 1,
    defaultIntegrations: false,
    integrations: [],
    beforeBreadcrumb: sanearBreadcrumb,
    beforeSend: (evento) => sanearEvento(evento),
    beforeSendTransaction: sanearEvento,
  });
  SentryNavegador.addEventProcessor((evento) => ({
    ...evento,
    request: {
      url: `https://vicinomarket.com${ruta}`,
      headers: { Referer: `https://vicinomarket.com${ruta}/qr`, "User-Agent": "sintetico" },
    },
  }));

  try {
    SentryNavegador.addBreadcrumb({ category: "navigation", data: { from: "/", to: ruta } });
    SentryNavegador.addBreadcrumb({ category: "navigation", data: { from: ruta, to: "/" } });
    SentryNavegador.addBreadcrumb({ category: "fetch", type: "http", data: { method: "GET", url: `${ruta}?_rsc=1`, status_code: 200 } });
    SentryNavegador.startSpan(
      { name: ruta, op: "navigation", forceTransaction: true, attributes: { "url.full": `https://vicinomarket.com${ruta}` } },
      () => {},
    );
    SentryNavegador.captureException(new Error("sintetico-invitacion"));
    await SentryNavegador.flush(3_000);

    const errores = itemsDe(sobres, "event");
    assert.equal(errores.length, 1);
    const evento = errores[0] ?? {};
    assert.deepEqual(evento.request, {
      url: "https://vicinomarket.com/comunidades/unirse/[token]",
      headers: { Referer: "https://vicinomarket.com/comunidades/unirse/[token]/qr", "User-Agent": "sintetico" },
    });
    // Las migas de las pruebas anteriores siguen en el scope: las de esta son las tres ultimas.
    assert.deepEqual(
      (evento.breadcrumbs as Miga[]).slice(-3).map((miga) => [miga.category, miga.data?.to ?? miga.data?.url]),
      [
        ["navigation", "/comunidades/unirse/[token]"],
        ["navigation", "/"],
        ["fetch", "/comunidades/unirse/[token]?_rsc=1"],
      ],
    );
    const transacciones = itemsDe(sobres, "transaction");
    assert.ok(
      transacciones.some((transaccion) => transaccion.transaction === "/comunidades/unirse/[token]"),
      "falta la transaccion de la invitacion con su nombre sin token",
    );

    const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
    assert.ok(!todo.includes(token), "quedo el token en lo que se mandaria a Sentry");
  } finally {
    await SentryNavegador.close(2_000);
  }
});