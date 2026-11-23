import assert from "node:assert/strict";
import test from "node:test";
import { sanearBreadcrumb, sanearEvento, sanearSpanEnviado } from "./saneo-ubicacion";

// La busqueda del panel de admin (/admin/users?q=<nombre, correo o codigo>). Datos sinteticos.
const CORREO = "correo@ejemplo.com";
const CORREO_CODIFICADO = "correo%40ejemplo.com";
const BUSQUEDA = `/admin/users?q=${CORREO_CODIFICADO}&role=seller&page=2`;
const ABSOLUTA = `https://vicinomarket.com${BUSQUEDA}`;

function sinBusqueda(valor: unknown): void {
  const texto = JSON.stringify(valor);
  for (const huella of ["correo", "ejemplo", "role=seller", "page=2"]) {
    assert.ok(!texto.includes(huella), `quedo ${huella} en ${texto}`);
  }
}

function congelar<T>(valor: T): T {
  if (typeof valor === "object" && valor !== null) {
    Object.values(valor).forEach(congelar);
    Object.freeze(valor);
  }
  return valor;
}

test("las migas del navegador no llevan la busqueda del admin: navegacion, fetch RSC y xhr", () => {
  const navegacion = sanearBreadcrumb(
    congelar({ category: "navigation", data: { from: `/admin/users?q=${CORREO}`, to: BUSQUEDA } }),
  );
  assert.deepEqual(navegacion?.data, { from: "/admin/users", to: "/admin/users" });

  // La peticion RSC que hace el App Router al navegar entre paginas del panel.
  const rsc = sanearBreadcrumb(
    congelar({
      category: "fetch",
      type: "http",
      data: { method: "GET", url: `${BUSQUEDA}&_rsc=1a2b3`, status_code: 200 },
    }),
  );
  assert.deepEqual(rsc?.data, { method: "GET", url: "/admin/users", status_code: 200 });

  const xhr = sanearBreadcrumb(congelar({ category: "xhr", type: "http", data: { method: "GET", url: ABSOLUTA } }));
  assert.equal(xhr?.data.url, "https://vicinomarket.com/admin/users");

  // La miga http del servidor: url sin query y la query aparte.
  const servidor = sanearBreadcrumb(
    congelar({
      category: "http",
      type: "http",
      data: { url: "https://vicinomarket.com/admin/users", "http.query": `?q=${CORREO_CODIFICADO}`, "http.fragment": "#x" },
    }),
  );
  assert.deepEqual(servidor?.data, { url: "https://vicinomarket.com/admin/users" });

  for (const miga of [navegacion, rsc, xhr, servidor]) sinBusqueda(miga);
});

test("un error del panel sale sin la busqueda en request, query_string, Referer, transaccion ni contexts", () => {
  const evento = congelar({
    event_id: "0".repeat(32),
    transaction: `GET ${BUSQUEDA}`,
    request: {
      url: ABSOLUTA,
      method: "GET",
      query_string: `q=${CORREO_CODIFICADO}&role=seller&page=2`,
      headers: {
        host: "vicinomarket.com",
        Referer: `https://vicinomarket.com/admin/users?q=${CORREO}`,
        "User-Agent": "sintetico",
      },
    },
    contexts: {
      nextjs: { request_path: BUSQUEDA, router_path: "/admin/users", route_type: "render" },
      trace: {
        trace_id: "a".repeat(32),
        span_id: "b".repeat(16),
        data: {
          "http.target": BUSQUEDA,
          "url.full": ABSOLUTA,
          "url.path": "/admin/users",
          "url.query": `?q=${CORREO_CODIFICADO}`,
          "http.query": `q=${CORREO_CODIFICADO}`,
          "http.request.header.referer": `https://vicinomarket.com/admin/users?q=${CORREO}`,
        },
      },
    },
  });
  const limpio = sanearEvento(evento);

  sinBusqueda(limpio);
  assert.equal(limpio.transaction, "GET /admin/users");
  assert.equal(limpio.request.url, "https://vicinomarket.com/admin/users");
  assert.equal(limpio.request.query_string, undefined);
  assert.deepEqual(limpio.request.headers, {
    host: "vicinomarket.com",
    Referer: "https://vicinomarket.com/admin/users",
    "User-Agent": "sintetico",
  });
  assert.equal(limpio.contexts.nextjs.request_path, "/admin/users");
  assert.deepEqual(limpio.contexts.trace.data, {
    "http.target": "/admin/users",
    "url.full": "https://vicinomarket.com/admin/users",
    "url.path": "/admin/users",
    "http.request.header.referer": "https://vicinomarket.com/admin/users",
  });
});

