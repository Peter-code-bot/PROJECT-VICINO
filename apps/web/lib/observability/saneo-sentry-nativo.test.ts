import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { quedaHuella } from "../pruebas/huella";
import { crearInicializadorSentry } from "./sentry-nativo";
import { sanearBreadcrumb } from "./saneo-ubicacion";

type Modulos = Awaited<ReturnType<Parameters<typeof crearInicializadorSentry>[0]>>;
type OpcionesNativas = Parameters<Modulos[0]["init"]>[0];
type Sobre = [unknown, Array<[{ type: string }, { breadcrumbs?: unknown }]>];

test("quedaHuella: una huella de coordenada no se confunde con una marca de tiempo ni con una hora", () => {
  // Marcas de tiempo y horas del sobre: no son fugas.
  assert.equal(quedaHuella('{"timestamp":1796500019.045}', "19.04"), false);
  assert.equal(quedaHuella('{"start_timestamp":1796552798.2041}', "98.20"), false);
  assert.equal(quedaHuella('{"sent_at":"2026-12-06T10:30:19.045Z"}', "19.04"), false);
  // Coordenadas filtradas: si se detectan, tambien dentro de un escape %XX.
  assert.equal(quedaHuella('{"lat":19.0414}', "19.04"), true);
  assert.equal(quedaHuella('{"lng":-98.2063}', "98.20"), true);
  assert.equal(quedaHuella("zona 19.041,-98.206", "98.20"), true);
  assert.equal(quedaHuella("/buscar?coords=%2219.0414%22", "19.04"), true);
  assert.equal(quedaHuella("/buscar?coords=%252219.0414", "19.04"), true);
  assert.equal(quedaHuella('{"user":"correo"}', "correo"), true);
});

// Centro de Puebla (zona por defecto de la app): coordenada de ciudad, no de una persona.
const LAT = "19.0414";
const LNG = "-98.2063";
const COOKIE_ZONA = "19.041,-98.206";

const requerir = createRequire(import.meta.url);

/**
 * El mismo camino que la app Android: crearInicializadorSentry arma las
 * opciones y @sentry/capacitor se las pasa al SDK React 10.43 por el callback.
 * Aqui el modulo nativo es falso (sin puente ni red) y el SDK React es el real,
 * con un transporte que solo guarda los sobres.
 */
test("la app nativa manda los breadcrumbs sin coordenadas (SDK React 10.43 real)", async (t) => {
  const ventanaPrevia = Object.getOwnPropertyDescriptor(globalThis, "window");
  // plataformaNativa() lee window.Capacitor al iniciar; en Node no existe.
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Capacitor: { getPlatform: () => "android" } },
  });
  t.after(() => {
    if (ventanaPrevia) Object.defineProperty(globalThis, "window", ventanaPrevia);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const react = requerir("@sentry/react") as Modulos[1];
  const sobres: Sobre[] = [];
  const transporte = () => ({
    send: async (sobre: Sobre) => {
      sobres.push(sobre);
      return { statusCode: 200 };
    },
    flush: async () => true,
  });
  let opcionesVistas: OpcionesNativas | undefined;
  const nativo = {
    init: (opciones: OpcionesNativas, alIniciar: (final: object) => void) => {
      opcionesVistas = opciones;
      alIniciar({
        ...opciones,
        dsn: "https://sintetico@sintetico.invalid/7",
        transport: transporte,
        defaultIntegrations: false,
      });
    },
  } as unknown as Modulos[0];

  const arranque = crearInicializadorSentry(async () => [nativo, react]);
  assert.equal((await arranque.init()).state, "ready");
  try {
    assert.equal(opcionesVistas?.beforeBreadcrumb, sanearBreadcrumb);
    react.addBreadcrumb({ category: "navigation", data: { from: "/", to: `/rankings?lat=${LAT}&lng=${LNG}` } });
    react.addBreadcrumb({
      category: "fetch",
      type: "http",
      data: {
        method: "GET",
        url: `/api/session/home?#vicino_location=${COOKIE_ZONA};vicino_radius=10000`,
        status_code: 200,
      },
    });
    react.captureException(new Error("sintetico"));
    await react.flush(2_000);

    const eventos = sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === "event");
    assert.equal(eventos.length, 1);
    const migas = eventos[0]?.[1].breadcrumbs as Array<{ category: string; data: Record<string, unknown> }>;
    assert.deepEqual(
      migas.map((miga) => [miga.category, miga.data]),
      [
        ["navigation", { from: "/", to: "/rankings" }],
        ["fetch", { method: "GET", url: "/api/session/home", status_code: 200 }],
      ],
    );
    const todo = JSON.stringify(sobres);
    for (const huella of ["19.04", "98.20"]) assert.ok(!quedaHuella(todo, huella), `quedo ${huella}`);
  } finally {
    await react.close(1_000);
  }
});

/**
 * Los errores de JS de la app (los del WebView) pasan por beforeSend del SDK
 * React, igual que en la web: request, migas y contextos sin coordenadas ni la
 * busqueda del panel, y el ruido conocido fuera. Las metricas de ruta siguen
 * saliendo sin request, usuario, migas, contextos ni spans, sin mutar el evento.
 */
