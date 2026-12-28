import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, before, test } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { quedaHuella } from "../pruebas/huella";
import { prepareFlightRouterStateForRequest } from "next/dist/client/flight-data-helpers";
import type { FlightRouterState } from "next/dist/shared/lib/app-router-types";
import { REDACTADO } from "./saneo-supabase";
import { sanearBreadcrumb, sanearEvento } from "./saneo-ubicacion";

// Datos sinteticos. Centro de Puebla (zona por defecto de la app): coordenada de ciudad.
const LAT = "19.0414";
const LNG = "-98.2063";
const COOKIE_ZONA = "19.041,-98.206";
const CENTER_CODIFICADO = "19.041%2C-98.206";
const UNIVERSIDAD = "Universidad Sintetica de Prueba";
const ID_FILA = "00000000-0000-4000-8000-000000000000";
const SUPABASE_SINTETICO = "https://sintetico.supabase.invalid";
const CIUDAD_SINTETICA = "Ciudad%20Sintetica";
const CP_SINTETICO = "CP_SINTETICO";
/** Lo que Vercel agrega a cada peticion a una Function (geolocalizacion por IP). */
const CABECERAS_GEO_VERCEL = {
  "x-vercel-ip-latitude": LAT,
  "x-vercel-ip-longitude": LNG,
  "x-vercel-ip-city": CIUDAD_SINTETICA,
  "x-vercel-ip-postal-code": CP_SINTETICO,
};
/** Cookie de sesion de Supabase (access y refresh token) y argumentos de un login. */
const COOKIE_SESION = "sb-sintetico-auth-token=base64-SINTETICO";
const CUERPO_LOGIN = '["persona@sintetico.invalid","CONTRASENA_SINTETICA"]';
/** La busqueda del panel de admin: correo de otra persona (sintetico). */
const BUSQUEDA_ADMIN = "/admin/users?q=buscada%40ejemplo.invalid&role=seller";
const TOKEN_FIRMADO = "TOKEN_FIRMADO_SINTETICO";
const HUELLAS = [
  "19.04",
  "98.20",
  "FIRMA_SINTETICA",
  UNIVERSIDAD,
  "PERSONA SINTETICA",
  CIUDAD_SINTETICA,
  CP_SINTETICO,
  "base64-SINTETICO",
  "persona@sintetico.invalid",
  "CONTRASENA_SINTETICA",
  "buscada",
  TOKEN_FIRMADO,
];

type Item = [{ type: string }, Record<string, unknown>];
type Sobre = [unknown, Item[]];
type Request = {
  url?: string;
  query_string?: unknown;
  headers?: Record<string, unknown>;
  cookies?: unknown;
  data?: unknown;
};

function itemsDe(sobres: Sobre[], tipo: string): Array<Record<string, unknown>> {
  return sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === tipo).map(([, item]) => item);
}

/** Cambia el send() del transporte por uno que guarda los sobres: nada sale a la red. */
function interceptarEnvios(): Sobre[] {
  const transporte = Sentry.getClient()?.getTransport();
  assert.ok(transporte && typeof transporte.send === "function", "sin transporte que interceptar");
  const sobres: Sobre[] = [];
  transporte.send = async (sobre) => {
    sobres.push(sobre as unknown as Sobre);
    return { statusCode: 200 };
  };
  transporte.flush = async () => true;
  return sobres;
}

/**
 * Fuera stacktrace: ContextLines adjunta lineas de ESTE archivo, y su codigo
 * fuente contiene los datos sinteticos; no son datos de ningun evento.
 */
function sinHuellas(sobres: Sobre[]): void {
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  for (const huella of HUELLAS) {
    assert.ok(!quedaHuella(todo, huella), `quedo ${huella} en lo que se mandaria a Sentry`);
  }
}

function cabecerasGeo(request: Request | undefined): string[] {
  return Object.keys(request?.headers ?? {}).filter((nombre) => nombre.toLowerCase().startsWith("x-vercel-ip-"));
}

/**
 * La configuracion REAL del servidor (sentry.server.config.ts), con el SDK
 * @sentry/nextjs 10.75 que usa en produccion. El DSN es sintetico y lo unico
 * que se cambia es el send() del transporte, para que nada salga a la red.
 */
before(async () => {
  process.env.SENTRY_DSN = "https://sintetico@sintetico.invalid/1";
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_SINTETICO;
  await import("../../sentry.server.config");
  const cliente = Sentry.getClient();
  assert.ok(cliente, "sentry.server.config.ts no inicio el cliente");
  const opciones = cliente.getOptions();
  assert.equal(opciones.beforeBreadcrumb, sanearBreadcrumb);
  assert.equal(opciones.beforeSend, sanearEvento);
  assert.equal(opciones.beforeSendTransaction, sanearEvento);
});

after(async () => {
  await Sentry.close(2_000);
});