test("en un evento del panel la query_string sale entera aunque no traiga URL, como objeto o como pares", () => {
  const comoObjeto = sanearEvento({
    request: { query_string: { q: CORREO, page: "2" } },
    contexts: { nextjs: { request_path: "/admin/users", router_path: "/admin/users" } },
  });
  assert.equal(comoObjeto.request.query_string, undefined);
  const comoPares = sanearEvento({
    transaction: "GET /admin/users",
    request: { query_string: [["q", CORREO]] },
  });
  assert.equal(comoPares.request.query_string, undefined);
  const porLaTraza = sanearEvento({
    request: { query_string: `q=${CORREO}` },
    contexts: { trace: { data: { "url.path": "/admin/users" } } },
  });
  assert.equal(porLaTraza.request.query_string, undefined);
  // Fuera del panel se conserva, sin coordenadas.
  const busquedaNormal = sanearEvento({
    request: { url: "https://vicinomarket.com/buscar?q=pan", query_string: "q=pan&lat=19.0414" },
  });
  assert.equal(busquedaNormal.request.query_string, "q=pan");
});

test("una transaccion del panel sale sin la busqueda en spans, migas y la navegacion del navegador", () => {
  const transaccion = congelar({
    type: "transaction" as const,
    transaction: "/admin/users",
    request: { url: ABSOLUTA },
    contexts: {
      trace: {
        trace_id: "a".repeat(32),
        span_id: "b".repeat(16),
        data: { "sentry.op": "navigation", "url.full": ABSOLUTA, "url.path": "/admin/users" },
      },
    },
    spans: [
      {
        description: `GET ${BUSQUEDA}&_rsc=1a2b3`,
        data: {
          type: "fetch",
          url: `${BUSQUEDA}&_rsc=1a2b3`,
          "http.query": `?q=${CORREO_CODIFICADO}&_rsc=1a2b3`,
          "http.method": "GET",
        },
      },
      {
        description: "GET https://vicinomarket.com/admin/users",
        data: { "url.full": ABSOLUTA, "server.address": "vicinomarket.com", "http.query": `?q=${CORREO_CODIFICADO}` },
      },
    ],
    breadcrumbs: [{ category: "navigation", data: { from: "/admin", to: BUSQUEDA } }],
  });
  const limpia = sanearEvento(transaccion);

  sinBusqueda(limpia);
  assert.equal(limpia.request.url, "https://vicinomarket.com/admin/users");
  assert.equal(limpia.contexts.trace.data["url.full"], "https://vicinomarket.com/admin/users");
  assert.deepEqual(limpia.spans[0], {
    description: "GET /admin/users",
    data: { type: "fetch", url: "/admin/users", "http.method": "GET" },
  });
  assert.deepEqual(limpia.spans[1]?.data, {
    "url.full": "https://vicinomarket.com/admin/users",
    "server.address": "vicinomarket.com",
  });
  assert.deepEqual(limpia.breadcrumbs, [{ category: "navigation", data: { from: "/admin", to: "/admin/users" } }]);
});

test("el contexto de muestreo que va en la cabecera del sobre tampoco lleva la busqueda", () => {
  // createEventEnvelopeHeaders (@sentry/core) copia sdkProcessingMetadata.dynamicSamplingContext
  // a la cabecera `trace` del sobre: no pasa por request ni por transaction.
  const evento = congelar({
    transaction: "/admin/users",
    sdkProcessingMetadata: {
      dynamicSamplingContext: { trace_id: "a".repeat(32), transaction: `GET ${BUSQUEDA}`, public_key: "sintetico" },
      otraCosa: { x: 1 },
    },
  });
  const limpio = sanearEvento(evento);
  sinBusqueda(limpio);
  assert.deepEqual(limpio.sdkProcessingMetadata, {
    dynamicSamplingContext: { trace_id: "a".repeat(32), transaction: "GET /admin/users", public_key: "sintetico" },
    otraCosa: { x: 1 },
  });
  assert.equal(limpio.sdkProcessingMetadata.otraCosa, evento.sdkProcessingMetadata.otraCosa);
  const sinNada = congelar({ sdkProcessingMetadata: { dynamicSamplingContext: { transaction: "/admin/users" } } });
  assert.equal(sanearEvento(sinNada), sinNada);
});