test("la app nativa manda sus errores saneados, tira el ruido y mantiene las metricas sin contexto", async (t) => {
  const ventanaPrevia = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Capacitor: { getPlatform: () => "android" } },
  });
  t.after(() => {
    if (ventanaPrevia) Object.defineProperty(globalThis, "window", ventanaPrevia);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const react = requerir("@sentry/react") as Modulos[1];
  // El cliente de la prueba anterior sigue en el scope y el arranque lo daria por listo sin iniciar.
  react.getCurrentScope().setClient(undefined);
  const sobres: Sobre[] = [];
  const transporte = () => ({
    send: async (sobre: Sobre) => {
      sobres.push(sobre);
      return { statusCode: 200 };
    },
    flush: async () => true,
  });
  let opcionesVistas: OpcionesNativas | undefined;
  const nativo = {
    init: (opciones: OpcionesNativas, alIniciar: (final: object) => void) => {
      opcionesVistas = opciones;
      alIniciar({ ...opciones, dsn: "https://sintetico@sintetico.invalid/8", transport: transporte, defaultIntegrations: false });
    },
  } as unknown as Modulos[0];

  const arranque = crearInicializadorSentry(async () => [nativo, react]);
  assert.equal((await arranque.init()).state, "ready");
  try {
    const beforeSend = opcionesVistas?.beforeSend;
    assert.ok(beforeSend, "falta beforeSend en la app nativa");
    // Lo que pondria HttpContext en el WebView: la URL de la pagina y el Referer.
    react.addEventProcessor((evento) => ({
      ...evento,
      request: {
        url: `https://localhost/admin/users?q=correo%40ejemplo.com`,
        headers: { Referer: `https://localhost/mapa?lat=${LAT}&lng=${LNG}`, "User-Agent": "sintetico" },
      },
    }));
    react.addBreadcrumb({ category: "navigation", data: { from: "/admin", to: `/admin/users?q=correo%40ejemplo.com` } });
    // La sesion de admin caduco: el middleware manda al login con la busqueda en ?next=.
    react.addBreadcrumb({
      category: "navigation",
      data: { from: "/admin", to: "/login?next=%2Fadmin%2Fusers%3Fq%3Dcorreo%40ejemplo.com" },
    });
    react.captureException(new Error("sintetico-nativo"));
    react.captureException(new Error("ResizeObserver loop completed with undelivered notifications."));
    // El aviso de redirect() al publicar o editar (CAPACITOR-2 y CAPACITOR-7): la app navega bien.
    react.captureException(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/vender;303;" }));
    await react.flush(2_000);

    const eventos = sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === "event");
    assert.equal(eventos.length, 1, "el ruido conocido y el aviso de redirect() no deben salir");
    const evento = eventos[0]?.[1] as { request?: { url?: string; headers?: Record<string, string> }; breadcrumbs?: Array<{ data?: unknown }> };
    assert.equal(evento.request?.url, "https://localhost/admin/users");
    assert.equal(evento.request?.headers?.Referer, "https://localhost/mapa");
    const navegacion = evento.breadcrumbs?.find((miga) => JSON.stringify(miga.data).includes("/admin/users"));
    assert.deepEqual(navegacion?.data, { from: "/admin", to: "/admin/users" });
    const login = evento.breadcrumbs?.find((miga) => JSON.stringify(miga.data).includes("/login"));
    assert.deepEqual(login?.data, { from: "/admin", to: "/login?next=%2Fadmin%2Fusers" });
    const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
    for (const huella of ["19.04", "98.20", "correo", "ejemplo"]) assert.ok(!quedaHuella(todo, huella), `quedo ${huella}`);

    // beforeSendTransaction: mismo resultado que antes, pero sin mutar lo que recibe.
    const beforeSendTransaction = opcionesVistas?.beforeSendTransaction;
    assert.ok(beforeSendTransaction);
    const metrica = Object.freeze({
      type: "transaction" as const,
      transaction: "native.route_commit_ms",
      request: Object.freeze({ url: `https://localhost/mapa?lat=${LAT}` }),
      user: Object.freeze({ id: "u-sintetico" }),
      breadcrumbs: Object.freeze([Object.freeze({ category: "navigation" })]),
      contexts: Object.freeze({
        trace: Object.freeze({ trace_id: "a".repeat(32), span_id: "b".repeat(16), data: Object.freeze({ route_category: "home" }) }),
        app: Object.freeze({ app_name: "vicino" }),
      }),
      spans: Object.freeze([Object.freeze({ span_id: "c".repeat(16) })]),
    });
    const limpia = (await beforeSendTransaction(metrica as never, {} as never)) as Record<string, unknown> | null;
    assert.ok(limpia);
    assert.equal(limpia.request, undefined);
    assert.equal(limpia.user, undefined);
    assert.equal(limpia.breadcrumbs, undefined);
    assert.deepEqual(limpia.contexts, { trace: metrica.contexts.trace });
    assert.deepEqual(limpia.spans, []);
    assert.equal(limpia.transaction, "native.route_commit_ms");
    assert.equal(metrica.request.url, `https://localhost/mapa?lat=${LAT}`, "no debe mutar el evento recibido");
  } finally {
    await react.close(1_000);
  }
});