test("el servidor manda errores y transacciones sin coordenadas, sin la firma de MapKit y sin el cuerpo de la verificacion", async () => {
  const sobres = interceptarEnvios();
  const fetchFalso: typeof fetch = async () =>
    new Response(JSON.stringify({ code: "23514", message: "sintetico", details: "sintetico", hint: null }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });

  await Sentry.withIsolationScope(async (scope) => {
    // Lo que @sentry/nextjs guarda de una peticion a /buscar con zona.
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com/buscar?q=pan&lat=${LAT}&lng=${LNG}&radio=5000`,
        method: "GET",
        query_string: `q=pan&lat=${LAT}&lng=${LNG}&radio=5000`,
        headers: {
          host: "vicinomarket.com",
          cookie: `${COOKIE_SESION}; vicino_location=${COOKIE_ZONA}; vicino_radius=10000`,
          referer: `https://vicinomarket.com/rankings?lat=${LAT}&lng=${LNG}`,
          ...CABECERAS_GEO_VERCEL,
        },
        data: CUERPO_LOGIN,
      },
    });
    // La miga que deja @sentry/node-core al terminar el fetch del snapshot.
    Sentry.addBreadcrumb({
      category: "http",
      type: "http",
      data: {
        status_code: 200,
        url: "https://snapshot.apple-mapkit.com/api/v1/snapshot",
        "http.method": "GET",
        "http.query": `?center=${CENTER_CODIFICADO}&size=640x360&teamId=EQUIPO&signature=FIRMA_SINTETICA`,
      },
    });
    await Sentry.startSpan(
      {
        name: "GET /buscar",
        op: "http.server",
        forceTransaction: true,
        attributes: { "http.target": `/buscar?q=pan&lat=${LAT}&lng=${LNG}&radio=5000` },
      },
      async () => {
        await Sentry.startSpan(
          {
            name: "GET",
            op: "http.client",
            attributes: {
              "url.full": `https://snapshot.apple-mapkit.com/api/v1/snapshot?center=${CENTER_CODIFICADO}&signature=FIRMA_SINTETICA`,
              "url.query": `?center=${CENTER_CODIFICADO}&signature=FIRMA_SINTETICA`,
              "server.address": "snapshot.apple-mapkit.com",
            },
          },
          async () => {},
        );
        // La integracion de Supabase de la configuracion captura este error de escritura.
        const { error } = await supabase
          .from("seller_verification")
          .update({ university_name: UNIVERSIDAD, ai_analysis_raw: { nombre_en_documento: "PERSONA SINTETICA" } })
          .eq("id", ID_FILA);
        assert.equal(error?.code, "23514");
      },
    );
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  const contextos = error.contexts as { supabase?: { body?: unknown } };
  assert.deepEqual(contextos.supabase?.body, { university_name: REDACTADO, ai_analysis_raw: REDACTADO });
  const request = error.request as Request;
  assert.equal(request.url, "https://vicinomarket.com/buscar?q=pan");
  assert.equal(request.query_string, "q=pan");
  assert.equal(request.headers?.cookie, undefined);
  assert.equal(request.headers?.referer, "https://vicinomarket.com/rankings");
  assert.equal(request.headers?.host, "vicinomarket.com");
  assert.deepEqual(cabecerasGeo(request), []);
  assert.equal(request.cookies, undefined);
  assert.equal(request.data, undefined);
  const migas = error.breadcrumbs as Array<{ category?: string; data?: Record<string, unknown> }>;
  const migaSnapshot = migas.find((miga) => miga.data?.url === "https://snapshot.apple-mapkit.com/api/v1/snapshot");
  assert.ok(migaSnapshot, "falta la miga del snapshot");
  assert.equal(migaSnapshot.data?.["http.query"], undefined);

  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  const transaccion = transacciones[0] ?? {};
  assert.deepEqual(cabecerasGeo(transaccion.request as Request | undefined), []);
  assert.equal((transaccion.request as Request | undefined)?.data, undefined);
  assert.equal((transaccion.request as Request | undefined)?.cookies, undefined);
  const traza = (transaccion.contexts as { trace?: { data?: Record<string, unknown> } }).trace;
  assert.equal(traza?.data?.["http.target"], "/buscar?q=pan");
  const spans = transaccion.spans as Array<{ data?: Record<string, unknown> }>;
  const spanSnapshot = spans.find((span) => span.data?.["server.address"] === "snapshot.apple-mapkit.com");
  assert.ok(spanSnapshot, "falta el span del snapshot");
  assert.equal(spanSnapshot.data?.["url.full"], "https://snapshot.apple-mapkit.com/api/v1/snapshot");
  assert.equal(spanSnapshot.data?.["url.query"], undefined);

  // handleOnSpanStart copia las cabeceras de la peticion al span raiz; las cookies no quedan.
  assert.deepEqual(
    Object.keys(traza?.data ?? {}).filter((clave) => clave.startsWith("http.request.header.cookie")),
    [],
  );
  assert.equal(traza?.data?.["http.request.header.referer"], "https://vicinomarket.com/rankings");
  assert.deepEqual(
    Object.keys(traza?.data ?? {}).filter((clave) => clave.startsWith("http.request.header.x_vercel_ip_")),
    [],
  );

  sinHuellas(sobres);
});