test("el login al que manda el middleware lleva la busqueda del admin en next y tambien sale limpia", () => {
  const login = `https://vicinomarket.com/login?next=${encodeURIComponent(BUSQUEDA)}`;
  const limpio = sanearEvento({
    request: { url: login, query_string: `next=${encodeURIComponent(BUSQUEDA)}` },
    contexts: { trace: { data: { "http.response.header.location": login } } },
    breadcrumbs: [{ category: "navigation", data: { from: BUSQUEDA, to: login } }],
  });
  sinBusqueda(limpio);
  assert.equal(limpio.request.url, `https://vicinomarket.com/login?next=${encodeURIComponent("/admin/users")}`);
  assert.equal(limpio.request.query_string, `next=${encodeURIComponent("/admin/users")}`);
});

// Lo que arma el login cuando la sesion de admin caduca en una busqueda (lib/auth/acceso-invitado.ts,
// loginPara, desde lib/supabase/middleware.ts): la ruta del panel con su query, codificada en ?next=.
const NEXT_UNA_VEZ = "/login?next=%2Fadmin%2Fusers%3Fq%3Dcorreo%40ejemplo.com";
const NEXT_DOS_VECES = "/login?next=%252Fadmin%252Fusers%253Fq%253Dcorreo%2540ejemplo.com";
const LOGIN_LIMPIO = "/login?next=%2Fadmin%2Fusers";

test("el ?next= del login con la busqueda del panel sale limpio en cada parte del evento, codificado una o dos veces", () => {
  for (const login of [NEXT_UNA_VEZ, NEXT_DOS_VECES]) {
    const absoluta = `https://vicinomarket.com${login}`;
    const query = login.slice(login.indexOf("?") + 1);
    const evento = congelar({
      transaction: `GET ${login}`,
      request: {
        url: absoluta,
        query_string: query,
        headers: { Referer: absoluta, "x-forwarded-uri": login },
      },
      breadcrumbs: [
        { category: "navigation", data: { from: login, to: "/perfil" } },
        { category: "fetch", data: { method: "GET", url: `${login}&_rsc=1a2b3` } },
      ],
      spans: [
        {
          description: `GET ${absoluta}`,
          data: { "url.full": absoluta, "http.target": login, "http.query": `?${query}`, "server.address": "vicinomarket.com" },
        },
      ],
      contexts: {
        nextjs: { request_path: login, router_path: "/login" },
        trace: {
          data: {
            "url.full": absoluta,
            "http.request.header.referer": absoluta,
            "http.response.header.location": absoluta,
            "http.request.header.x_original_url": login,
          },
        },
      },
      sdkProcessingMetadata: { dynamicSamplingContext: { transaction: `GET ${login}` } },
    });
    const limpio = sanearEvento(evento);
    sinBusqueda(limpio);
    assert.equal(limpio.transaction, `GET ${LOGIN_LIMPIO}`);
    assert.equal(limpio.request.url, `https://vicinomarket.com${LOGIN_LIMPIO}`);
    assert.equal(limpio.request.query_string, "next=%2Fadmin%2Fusers");
    assert.deepEqual(limpio.request.headers, {
      Referer: `https://vicinomarket.com${LOGIN_LIMPIO}`,
      "x-forwarded-uri": LOGIN_LIMPIO,
    });
    assert.deepEqual(limpio.breadcrumbs[0]?.data, { from: LOGIN_LIMPIO, to: "/perfil" });
    assert.equal(limpio.breadcrumbs[1]?.data.url, `${LOGIN_LIMPIO}&_rsc=1a2b3`);
    assert.deepEqual(limpio.spans[0], {
      description: `GET https://vicinomarket.com${LOGIN_LIMPIO}`,
      data: {
        "url.full": `https://vicinomarket.com${LOGIN_LIMPIO}`,
        "http.target": LOGIN_LIMPIO,
        "http.query": "?next=%2Fadmin%2Fusers",
        "server.address": "vicinomarket.com",
      },
    });
    assert.equal(limpio.contexts.nextjs.request_path, LOGIN_LIMPIO);
    assert.deepEqual(limpio.contexts.trace.data, {
      "url.full": `https://vicinomarket.com${LOGIN_LIMPIO}`,
      "http.request.header.referer": `https://vicinomarket.com${LOGIN_LIMPIO}`,
      "http.response.header.location": `https://vicinomarket.com${LOGIN_LIMPIO}`,
      "http.request.header.x_original_url": LOGIN_LIMPIO,
    });
    assert.equal(limpio.sdkProcessingMetadata.dynamicSamplingContext.transaction, `GET ${LOGIN_LIMPIO}`);
  }
});

