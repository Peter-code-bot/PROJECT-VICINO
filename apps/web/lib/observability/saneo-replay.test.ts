import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import {
  integracionSaneoDeReplay,
  opcionesDeReplay,
  sanearEventoDeGrabacion,
  sanearEventoDeReplay,
  sanearSobreDeReplay,
  transporteConSaneoDeReplay,
} from "./saneo-replay";

// Datos sinteticos: la busqueda del panel, una zona (centro de Puebla) y un token firmado.
const CORREO = "correo%40ejemplo.com";
const LAT = "19.0414";
const LNG = "-98.2063";
const ADMIN = `https://vicinomarket.com/admin/users?q=${CORREO}&page=2`;
const MAPA = `https://vicinomarket.com/mapa?modo=cerca&lat=${LAT}&lng=${LNG}&radio=3000`;
const SNAPSHOT = `https://snapshot.apple-mapkit.com/api/v1/snapshot?center=${LAT}%2C${LNG}&signature=FIRMA_SINTETICA`;
const FIRMADA = "https://abc.supabase.co/storage/v1/object/sign/product-media/u/f.webp?token=TOKEN_SINTETICO";
const HUELLAS = ["correo", "ejemplo", "19.04", "98.20", "FIRMA_SINTETICA", "TOKEN_SINTETICO", "page=2"];

type Item = [Record<string, unknown>, unknown];
type Sobre = [Record<string, unknown>, Item[]];
type FabricaDeTransporte = Parameters<typeof transporteConSaneoDeReplay>[0];

const requerir = createRequire(import.meta.url);
/** El SDK de navegador y el core que trae @sentry/nextjs: los mismos que corren en la web. */
const requerirDeNext = createRequire(path.join(path.dirname(requerir.resolve("@sentry/nextjs/package.json")), "package.json"));
const SentryNavegador = requerirDeNext("@sentry/react") as typeof import("@sentry/react");
const core = requerirDeNext("@sentry/core") as {
  prepareEvent: (...args: unknown[]) => Promise<Record<string, unknown> | null>;
  getCurrentScope: () => unknown;
  getIsolationScope: () => unknown;
  serializeEnvelope: (sobre: unknown) => string | Uint8Array;
  parseEnvelope: (sobre: string | Uint8Array) => [Record<string, unknown>, Array<[Record<string, unknown>, unknown]>];
};

function sinHuellas(valor: unknown): void {
  const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const huella of HUELLAS) assert.ok(!texto.includes(huella), `quedo ${huella} en ${texto.slice(0, 600)}`);
}

/** Lee una ruta de claves e indices dentro de un valor sin tipo. */
function en(valor: unknown, ...ruta: Array<string | number>): unknown {
  return ruta.reduce<unknown>(
    (actual, paso) =>
      typeof actual === "object" && actual !== null ? (actual as Record<string | number, unknown>)[paso] : undefined,
    valor,
  );
}

function congelar<T>(valor: T): T {
  if (typeof valor === "object" && valor !== null) {
    Object.values(valor).forEach(congelar);
    Object.freeze(valor);
  }
  return valor;
}

/** Los tipos de rrweb: Meta 4, FullSnapshot 2, IncrementalSnapshot 3 (Mutation 0), Custom 5. */
function grabacionSintetica(): unknown[] {
  return [
    { type: 4, timestamp: 1, data: { href: ADMIN, width: 390, height: 844 } },
    {
      type: 2,
      timestamp: 2,
      data: {
        node: {
          type: 0,
          id: 1,
          childNodes: [
            {
              type: 2,
              id: 2,
              tagName: "html",
              attributes: {},
              childNodes: [
                {
                  type: 2,
                  id: 3,
                  tagName: "a",
                  attributes: { href: `https://vicinomarket.com/admin/users?q=${CORREO}&page=2`, class: "pagina" },
                  childNodes: [{ type: 3, id: 4, textContent: "*********" }],
                },
                { type: 2, id: 5, tagName: "a", attributes: { href: MAPA }, childNodes: [] },
                { type: 2, id: 6, tagName: "iframe", attributes: { rr_src: FIRMADA }, childNodes: [] },
                { type: 2, id: 7, tagName: "form", attributes: { action: `/admin/users?q=${CORREO}` }, childNodes: [] },
                { type: 2, id: 8, tagName: "div", attributes: { "data-lat": LAT, "data-zona": `${LAT},${LNG}` }, childNodes: [] },
                { type: 2, id: 9, tagName: "a", attributes: { href: "https://vicinomarket.com/perfil", class: "ok" }, childNodes: [] },
              ],
            },
          ],
        },
        initialOffset: { left: 0, top: 0 },
      },
    },
    {
      type: 3,
      timestamp: 3,
      data: {
        source: 0,
        texts: [],
        removes: [],
        adds: [{ parentId: 2, nextId: null, node: { type: 2, id: 10, tagName: "a", attributes: { href: MAPA }, childNodes: [] } }],
        attributes: [
          // Una propiedad CSS como clave (border-radius) NO es una coordenada: se queda.
          { id: 3, attributes: { href: `/buscar?q=pan&lat=${LAT}&lng=${LNG}`, style: { "border-radius": "4px" } } },
        ],
      },
    },
    {
      type: 5,
      timestamp: 4,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "navigation.push",
          description: `/admin/users?q=${CORREO}`,
          startTimestamp: 4,
          endTimestamp: 4,
          data: { previous: `/mapa?lat=${LAT}&lng=${LNG}` },
        },
      },
    },
    {
      type: 5,
      timestamp: 5,
      data: {
        tag: "performanceSpan",
        payload: { op: "resource.img", description: SNAPSHOT, startTimestamp: 5, endTimestamp: 5, data: { size: 10 } },
      },
    },
    {
      type: 5,
      timestamp: 6,
      data: {
        tag: "breadcrumb",
        payload: { timestamp: 6, type: "default", category: "navigation", data: { from: ADMIN, to: MAPA } },
      },
    },
  ];
}