/**
 * instrumentation.ts exporta onRequestError = Sentry.captureRequestError: es
 * lo que reporta todo error no controlado de render, rutas, Server Actions y
 * proxy. Next 16 le pasa `path` con la query (guia de instrumentation:
 * "e.g. /blog?name=foo") y el SDK lo copia a contexts.nextjs.request_path.
 */
test("onRequestError de instrumentation.ts manda el error sin la ruta con coordenadas ni la geolocalizacion de Vercel", async () => {
  const { onRequestError } = await import("../../instrumentation");
  const sobres = interceptarEnvios();

  onRequestError(
    new Error("sintetico-render"),
    {
      path: `/buscar?q=pan&lat=${LAT}&lng=${LNG}&radio=5000`,
      method: "GET",
      headers: {
        host: "vicinomarket.com",
        cookie: `${COOKIE_SESION}; vicino_location=${COOKIE_ZONA}; vicino_radius=10000`,
        referer: `https://vicinomarket.com/mapa?lat=${LAT}&lng=${LNG}`,
        ...CABECERAS_GEO_VERCEL,
      },
    },
    { routerKind: "App Router", routePath: "/buscar", routeType: "render" },
  );
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  const nextjs = (error.contexts as { nextjs?: Record<string, unknown> }).nextjs;
  assert.equal(nextjs?.request_path, "/buscar?q=pan");
  assert.equal(nextjs?.router_path, "/buscar");
  assert.equal(nextjs?.route_type, "render");
  assert.equal(error.transaction, "GET /buscar");
  const request = error.request as Request;
  assert.equal(request.headers?.cookie, undefined);
  assert.equal(request.headers?.referer, "https://vicinomarket.com/mapa");
  assert.deepEqual(cabecerasGeo(request), []);
  assert.equal(request.cookies, undefined);

  sinHuellas(sobres);
});

/**
 * Una Server Action llega como POST con sus argumentos en el cuerpo, y Next 16
 * lo lee con pipeline() (action-handler.js). Con un http.Server de verdad, el
 * SDK de servidor guarda ese cuerpo en request.data y las cookies en
 * request.cookies y en la cabecera cookie, de errores Y transacciones, aunque
 * sendDefaultPii sea false. Nada de eso debe salir hacia Sentry.
 */
test("un POST real no deja en Sentry ni su cuerpo ni las cookies de sesion", async () => {
  const sobres = interceptarEnvios();
  const leidos: Buffer[] = [];
  const servidor = http.createServer(async (req, res) => {
    await Sentry.startSpan({ name: "POST /login", op: "http.server", forceTransaction: true }, async () => {
      const paso = new PassThrough();
      await Promise.all([
        pipeline(
          req,
          new Transform({
            transform(trozo, _codificacion, listo) {
              listo(null, trozo);
            },
          }),
          paso,
        ),
        (async () => {
          for await (const trozo of paso) leidos.push(Buffer.from(trozo));
        })(),
      ]);
      Sentry.captureException(new Error("sintetico-accion"));
    });
    res.end("ok");
  });
  await new Promise<void>((listo) => servidor.listen(0, "127.0.0.1", () => listo()));
  try {
    const direccion = servidor.address();
    const puerto = typeof direccion === "object" && direccion !== null ? direccion.port : 0;
    await new Promise<void>((resolve, reject) => {
      const peticion = http.request(
        {
          host: "127.0.0.1",
          port: puerto,
          method: "POST",
          path: "/login",
          headers: {
            "content-type": "text/plain;charset=UTF-8",
            "next-action": "sintetico",
            cookie: `${COOKIE_SESION}; vicino_radius=10000`,
          },
        },
        (respuesta) => {
          respuesta.resume();
          respuesta.on("end", () => resolve());
        },
      );
      peticion.on("error", reject);
      peticion.end(CUERPO_LOGIN);
    });
  } finally {
    await new Promise<void>((listo) => servidor.close(() => listo()));
  }
  await Sentry.flush(3_000);

  assert.equal(Buffer.concat(leidos).toString("utf8"), CUERPO_LOGIN, "el servidor de prueba no leyo el cuerpo");
  const errores = itemsDe(sobres, "event");
  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(errores.length, 1);
  assert.equal(transacciones.length, 1);
  for (const item of [...errores, ...transacciones]) {
    const request = item.request as Request | undefined;
    // Si el SDK dejara de adjuntar request, esta prueba ya no probaria nada.
    assert.ok(request, "el evento no trae request");
    assert.equal(request.data, undefined);
    assert.equal(request.cookies, undefined);
    assert.equal(request.headers?.cookie, undefined);
  }

  sinHuellas(sobres);
});