test("en un evento del panel ningun filtro de PostgREST conserva su valor; fuera del panel la busqueda normal se queda", () => {
  const consulta = ["select(id,nombre)", "ilike(email, %correo@ejemplo.com%)", "eq(user_id, U1234567)"];
  const delPanel = sanearEvento({
    transaction: "GET /admin/users",
    spans: [{ description: "from(profiles)", data: { "db.table": "profiles", "db.query": consulta } }],
    contexts: { supabase: { query: consulta } },
  });
  sinBusqueda(delPanel);
  assert.ok(!JSON.stringify(delPanel).includes("U1234567"));
  const fuera = sanearEvento({
    transaction: "GET /buscar",
    spans: [{ description: "from(products_services)", data: { "db.query": ["ilike(titulo, %pan%)"] } }],
  });
  assert.deepEqual(fuera.spans[0]?.data["db.query"], ["ilike(titulo, %pan%)"]);
});

test("la navegacion que sale del panel conserva la query del destino, sin coordenadas", () => {
  const miga = sanearBreadcrumb({
    category: "navigation",
    data: { from: `/admin/users?q=${CORREO_CODIFICADO}`, to: "/buscar?q=pan&lat=19.0414&lng=-98.2063" },
  });
  assert.deepEqual(miga?.data, { from: "/admin/users", to: "/buscar?q=pan" });
});

test("los argumentos de una miga de console y la query_string como objeto tampoco llevan la busqueda", () => {
  const consola = sanearBreadcrumb({
    category: "console",
    message: "texto libre: pasa tal cual",
    data: {
      logger: "console",
      arguments: ["fallo al abrir", `/admin/users?q=${CORREO}`, { lat: 19.0414, lng: -98.2063, pagina: 2 }, "19.0414,-98.2063"],
    },
  });
  assert.deepEqual(consola?.data, {
    logger: "console",
    arguments: ["fallo al abrir", "/admin/users", { lat: "[redactado]", lng: "[redactado]", pagina: 2 }, "[redactado]"],
  });
  const comoObjeto = sanearEvento({ request: { query_string: { next: `/admin/users?q=${CORREO}`, modo: "1" } } });
  assert.deepEqual(comoObjeto.request.query_string, { next: "/admin/users", modo: "1" });
  const comoPares = sanearEvento({ request: { query_string: [["next", `/admin/users?q=${CORREO}`]] } });
  assert.deepEqual(comoPares.request.query_string, [["next", "/admin/users"]]);
});

test("un span suelto (INP) sale sin la busqueda en su nombre de transaccion", () => {
  const span = congelar({
    span_id: "c".repeat(16),
    description: "body > div > a.pagina",
    op: "ui.interaction.click",
    data: { transaction: `/admin/users?q=${CORREO_CODIFICADO}`, "sentry.op": "ui.interaction.click" },
  });
  const limpio = sanearSpanEnviado(span);
  sinBusqueda(limpio);
  assert.equal(limpio.data.transaction, "/admin/users");
  assert.equal(limpio.description, "body > div > a.pagina");
  const sinNada = congelar({ span_id: "d".repeat(16), description: "body > button", data: { "sentry.op": "x" } });
  assert.equal(sanearSpanEnviado(sinNada), sinNada);
});

test("si ni el respaldo puede copiar el evento, sale lo minimo y nunca el evento tal cual", () => {
  const evento = {
    event_id: "4".repeat(32),
    level: "error",
    exception: { values: [{ type: "Error", value: "sintetico" }] },
    get request(): unknown {
      throw new Error("sintetico");
    },
  };
  const resultado = sanearEvento(evento) as Record<string, unknown>;
  assert.ok(resultado !== null);
  assert.equal(resultado.event_id, evento.event_id);
  assert.equal(resultado.exception, evento.exception);
  assert.ok(!("request" in resultado), "el evento minimo no lleva request");
});