test("sanearEventoDeGrabacion limpia el href del evento Meta, los atributos del DOM y los eventos propios de Replay", () => {
  const grabacion = congelar(grabacionSintetica());
  const limpia = grabacion.map((evento) => sanearEventoDeGrabacion(evento));
  sinHuellas(limpia);

  const [meta, completo, mutacion, navegacion, recurso, miga] = limpia;
  assert.equal(en(meta, "data", "href"), "https://vicinomarket.com/admin/users");
  const html = en(completo, "data", "node", "childNodes", 0);
  assert.equal(en(html, "childNodes", 0, "attributes", "href"), "https://vicinomarket.com/admin/users");
  assert.equal(en(html, "childNodes", 0, "attributes", "class"), "pagina");
  assert.equal(en(html, "childNodes", 1, "attributes", "href"), "https://vicinomarket.com/mapa?modo=cerca");
  assert.equal(
    en(html, "childNodes", 2, "attributes", "rr_src"),
    "https://abc.supabase.co/storage/v1/object/sign/product-media/u/f.webp",
  );
  assert.equal(en(html, "childNodes", 3, "attributes", "action"), "/admin/users");
  assert.deepEqual(en(html, "childNodes", 4, "attributes"), { "data-lat": "[redactado]", "data-zona": "[redactado]" });
  // Lo que no tenia nada se reutiliza tal cual.
  const htmlOriginal = en(grabacion[1], "data", "node", "childNodes", 0);
  assert.equal(en(html, "childNodes", 5), en(htmlOriginal, "childNodes", 5));
  assert.equal(en(html, "childNodes", 0, "childNodes", 0), en(htmlOriginal, "childNodes", 0, "childNodes", 0));

  assert.equal(en(mutacion, "data", "adds", 0, "node", "attributes", "href"), "https://vicinomarket.com/mapa?modo=cerca");
  assert.deepEqual(en(mutacion, "data", "attributes", 0, "attributes"), {
    href: "/buscar?q=pan",
    style: { "border-radius": "4px" },
  });

  assert.equal(en(navegacion, "data", "payload", "description"), "/admin/users");
  assert.equal(en(navegacion, "data", "payload", "data", "previous"), "/mapa");
  assert.equal(en(recurso, "data", "payload", "description"), "https://snapshot.apple-mapkit.com/api/v1/snapshot");
  assert.deepEqual(en(miga, "data", "payload", "data"), {
    from: "https://vicinomarket.com/admin/users",
    to: "https://vicinomarket.com/mapa?modo=cerca",
  });
});

test("sanearEventoDeGrabacion devuelve el mismo evento si no hay nada y null si el saneo revienta", () => {
  const pintura = congelar({
    type: 5,
    timestamp: 1,
    data: { tag: "performanceSpan", payload: { op: "paint", description: "first-contentful-paint", startTimestamp: 1, endTimestamp: 1 } },
  });
  assert.equal(sanearEventoDeGrabacion(pintura), pintura);
  const mouse = congelar({ type: 3, timestamp: 2, data: { source: 1, positions: [{ x: 10, y: 20, id: 3, timeOffset: 0 }] } });
  assert.equal(sanearEventoDeGrabacion(mouse), mouse);
  const roto = {
    type: 4,
    data: {
      get href(): string {
        throw new Error("sintetico");
      },
    },
  };
  assert.equal(sanearEventoDeGrabacion(roto), null);
});