/**
 * Una URL firmada de Storage y una consulta con filtros de ubicacion, en el
 * servidor real. nativeNodeFetch ignora /rest y /auth de Supabase pero NO
 * /storage ni /functions: esos dejan miga y span con el token en la query. Y
 * db.query (los filtros) es un arreglo de textos, que OpenTelemetry SI
 * conserva como atributo.
 */
test("el servidor manda Storage sin el token y los filtros de PostgREST sin coordenadas", async () => {
  const sobres = interceptarEnvios();
  const fetchFalso: typeof fetch = async () =>
    new Response(JSON.stringify({ code: "57014", message: "sintetico", details: "sintetico", hint: null }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
  const urlFirmada = `${SUPABASE_SINTETICO}/storage/v1/object/sign/product-media/u/foto.webp?token=${TOKEN_FIRMADO}`;

  await Sentry.withIsolationScope(async () => {
    // La miga que deja @sentry/node-core al terminar el fetch de la URL firmada.
    Sentry.addBreadcrumb({
      category: "http",
      type: "http",
      data: {
        status_code: 200,
        url: `${SUPABASE_SINTETICO}/storage/v1/object/sign/product-media/u/foto.webp`,
        "http.method": "GET",
        "http.query": `?token=${TOKEN_FIRMADO}`,
      },
    });
    await Sentry.startSpan({ name: "GET /mapa", op: "http.server", forceTransaction: true }, async () => {
      await Sentry.startSpan(
        {
          name: `GET ${urlFirmada}`,
          op: "http.client",
          attributes: { "url.full": urlFirmada, "url.query": `?token=${TOKEN_FIRMADO}`, "server.address": "sintetico.supabase.invalid" },
        },
        async () => {},
      );
      const { error } = await supabase
        .from("products_services")
        .select("id")
        .gte("ubicacion_lat", Number(LAT))
        .lte("ubicacion_lng", Number(LNG));
      assert.equal(error?.code, "57014");
    });
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  assert.deepEqual((error.contexts as { supabase?: { query?: unknown } }).supabase?.query, [
    "select(id)",
    `gte(ubicacion_lat, ${REDACTADO})`,
    `lte(ubicacion_lng, ${REDACTADO})`,
  ]);
  const migas = error.breadcrumbs as Array<{ data?: Record<string, unknown> }>;
  const migaStorage = migas.find((miga) => String(miga.data?.url).includes("/storage/v1/"));
  assert.ok(migaStorage, "falta la miga de Storage");
  assert.equal(migaStorage.data?.["http.query"], undefined);

  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  const spans = (transacciones[0]?.spans ?? []) as Array<{ description?: string; data?: Record<string, unknown> }>;
  const spanStorage = spans.find((span) => span.data?.["server.address"] === "sintetico.supabase.invalid");
  assert.ok(spanStorage, "falta el span de Storage");
  assert.equal(spanStorage.data?.["url.full"], `${SUPABASE_SINTETICO}/storage/v1/object/sign/product-media/u/foto.webp`);
  assert.equal(spanStorage.data?.["url.query"], undefined);
  assert.equal(spanStorage.description, `GET ${SUPABASE_SINTETICO}/storage/v1/object/sign/product-media/u/foto.webp`);
  const consulta = spans.find((span) => span.data?.["db.table"] === "products_services");
  assert.ok(consulta, "falta el span de la consulta de Supabase");
  assert.deepEqual(consulta.data?.["db.query"], [
    "select(id)",
    `gte(ubicacion_lat, ${REDACTADO})`,
    `lte(ubicacion_lng, ${REDACTADO})`,
  ]);

  sinHuellas(sobres);
});

/**
 * Una Server Action que reporta el error de supabase-js como lo hacen chat,
 * reviews o tarjetas: el error tal cual (un objeto plano, que el SDK copia
 * entero a extra.__serialized__) y su details en contexts.supabase y en extra.
 * Sin RLS (la llave de servicio) Postgres pone en ese details el valor de la fila.
 */
test("el servidor manda los errores de Postgres sin los valores de la fila en contexts.supabase ni en extra", async () => {
  const sobres = interceptarEnvios();
  const tokenDeFila = "TOKEN-DE-FILA-SINTETICO";
  const fetchFalso: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        code: "23505",
        message: 'duplicate key value violates unique constraint "profiles_fcm_token_key"',
        details: `Key (fcm_token)=(${tokenDeFila}) already exists.`,
        hint: null,
      }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });

  await Sentry.withIsolationScope(async () => {
    const { error } = await supabase.from("profiles").update({ notificaciones_push: true }).eq("id", ID_FILA);
    assert.equal(error?.code, "23505");
    Sentry.captureException(error, {
      tags: { action: "guardarTokenSintetico" },
      contexts: { supabase: { code: error?.code, details: error?.details, hint: error?.hint } },
      extra: { code: error?.code, details: error?.details, hint: error?.hint },
    });
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  // El que captura la integracion de Supabase y el que reporta la accion.
  assert.equal(errores.length, 2);
  const reportado = errores.find(
    (evento) => (evento.tags as Record<string, unknown> | undefined)?.action === "guardarTokenSintetico",
  );
  assert.ok(reportado, "falta el error que reporta la accion");
  const tachado = `Key (fcm_token)=(${REDACTADO}) already exists.`;
  assert.equal((reportado.contexts as { supabase?: { details?: unknown } }).supabase?.details, tachado);
  const extra = reportado.extra as { details?: unknown; __serialized__?: { code?: unknown; details?: unknown } };
  assert.equal(extra.details, tachado);
  assert.equal(extra.__serialized__?.details, tachado);
  assert.equal(extra.__serialized__?.code, "23505");

  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(!todo.includes(tokenDeFila), `quedo ${tokenDeFila} en lo que se mandaria a Sentry`);
  sinHuellas(sobres);
});

/** La pagina del panel con su busqueda (/admin/users?q=...), en el servidor real. */
test("el servidor manda las paginas del panel de admin sin su busqueda", async () => {
  const sobres = interceptarEnvios();
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com${BUSQUEDA_ADMIN}`,
        method: "GET",
        query_string: "q=buscada%40ejemplo.invalid&role=seller",
        headers: { host: "vicinomarket.com", referer: `https://vicinomarket.com${BUSQUEDA_ADMIN}` },
      },
    });
    await Sentry.startSpan(
      {
        name: "GET /admin/users",
        op: "http.server",
        forceTransaction: true,
        attributes: { "http.target": BUSQUEDA_ADMIN, "url.path": "/admin/users", "url.query": "?q=buscada%40ejemplo.invalid" },
      },
      async () => {
        Sentry.captureException(new Error("sintetico-panel"));
      },
    );
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const request = errores[0]?.request as Request;
  assert.equal(request.url, "https://vicinomarket.com/admin/users");
  assert.equal(request.query_string, undefined);
  assert.equal(request.headers?.referer, "https://vicinomarket.com/admin/users");

  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  const transaccion = transacciones[0] ?? {};
  assert.equal((transaccion.request as Request | undefined)?.query_string, undefined);
  const traza = (transaccion.contexts as { trace?: { data?: Record<string, unknown> } }).trace;
  assert.equal(traza?.data?.["http.target"], "/admin/users");
  assert.equal(traza?.data?.["url.query"], undefined);

  sinHuellas(sobres);
});

