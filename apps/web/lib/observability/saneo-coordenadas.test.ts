import assert from "node:assert/strict";
import test from "node:test";
import {
  REDACTADO,
  esClaveDeUbicacion,
  pareceCoordenada,
  redactarCoordenadas,
  sanearConsultaPostgrest,
} from "./saneo-coordenadas";
import { sanearEvento } from "./saneo-ubicacion";

// Centro de Puebla (zona por defecto de la app): coordenada de ciudad, no de una persona.
const LAT = 19.0414;
const LNG = -98.2063;

function sinCoordenadas(valor: unknown): void {
  const texto = JSON.stringify(valor);
  for (const huella of ["19.04", "98.20", "0414", "2063"]) {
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

test("esClaveDeUbicacion reconoce las claves que de verdad viajan, con prefijos y en camelCase", () => {
  const deUbicacion = [
    "lat",
    "LNG",
    "p_lat",
    "p_user_lng",
    "user_lat",
    "request_lat",
    "ubicacion_lat",
    "ubicacion_geo",
    "centro_lng",
    "coverage_center",
    "center",
    "bounds",
    "west",
    "south",
    "east",
    "north",
    "radius",
    "radius_meters",
    "p_radius_meters",
    "radio_km",
    "vicino_location",
    "vicino_radius",
    "centroLng",
    "userLat",
    "data-lat",
    "geom",
    "geog",
    "coordinates",
    "ubicación",
    "lat1",
  ];
  for (const clave of deUbicacion) assert.ok(esClaveDeUbicacion(clave), `deberia contar ${clave}`);

  const otras = ["trust_points", "npoints", "category", "status", "pointerType", "positions", "id", "nombre", "q", "page"];
  for (const clave of otras) assert.ok(!esClaveDeUbicacion(clave), `no deberia contar ${clave}`);
});

test("pareceCoordenada detecta WKT, EWKT, EWKB, GeoJSON y un par suelto, y no un texto cualquiera", () => {
  const coordenadas = [
    `SRID=4326;POINT(${LNG} ${LAT})`,
    `POINT(${LNG} ${LAT})`,
    "point z (1 2 3)",
    "POLYGON((0 0,1 0,1 1,0 0))",
    "MULTIPOINT EMPTY",
    // EWKB de un punto con SRID 4326, como PostgREST devuelve una columna geography.
    "0101000020E6100000A69BC420B08D58C0F4FDD478E9093340",
    JSON.stringify({ type: "Point", coordinates: [LNG, LAT] }),
    `${LAT},${LNG}`,
    `${LNG} ${LAT}`,
    "19.041,-98.206",
  ];
  for (const texto of coordenadas) assert.ok(pareceCoordenada(texto), `deberia contar ${texto}`);

  const otros = [
    "pan dulce",
    "1.5",
    "00000000-0000-4000-8000-000000000000",
    "2026-11-22T10:00:00.000Z",
    "a3f1c2d4e5b6a7980112233445566778899aabbccddeeff00112233445566778",
    "el punto de venta",
    "Credencial Universitaria",
  ];
  for (const texto of otros) assert.ok(!pareceCoordenada(texto), `no deberia contar ${texto}`);
});

test("redactarCoordenadas entra a cualquier profundidad: el p_query de search_map_publications_v1", () => {
  // La forma de mapQuerySchema (packages/shared) que app/api/publications/map/route.ts manda como p_query.
  const cuerpo = congelar({
    p_query: {
      bounds: { west: LNG - 0.1, south: LAT - 0.1, east: LNG + 0.1, north: LAT + 0.1 },
      center: { lat: LAT, lng: LNG },
      mode: "nearby",
      radius_meters: 5000,
      q: "tacos",
      categories: ["comida"],
    },
  });
  const limpio = redactarCoordenadas(cuerpo);

  sinCoordenadas(limpio);
  assert.deepEqual(limpio, {
    p_query: {
      bounds: REDACTADO,
      center: REDACTADO,
      mode: "nearby",
      radius_meters: REDACTADO,
      q: "tacos",
      categories: ["comida"],
    },
  });
});

test("redactarCoordenadas redacta GeoJSON, WKT en texto y listas, y deja nulos y booleanos", () => {
  const limpio = redactarCoordenadas({
    entrega: { type: "Point", coordinates: [LNG, LAT] },
    puntos: [`SRID=4326;POINT(${LNG} ${LAT})`, "sin coordenada"],
    ubicacion_publica: true,
    ubicacion_lat: null,
    nota: "entrega en la tarde",
  });
  sinCoordenadas(limpio);
  assert.deepEqual(limpio, {
    entrega: { type: "Point", coordinates: REDACTADO },
    puntos: [REDACTADO, "sin coordenada"],
    ubicacion_publica: true,
    ubicacion_lat: null,
    nota: "entrega en la tarde",
  });
});

test("redactarCoordenadas no muta y devuelve el mismo valor si no hay nada que quitar", () => {
  const sinNada = congelar({ status: "pending", lista: [1, 2, { a: "b" }] });
  assert.equal(redactarCoordenadas(sinNada), sinNada);
  const original = { a: { lat: LAT }, b: { c: "d" } };
  const copia = structuredClone(original);
  congelar(original);
  const limpio = redactarCoordenadas(original) as typeof original;
  assert.deepEqual(original, copia);
  assert.equal(limpio.b, original.b, "la rama sin coordenadas se reutiliza");
  for (const valor of [null, undefined, 3, "texto", true]) assert.equal(redactarCoordenadas(valor), valor);
});

test("redactarCoordenadas conserva una clave __proto__ propia sin tocar el prototipo", () => {
  const datos = JSON.parse(`{"__proto__": {"lat": ${LAT}}, "user_lng": ${LNG}}`) as Record<string, unknown>;
  const limpio = redactarCoordenadas(datos) as Record<string, unknown>;
  assert.ok(Object.prototype.hasOwnProperty.call(limpio, "__proto__"));
  assert.equal(Object.getPrototypeOf(limpio), Object.prototype);
  sinCoordenadas(limpio);
});

test("sanearConsultaPostgrest redacta el valor de los filtros de ubicacion y deja la columna y el operador", () => {
  // Lo que @supabase/sentry-js-integration 0.3.0 pone en db.query (translateFiltersIntoMethods).
  const consulta = congelar([
    "select(id,titulo,ubicacion_lat,ubicacion_lng)",
    `gte(ubicacion_lat, ${LAT - 0.1})`,
    `lte(ubicacion_lat, ${LAT + 0.1})`,
    `gte(ubicacion_lng, ${LNG - 0.1})`,
    "eq(status, active)",
    "ilike(titulo, %tacos%)",
    // Una RPC por GET: PostgREST recibe p_lat=19.0414 y la integracion lo parte por el punto.
    "filter(p_lat, 0414)",
    `filter(geom, SRID=4326;POINT(${LNG} ${LAT}))`,
    `or(ubicacion_lat.gte.${LAT},ubicacion_lat.lte.${LAT + 1})`,
    "or(status.is.null,status.eq.pending)",
    "filter(limit, )",
  ]);
  const limpia = sanearConsultaPostgrest(consulta);

  sinCoordenadas(limpia);
  assert.deepEqual(limpia, [
    "select(id,titulo,ubicacion_lat,ubicacion_lng)",
    `gte(ubicacion_lat, ${REDACTADO})`,
    `lte(ubicacion_lat, ${REDACTADO})`,
    `gte(ubicacion_lng, ${REDACTADO})`,
    "eq(status, active)",
    "ilike(titulo, %tacos%)",
    `filter(p_lat, ${REDACTADO})`,
    `filter(geom, ${REDACTADO})`,
    `or(${REDACTADO})`,
    "or(status.is.null,status.eq.pending)",
    "filter(limit, )",
  ]);
  const sinUbicacion = congelar(["select(*)", "eq(id, 00000000-0000-4000-8000-000000000000)"]);
  assert.equal(sanearConsultaPostgrest(sinUbicacion), sinUbicacion);
  assert.equal(sanearConsultaPostgrest("no es lista"), "no es lista");
});

/**
 * Next 16 envuelve cada fetch del servidor en su propio span (server/lib/patch-fetch.js):
 * nombre "fetch GET <URL completa>" y http.url con la query. Asi viajan las consultas a
 * PostgREST de los Server Components, filtros y arboles or() incluidos.
 */
test("el span de fetch de Next hacia PostgREST sale sin la query en la descripcion ni en http.url", () => {
  const url = `https://abcdefghijklmnop.supabase.co/rest/v1/products_services?select=*&or=(ubicacion_lat.gte.${LAT},ubicacion_lat.lte.${LAT + 1})&status=eq.active`;
  const evento = congelar({
    type: "transaction" as const,
    spans: [
      {
        description: `fetch GET ${url}`,
        data: {
          "http.url": url,
          "http.method": "GET",
          "net.peer.name": "abcdefghijklmnop.supabase.co",
          "next.span_type": "AppRender.fetch",
        },
      },
    ],
  });
  const limpio = sanearEvento(evento);
  sinCoordenadas(limpio);
  assert.deepEqual(limpio.spans[0], {
    description: "fetch GET https://abcdefghijklmnop.supabase.co/rest/v1/products_services",
    data: {
      "http.url": "https://abcdefghijklmnop.supabase.co/rest/v1/products_services",
      "http.method": "GET",
      "net.peer.name": "abcdefghijklmnop.supabase.co",
      "next.span_type": "AppRender.fetch",
    },
  });
});

test("tambien cuentan geohash, viewport, zona, region y las esquinas; y un par de grados bajo cualquier clave", () => {
  for (const clave of ["geohash", "p_viewport", "zona", "map_region", "northeast", "sw_corner_southwest"]) {
    assert.ok(esClaveDeUbicacion(clave), `deberia contar ${clave}`);
  }
  const limpio = redactarCoordenadas({
    p_destino: [LNG, LAT],
    con_altura: [LNG, LAT, 2135.5],
    precios: [199.99, 249.5],
    conteo: [3, 4],
    ids: [1.5, 2.25, 3.125, 4.0625],
  });
  sinCoordenadas(limpio);
  assert.deepEqual(limpio, {
    p_destino: REDACTADO,
    con_altura: REDACTADO,
    precios: [199.99, 249.5],
    conteo: [3, 4],
    ids: [1.5, 2.25, 3.125, 4.0625],
  });
});

test("en el panel de admin no queda el valor de ningun filtro, solo columnas y operadores", () => {
  const consulta = congelar([
    "select(id,nombre,correo)",
    "ilike(email, %buscada@ejemplo.invalid%)",
    "eq(user_id, U1234567)",
    "or(nombre.ilike.*buscada*,correo.ilike.*buscada*)",
    "filter(limit, )",
  ]);
  const limpia = sanearConsultaPostgrest(consulta, { todos: true });
  assert.ok(!JSON.stringify(limpia).includes("buscada"));
  assert.ok(!JSON.stringify(limpia).includes("U1234567"));
  assert.deepEqual(limpia, [
    "select(id,nombre,correo)",
    `ilike(email, ${REDACTADO})`,
    `eq(user_id, ${REDACTADO})`,
    `or(${REDACTADO})`,
    "filter(limit, )",
  ]);
  // Fuera del panel la busqueda normal se queda: solo sale la ubicacion.
  assert.equal(sanearConsultaPostgrest(["ilike(titulo, %pan%)"])?.toString(), "ilike(titulo, %pan%)");
});