test("sanearEventoDeReplay limpia urls y request del replay_event", () => {
  const evento = congelar({
    type: "replay_event",
    replay_id: "r".repeat(32),
    segment_id: 0,
    urls: [ADMIN, MAPA, "https://vicinomarket.com/perfil"],
    request: { url: ADMIN, headers: { Referer: MAPA, "User-Agent": "sintetico" } },
    error_ids: ["e".repeat(32)],
  });
  const limpio = sanearEventoDeReplay(evento);
  sinHuellas(limpio);
  assert.deepEqual(limpio.urls, [
    "https://vicinomarket.com/admin/users",
    "https://vicinomarket.com/mapa?modo=cerca",
    "https://vicinomarket.com/perfil",
  ]);
  assert.deepEqual(limpio.request, {
    url: "https://vicinomarket.com/admin/users",
    headers: { Referer: "https://vicinomarket.com/mapa?modo=cerca", "User-Agent": "sintetico" },
  });
  assert.equal(limpio.error_ids, evento.error_ids);
  const sinNada = congelar({ type: "replay_event", urls: ["/perfil"] });
  assert.equal(sanearEventoDeReplay(sinNada), sinNada);
});

/**
 * Replay arma su replay_event con prepareEvent (@sentry/core), que es lo que
 * prepareReplayEvent llama (@sentry/replay 10.75.2): los procesadores de las
 * integraciones corren tambien para este tipo. beforeSend, no.
 */
test("la integracion SaneoDeReplay corre en prepareEvent del SDK real para el replay_event", async () => {
  SentryNavegador.init({
    dsn: "https://sintetico@sintetico.invalid/5",
    transport: () => ({ send: async () => ({ statusCode: 200 }), flush: async () => true }),
    defaultIntegrations: false,
    integrations: [integracionSaneoDeReplay()],
  });
  try {
    const cliente = SentryNavegador.getClient();
    assert.ok(cliente);
    const base = { type: "replay_event", replay_id: "r".repeat(32), segment_id: 0, urls: [ADMIN, MAPA], timestamp: 1 };
    const preparado = await core.prepareEvent(
      cliente.getOptions(),
      base,
      { event_id: base.replay_id, integrations: ["SaneoDeReplay"] },
      core.getCurrentScope(),
      cliente,
      core.getIsolationScope(),
    );
    assert.ok(preparado, "prepareEvent descarto el replay_event");
    assert.deepEqual(preparado.urls, ["https://vicinomarket.com/admin/users", "https://vicinomarket.com/mapa?modo=cerca"]);
    // Y no toca los errores: esos pasan por beforeSend.
    const integracion = integracionSaneoDeReplay();
    const error = congelar({ type: undefined, request: { url: ADMIN } });
    assert.equal(integracion.processEvent(error), error);
  } finally {
    await SentryNavegador.close(1_000);
  }
});

function sobreDeReplay(grabacion: string | Uint8Array): Sobre {
  // La forma de createReplayEnvelope y prepareRecordingData (@sentry/replay 10.75.2).
  const largo = typeof grabacion === "string" ? new TextEncoder().encode(grabacion).length : grabacion.length;
  return [
    { event_id: "r".repeat(32), sent_at: "2026-11-22T00:00:00.000Z", sdk: { name: "sentry.javascript.nextjs", version: "10.75.2" } },
    [
      [{ type: "replay_event" }, { type: "replay_event", urls: [ADMIN], replay_id: "r".repeat(32), segment_id: 0 }],
      [{ type: "replay_recording", length: largo }, grabacion],
    ],
  ];
}

const CABECERA_DE_SEGMENTO = `${JSON.stringify({ segment_id: 0 })}\n`;

function comprimido(json: string): Uint8Array {
  const cabecera = new TextEncoder().encode(CABECERA_DE_SEGMENTO);
  const cuerpo = deflateSync(Buffer.from(json, "utf8"));
  const salida = new Uint8Array(cabecera.length + cuerpo.length);
  salida.set(cabecera);
  salida.set(cuerpo, cabecera.length);
  return salida;
}