test("onRequestError de una pagina del panel no deja la busqueda en request_path ni en la query", async () => {
  const { onRequestError } = await import("../../instrumentation");
  const sobres = interceptarEnvios();
  onRequestError(
    new Error("sintetico-panel"),
    { path: BUSQUEDA_ADMIN, method: "GET", headers: { host: "vicinomarket.com", referer: `https://vicinomarket.com${BUSQUEDA_ADMIN}` } },
    { routerKind: "App Router", routePath: "/admin/users", routeType: "render" },
  );
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  const nextjs = (error.contexts as { nextjs?: Record<string, unknown> }).nextjs;
  assert.equal(nextjs?.request_path, "/admin/users");
  assert.equal(error.transaction, "GET /admin/users");
  assert.equal((error.request as Request).headers?.referer, "https://vicinomarket.com/admin/users");
  sinHuellas(sobres);
});

const ID_DISPOSITIVO = "dispositivo-sintetico-wallet-0000";
const TOKEN_APNS = "a1b2c3d4".repeat(8);
const TOKEN_APNS_DOS = "e5f6a7b8".repeat(8);

/** La lista de filtros como texto ordenado: el orden de llegada de los sobres no importa. */
function filtrosOrdenados(listas: unknown[]): string[] {
  return listas.map((lista) => JSON.stringify(lista)).sort();
}

/**
 * Las consultas de las rutas de Apple Wallet (app/api/wallet/apple/v1/devices/...)
 * y de lib/wallet/sincronizar.ts, con la configuracion real del servidor
 * (tracing: true, tracesSampleRate 1.0): el dispositivo y los tokens de APNs no
 * llegan ni en el `db.query` del span ni en `contexts.supabase.query` del error.
 */
test("el servidor manda los filtros de Apple Wallet sin el dispositivo ni los tokens de APNs", async () => {
  const sobres = interceptarEnvios();
  const fetchFalso: typeof fetch = async () =>
    new Response(JSON.stringify({ code: "57014", message: "sintetico", details: "sintetico", hint: null }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  const supabase = createClient(SUPABASE_SINTETICO, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });

  await Sentry.withIsolationScope(async () => {
    await Sentry.startSpan(
      { name: "GET /api/wallet/apple/v1/devices/[deviceId]/registrations/[passTypeId]", op: "http.server", forceTransaction: true },
      async () => {
        const lista = await supabase
          .from("apple_device_registrations")
          .select("pass_id")
          .eq("device_library_identifier", ID_DISPOSITIVO);
        assert.equal(lista.error?.code, "57014");
        const limpieza = await supabase
          .from("apple_device_registrations")
          .delete()
          .eq("pass_id", ID_FILA)
          .in("push_token", [TOKEN_APNS, TOKEN_APNS_DOS]);
        assert.equal(limpieza.error?.code, "57014");
      },
    );
  });
  await Sentry.flush(3_000);

  const esperados = filtrosOrdenados([
    ["select(pass_id)", `eq(device_library_identifier, ${REDACTADO})`],
    [`eq(pass_id, ${ID_FILA})`, `in(push_token, ${REDACTADO})`],
  ]);
  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 2);
  assert.deepEqual(
    filtrosOrdenados(errores.map((error) => (error.contexts as { supabase?: { query?: unknown } }).supabase?.query)),
    esperados,
  );
  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  const spans = (transacciones[0]?.spans ?? []) as Array<{ data?: Record<string, unknown> }>;
  const consultas = spans.filter((span) => span.data?.["db.table"] === "apple_device_registrations");
  assert.deepEqual(filtrosOrdenados(consultas.map((span) => span.data?.["db.query"])), esperados);

  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  for (const huella of [ID_DISPOSITIVO, TOKEN_APNS, TOKEN_APNS_DOS]) {
    assert.ok(!todo.includes(huella), `quedo ${huella} en lo que se mandaria a Sentry`);
  }
});

const USUARIO_SINTETICO = "persona_sintetica";

/**
 * Una peticion de un iPhone a la ruta de Apple Wallet (el dispositivo va en la
 * ruta) y la busqueda de @usuario del onboarding (va en ?username=), en el
 * servidor real: ni el dispositivo ni el @usuario llegan en request.url,
 * query_string, los atributos del span raiz, el nombre de la transaccion ni el
 * contexto de muestreo de la cabecera del sobre.
 */
test("el servidor manda la ruta de Apple Wallet sin el dispositivo y la del onboarding sin el username", async () => {
  const sobres = interceptarEnvios();
  const rutaWallet = `/api/wallet/apple/v1/devices/${ID_DISPOSITIVO}/registrations/pass.sintetico.vicino`;
  const limpia = `/api/wallet/apple/v1/devices/${REDACTADO}/registrations/pass.sintetico.vicino`;
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com${rutaWallet}?passesUpdatedSince=1733500000`,
        method: "GET",
        query_string: "passesUpdatedSince=1733500000",
        headers: { host: "vicinomarket.com" },
      },
    });
    await Sentry.startSpan(
      {
        name: `GET ${rutaWallet}`,
        op: "http.server",
        forceTransaction: true,
        attributes: {
          "http.target": `${rutaWallet}?passesUpdatedSince=1733500000`,
          "url.path": rutaWallet,
          "http.route": "/api/wallet/apple/v1/devices/[deviceId]/registrations/[passTypeId]",
        },
      },
      async () => {
        Sentry.captureException(new Error("sintetico-wallet"));
      },
    );
  });
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com/api/onboarding/usuario?username=${USUARIO_SINTETICO}`,
        method: "GET",
        query_string: `username=${USUARIO_SINTETICO}`,
        headers: { host: "vicinomarket.com" },
      },
    });
    await Sentry.startSpan(
      {
        name: "GET /api/onboarding/usuario",
        op: "http.server",
        forceTransaction: true,
        attributes: {
          "http.target": `/api/onboarding/usuario?username=${USUARIO_SINTETICO}`,
          "url.path": "/api/onboarding/usuario",
          "url.query": `?username=${USUARIO_SINTETICO}`,
        },
      },
      async () => {
        Sentry.captureException(new Error("sintetico-onboarding"));
      },
    );
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 2);
  const urls = errores.map((error) => String((error.request as Request).url)).sort();
  assert.ok(urls[0]?.startsWith("https://vicinomarket.com/api/onboarding/usuario"), urls[0]);
  assert.ok(urls[1]?.startsWith(`https://vicinomarket.com${limpia}`), urls[1]);
  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 2);
  assert.deepEqual(transacciones.map((transaccion) => transaccion.transaction).sort(), [
    "GET /api/onboarding/usuario",
    `GET ${limpia}`,
  ]);

  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  for (const huella of [ID_DISPOSITIVO, USUARIO_SINTETICO]) {
    assert.ok(!todo.includes(huella), `quedo ${huella} en lo que se mandaria a Sentry`);
  }
});