/** Lee la grabacion de un sobre ya serializado y vuelto a leer, como haria Sentry. */
function grabacionLeida(sobre: Sobre): unknown[] {
  const [, items] = core.parseEnvelope(core.serializeEnvelope(sobre));
  const item = items.find(([cabecera]) => cabecera.type === "replay_recording");
  assert.ok(item, "el sobre perdio la grabacion");
  const bytes = item[1] instanceof Uint8Array ? item[1] : new TextEncoder().encode(String(item[1]));
  const salto = bytes.indexOf(10);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, salto + 1)), CABECERA_DE_SEGMENTO);
  const cuerpo = bytes.subarray(salto + 1);
  const json = cuerpo[0] === 0x78 ? inflateSync(cuerpo).toString("utf8") : new TextDecoder().decode(cuerpo);
  return JSON.parse(json) as unknown[];
}

test("sanearSobreDeReplay limpia una grabacion sin comprimir y la manda comprimida con su length correcto", async () => {
  const sobre = sobreDeReplay(`${CABECERA_DE_SEGMENTO}${JSON.stringify(grabacionSintetica())}`);
  const limpio = (await sanearSobreDeReplay(sobre)) as Sobre | undefined;
  assert.ok(limpio, "descarto un sobre valido");
  const [, items] = limpio;
  const grabacion = items[1]?.[1];
  assert.ok(grabacion instanceof Uint8Array, "deberia ir comprimida");
  assert.equal(items[1]?.[0].length, grabacion.length);
  const eventos = grabacionLeida(limpio);
  sinHuellas(eventos);
  sinHuellas(items[0]?.[1]);
  assert.equal(eventos.length, 6);
  assert.equal(en(eventos[0], "data", "href"), "https://vicinomarket.com/admin/users");
});

test("sanearSobreDeReplay descomprime la grabacion del worker del SDK, la limpia y la vuelve a comprimir", async () => {
  const sobre = sobreDeReplay(comprimido(JSON.stringify(grabacionSintetica())));
  const limpio = (await sanearSobreDeReplay(sobre)) as Sobre | undefined;
  assert.ok(limpio);
  const eventos = grabacionLeida(limpio);
  sinHuellas(eventos);
  assert.equal(eventos.length, 6);
  assert.equal(en(eventos[1], "data", "node", "childNodes", 0, "childNodes", 3, "attributes", "action"), "/admin/users");
});

test("sanearSobreDeReplay deja pasar los sobres que no son de Replay y descarta una grabacion ilegible", async () => {
  const error: Sobre = [{ event_id: "e".repeat(32) }, [[{ type: "event" }, { request: { url: ADMIN } }]]];
  assert.equal(await sanearSobreDeReplay(error), error);
  for (const ilegible of [
    `${CABECERA_DE_SEGMENTO}{no es json`,
    "sin cabecera",
    `${CABECERA_DE_SEGMENTO}{"no":"es lista"}`,
    new Uint8Array([123, 125, 10, 0x78, 0x9c, 1, 2, 3]),
  ]) {
    assert.equal(await sanearSobreDeReplay(sobreDeReplay(ilegible)), undefined, String(ilegible));
  }
});

test("transporteConSaneoDeReplay manda igual los demas sobres, limpia los de Replay y cuenta los descartados", async () => {
  const enviados: unknown[] = [];
  const descartes: Array<[string, string]> = [];
  const base = ((opciones: { recordDroppedEvent?: unknown }) => {
    assert.equal(typeof opciones.recordDroppedEvent, "function");
    return {
      send: async (sobre: unknown) => {
        enviados.push(sobre);
        return { statusCode: 200 };
      },
      flush: async () => true,
    };
  }) as unknown as FabricaDeTransporte;
  const transporte = transporteConSaneoDeReplay(base)({
    url: "https://sintetico.invalid/api/1/envelope/",
    recordDroppedEvent: (motivo: string, categoria: string) => descartes.push([motivo, categoria]),
  } as unknown as Parameters<FabricaDeTransporte>[0]);

  const error: Sobre = [{ event_id: "e".repeat(32) }, [[{ type: "event" }, { message: "sintetico" }]]];
  assert.deepEqual(await transporte.send(error as never), { statusCode: 200 });
  assert.equal(enviados[0], error, "un sobre de error se manda tal cual, sin copiarlo");

  await transporte.send(sobreDeReplay(`${CABECERA_DE_SEGMENTO}${JSON.stringify(grabacionSintetica())}`) as never);
  assert.equal(enviados.length, 2);
  sinHuellas(grabacionLeida(enviados[1] as Sobre));

  const respuesta = await transporte.send(sobreDeReplay(`${CABECERA_DE_SEGMENTO}{roto`) as never);
  assert.deepEqual(respuesta, {});
  assert.equal(enviados.length, 2, "una grabacion ilegible no sale");
  assert.deepEqual(descartes, [["before_send", "replay"]]);
  assert.equal(await transporte.flush(10), true);
});