/** Quien entra con Google vuelve con su codigo, y el canje de Meta lleva el secreto de la app en la direccion. */
test("el servidor manda la vuelta de un inicio de sesion y un canje con Meta sin sus llaves", async () => {
  const SECRETO = "SECRETO_SINTETICO";
  const sobres = interceptarEnvios();
  const vuelta = `code=${SECRETO}-codigo&next=%2Fperfil`;
  const canje = "https://graph.facebook.com/v0.0/oauth/access_token";
  const queryDelCanje = `client_id=1&client_secret=${SECRETO}-app&code=${SECRETO}-meta`;
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com/auth/callback-server?${vuelta}`,
        method: "GET",
        query_string: vuelta,
        headers: { host: "vicinomarket.com", referer: `https://vicinomarket.com/auth/callback?${vuelta}` },
      },
    });
    Sentry.addBreadcrumb({ category: "http", type: "http", data: { url: canje, "http.method": "GET", "http.query": `?${queryDelCanje}` } });
    await Sentry.startSpan(
      {
        name: "GET /auth/callback-server",
        op: "http.server",
        forceTransaction: true,
        attributes: { "http.target": `/auth/callback-server?${vuelta}`, "url.query": `?${vuelta}` },
      },
      async () => {
        await Sentry.startSpan(
          {
            name: `fetch GET ${canje}?${queryDelCanje}`,
            op: "http.client",
            attributes: { "url.full": `${canje}?${queryDelCanje}`, "http.url": `${canje}?${queryDelCanje}`, "url.query": `?${queryDelCanje}` },
          },
          async () => {},
        );
        Sentry.captureException(new Error("sintetico-vuelta"));
      },
    );
  });
  await Sentry.flush(3_000);

  assert.equal(itemsDe(sobres, "event").length, 1);
  assert.equal(itemsDe(sobres, "transaction").length, 1);
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(todo.includes(`${canje}?client_id=1`), "el canje se sigue viendo, sin lo secreto");
  assert.ok(!todo.includes(SECRETO), "quedo una llave en lo que se mandaria a Sentry");
});

/**
 * En Vercel la peticion llega a la funcion con los parametros de la ruta
 * dinamica en la query (?nxtPdeviceId=...): la CDN los anade al enrutar y Next
 * los quita despues (normalizeCdnUrl), cuando el SDK ya leyo la URL. En una
 * revalidacion los repite en la cabecera x-now-route-matches. Aqui la ruta es
 * la plantilla, asi que el dispositivo solo viaja en la query y la cabecera.
 */
test("el servidor manda la URL que arma la CDN sin los parametros de ruta nxtP", async () => {
  const sobres = interceptarEnvios();
  const plantilla = "/api/wallet/apple/v1/devices/[deviceId]/registrations/[passTypeId]";
  const query = `nxtPdeviceId=${ID_DISPOSITIVO}&nxtPpassTypeId=pass.sintetico.vicino`;
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com${plantilla}?${query}`,
        method: "GET",
        query_string: query,
        headers: { host: "vicinomarket.com", "x-now-route-matches": query },
      },
    });
    await Sentry.startSpan(
      {
        name: `GET ${plantilla}`,
        op: "http.server",
        forceTransaction: true,
        attributes: {
          "http.target": `${plantilla}?${query}`,
          "url.query": `?${query}`,
          "http.route": plantilla,
          "http.request.header.x_now_route_matches": query,
        },
      },
      async () => {
        Sentry.captureException(new Error("sintetico-cdn"));
      },
    );
  });
  await Sentry.flush(3_000);

  assert.equal(itemsDe(sobres, "event").length, 1);
  assert.equal(itemsDe(sobres, "transaction").length, 1);
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(!todo.includes(ID_DISPOSITIVO), "quedo el dispositivo en lo que se mandaria a Sentry");
});

/** El enlace de invitacion a una comunidad: su token es un secreto y no debe llegar a Sentry. */
test("el evento enviado no lleva el token", async () => {
  const token = "0123456789abcdef".repeat(4);
  const ruta = `/comunidades/unirse/${token}`;
  const sobres = interceptarEnvios();
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com${ruta}?x=1`,
        method: "GET",
        query_string: "x=1",
        headers: { host: "vicinomarket.com", referer: `https://vicinomarket.com${ruta}/qr` },
      },
    });
    Sentry.addBreadcrumb({ category: "navigation", data: { from: "/", to: ruta } });
    await Sentry.startSpan(
      {
        name: `GET ${ruta}`,
        op: "http.server",
        forceTransaction: true,
        attributes: { "http.target": ruta, "url.path": ruta, "url.full": `https://vicinomarket.com${ruta}` },
      },
      async () => {
        Sentry.captureException(new Error("sintetico-invitacion"));
      },
    );
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  const request = error.request as Request;
  assert.equal(request.url, "https://vicinomarket.com/comunidades/unirse/[token]?x=1");
  assert.equal(request.headers?.referer, "https://vicinomarket.com/comunidades/unirse/[token]/qr");
  const migas = (error.breadcrumbs as Array<{ category?: string; data?: Record<string, unknown> }>) ?? [];
  assert.equal(migas.find((miga) => miga.category === "navigation")?.data?.to, "/comunidades/unirse/[token]");

  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  assert.equal(transacciones[0]?.transaction, "GET /comunidades/unirse/[token]");
  const traza = (transacciones[0]?.contexts as { trace?: { data?: Record<string, unknown> } }).trace;
  assert.equal(traza?.data?.["http.target"], "/comunidades/unirse/[token]");
  assert.equal(traza?.data?.["url.path"], "/comunidades/unirse/[token]");

  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(!todo.includes(token), "quedo el token en lo que se mandaria a Sentry");
});