test("opcionesDeReplay las acepta el replayIntegration real y no piden red ni compresion del SDK", () => {
  const opciones = opcionesDeReplay();
  assert.equal(opciones.maskAllText, true);
  assert.equal(opciones.blockAllMedia, true);
  assert.equal(opciones.maskAllInputs, true);
  assert.equal(opciones.useCompression, false);
  assert.deepEqual(opciones.networkDetailAllowUrls, []);
  assert.equal(opciones.beforeAddRecordingEvent, sanearEventoDeGrabacion);
  // Los tipos de "@sentry/react" en este paquete son los de la app nativa (10.43); el SDK es el 10.75.
  const crearReplay = SentryNavegador.replayIntegration as unknown as (opciones: unknown) => unknown;
  const integracion = crearReplay(opciones) as { name: string; _initialOptions: Record<string, unknown> };
  assert.equal(integracion.name, "Replay");
  assert.equal(integracion._initialOptions.beforeAddRecordingEvent, sanearEventoDeGrabacion);
  assert.equal(integracion._initialOptions.useCompression, false);
  assert.deepEqual(integracion._initialOptions.networkDetailAllowUrls, []);
});

// Al primer error el SDK sube la grabacion y la sigue subiendo cada 5 s, justo a quien tiene mala señal (VICINO-WEB-23).
test("una metrica que no contesto a tiempo no enciende la grabacion; un error de verdad si", () => {
  const crearReplay = SentryNavegador.replayIntegration as unknown as (opciones: unknown) => unknown;
  const { _initialOptions } = crearReplay(opcionesDeReplay()) as { _initialOptions: { beforeErrorSampling?: (evento: unknown) => boolean } };
  const graba = (value: string) => _initialOptions.beforeErrorSampling?.({ exception: { values: [{ type: "Error", value }] } });
  assert.equal(graba("TimeoutError: VICINO_METRICA_TIMEOUT"), false);
  assert.equal(graba("TimeoutError: VICINO_READ_TIMEOUT"), true);
  assert.equal(graba("e.token is undefined"), true);
});

test("sanearEventoDeGrabacion limpia URLs dentro de textos mas largos y no rompe el CSS", () => {
  const css = "/* tema */ .marca{text-align:center;border-radius:4px} .mapa{background:url(/mapa?lat=19.0414&lng=-98.2063)}";
  const evento = congelar({
    type: 2,
    timestamp: 1,
    data: {
      node: {
        type: 2,
        tagName: "div",
        attributes: {
          srcset: `https://vicinomarket.com/a.webp?w=1 1x, ${ADMIN} 2x`,
          style: `background: url("${MAPA}") no-repeat`,
          "data-css": css,
        },
        childNodes: [{ type: 2, tagName: "style", attributes: {}, childNodes: [{ type: 3, textContent: css }] }],
      },
    },
  });
  const limpio = sanearEventoDeGrabacion(evento);
  sinHuellas(limpio);
  assert.equal(
    en(limpio, "data", "node", "attributes", "srcset"),
    "https://vicinomarket.com/a.webp?w=1 1x, https://vicinomarket.com/admin/users 2x",
  );
  assert.equal(en(limpio, "data", "node", "attributes", "style"), 'background: url("https://vicinomarket.com/mapa?modo=cerca") no-repeat');
  // El CSS que empieza con un comentario no se lee como URL: sus declaraciones se quedan.
  const cssLimpio = "/* tema */ .marca{text-align:center;border-radius:4px} .mapa{background:url(/mapa)}";
  assert.equal(en(limpio, "data", "node", "attributes", "data-css"), cssLimpio);
  assert.equal(en(limpio, "data", "node", "childNodes", 0, "childNodes", 0, "textContent"), cssLimpio);
});

test("el login con la busqueda del panel en ?next= sale limpio de la grabacion, codificado una o dos veces", () => {
  for (const login of [
    "https://vicinomarket.com/login?next=%2Fadmin%2Fusers%3Fq%3Dcorreo%40ejemplo.com",
    "https://vicinomarket.com/login?next=%252Fadmin%252Fusers%253Fq%253Dcorreo%2540ejemplo.com",
  ]) {
    const meta = sanearEventoDeGrabacion(congelar({ type: 4, timestamp: 1, data: { href: login, width: 1, height: 1 } }));
    assert.equal(en(meta, "data", "href"), "https://vicinomarket.com/login?next=%2Fadmin%2Fusers");
    const navegacion = sanearEventoDeGrabacion(
      congelar({
        type: 5,
        timestamp: 2,
        data: { tag: "performanceSpan", payload: { op: "navigation.push", description: login, data: { previous: login } } },
      }),
    );
    sinHuellas([meta, navegacion]);
  }
});