test("onRequestError de la invitacion no deja el token en request_path", async () => {
  const token = "fedcba9876543210".repeat(4);
  const ruta = `/comunidades/unirse/${token}`;
  const { onRequestError } = await import("../../instrumentation");
  const sobres = interceptarEnvios();
  onRequestError(
    new Error("sintetico-invitacion"),
    { path: ruta, method: "GET", headers: { host: "vicinomarket.com", referer: `https://vicinomarket.com${ruta}` } },
    { routerKind: "App Router", routePath: "/comunidades/unirse/[token]", routeType: "render" },
  );
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const error = errores[0] ?? {};
  const nextjs = (error.contexts as { nextjs?: Record<string, unknown> }).nextjs;
  assert.equal(nextjs?.request_path, "/comunidades/unirse/[token]");
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(!todo.includes(token), "quedo el token en lo que se mandaria a Sentry");
});

/** El arbol del App Router en app/(marketplace)/comunidades/unirse/[token]/page.tsx. */
function arbolDeLaInvitacion(token: string): FlightRouterState {
  const pagina: FlightRouterState = ["__PAGE__", {}];
  const invitacion: FlightRouterState = [["token", token, "d", null], { children: pagina }];
  const unirse: FlightRouterState = ["unirse", { children: invitacion }];
  const comunidades: FlightRouterState = ["comunidades", { children: unirse }];
  return ["", { children: ["(marketplace)", { children: comunidades }] }];
}

/**
 * Al tocar "Unirme", la Server Action y la navegacion que la sigue llevan la
 * cabecera next-router-state-tree: el arbol de rutas que arma el cliente de
 * Next (prepareFlightRouterStateForRequest), con el token en claro. El SDK la
 * copia a request.headers del error y de la transaccion y, como atributo, al
 * span raiz. Cabecera hecha con el codigo REAL de Next 16.
 */
test("el arbol de rutas de Next no deja el token en el error, la transaccion ni sus spans", async () => {
  // Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
  const token = "ab".repeat(32);
  const arbol = prepareFlightRouterStateForRequest(arbolDeLaInvitacion(token));
  assert.ok(arbol.includes(token), "el arbol codificado ya no lleva el token: la prueba no probaria nada");
  const sobres = interceptarEnvios();
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: `https://vicinomarket.com/comunidades/unirse/${token}`,
        method: "POST",
        headers: {
          host: "vicinomarket.com",
          "next-action": "sintetico",
          "next-router-state-tree": arbol,
          // Los parametros de la ruta, como los manda Vercel (server/base-server.js).
          "x-now-route-matches": `nxtPtoken=${token}`,
          "x-matched-path": `nxtPtoken=${token}`,
        },
      },
    });
    await Sentry.startSpan(
      { name: "POST /comunidades/unirse/[token]", op: "http.server", forceTransaction: true },
      async () => {
        // Un span con la cabecera como atributo (asi la deja el span de segmento con span streaming).
        Sentry.startSpan(
          { name: "canjearInvitacion", op: "function", attributes: { "http.request.header.next_router_state_tree": arbol } },
          () => {},
        );
        Sentry.captureException(new Error("sintetico-canje"));
      },
    );
  });
  await Sentry.flush(3_000);

  const errores = itemsDe(sobres, "event");
  assert.equal(errores.length, 1);
  const request = errores[0]?.request as Request;
  assert.equal(request.headers?.["next-router-state-tree"], undefined);
  assert.equal(request.headers?.["next-action"], "sintetico");
  assert.equal(request.headers?.["x-now-route-matches"], undefined);
  assert.equal(request.headers?.["x-matched-path"], "nxtPtoken=[token]");

  const transacciones = itemsDe(sobres, "transaction");
  assert.equal(transacciones.length, 1);
  const transaccion = transacciones[0] ?? {};
  assert.equal((transaccion.request as Request | undefined)?.headers?.["next-router-state-tree"], undefined);
  const traza = (transaccion.contexts as { trace?: { data?: Record<string, unknown> } }).trace;
  // El SDK si copio las cabeceras al span raiz: la de la accion se queda; el arbol y x-now-route-matches, no.
  assert.equal(traza?.data?.["http.request.header.next_action"], "sintetico");
  assert.equal(traza?.data?.["http.request.header.next_router_state_tree"], undefined);
  assert.equal(traza?.data?.["http.request.header.x_now_route_matches"], undefined);
  assert.equal(traza?.data?.["http.request.header.x_matched_path"], "nxtPtoken=[token]");
  const spans = (transaccion.spans ?? []) as Array<{ description?: string; data?: Record<string, unknown> }>;
  const accion = spans.find((span) => span.description === "canjearInvitacion");
  assert.ok(accion, "falta el span de la accion");
  assert.equal(accion.data?.["http.request.header.next_router_state_tree"], undefined);

  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  assert.ok(!todo.includes(token), "quedo el token en lo que se mandaria a Sentry");
});
