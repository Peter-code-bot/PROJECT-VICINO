/**
 * Sin zona guardada, /mapa abría con todo el país y un solo número encima de
 * Puebla: había que acercarse a mano para ver algo. Ahora abre donde está la gente.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAP_AREA, type MapBounds } from "@vicino/shared";
import { centroDeCapa, publicDistance } from "./map-coverage";
import { boundsAround, DEFAULT_MAP_CENTER, queryFromMapParams } from "./publication-map";

const cabe = (vista: MapBounds, { lat, lng }: { lat: number; lng: number }) =>
  lat > vista.south && lat < vista.north && lng > vista.west && lng < vista.east;
const ancho = ({ south, west, north, east }: MapBounds) => publicDistance({ lat: south, lng: west }, { lat: north, lng: east });

test("sin zona, el mapa abre en Puebla y sus alrededores, no en todo el país", () => {
  const { bounds, center, mode } = queryFromMapParams({}, null, 10_000);
  assert.ok(cabe(bounds, DEFAULT_MAP_CENTER));
  assert.ok(cabe(bounds, { lat: 19.0633, lng: -98.3064 }), "también se ve Cholula");
  assert.ok(ancho(bounds) < 50_000);
  assert.deepEqual([center, mode], [null, "zone"], "es solo la vista: no se busca como si la persona estuviera ahí");
});

test("la distancia que alguien eligió antes no cambia la vista de quien no tiene zona", () => {
  assert.deepEqual(queryFromMapParams({}, null, 50_000).bounds, queryFromMapParams({}, null, 1_000).bounds);
});

test("con zona, o con un enlace que trae la suya, abre ahí como siempre", () => {
  const cdmx = { lat: 19.433, lng: -99.133 };
  assert.deepEqual(queryFromMapParams({}, cdmx, 5_000).bounds, boundsAround(cdmx, 5_000));
  assert.deepEqual(queryFromMapParams({ lat: "19.4326", lng: "-99.1332", radio: "2000" }, null, 10_000).bounds, boundsAround(cdmx, 2_000));
});

test("un enlace con el punto más fino se lee con tres decimales", () => {
  assert.deepEqual(queryFromMapParams({ lat: "19.43264", lng: "-99.13321" }, null, 10_000).center, { lat: 19.433, lng: -99.133 });
});

test("la vista de Puebla pide de una vez el detalle de la zona, no el resumen del país", () => {
  const centro = centroDeCapa(queryFromMapParams({}, null, 10_000).bounds, null);
  assert.ok(centro && publicDistance(centro, DEFAULT_MAP_CENTER) < 100);
  assert.equal(centroDeCapa(MAP_AREA, null), null);
});

test("moverse un poco no vuelve a pedir; alejarse mucho pasa al resumen y acercarse regresa al detalle", () => {
  const puebla = DEFAULT_MAP_CENTER;
  assert.equal(centroDeCapa(boundsAround({ lat: 19.06, lng: -98.22 }, 5_000), puebla), puebla);
  assert.equal(centroDeCapa(boundsAround(puebla, 26_000), puebla), null, "arriba de 85 km");
  assert.equal(centroDeCapa(boundsAround(puebla, 22_000), null), null, "entre 70 y 85 km se queda como estaba");
  assert.equal(centroDeCapa(boundsAround(puebla, 22_000), puebla), puebla);
  const veracruz = { lat: 19.1738, lng: -96.1342 };
  const centro = centroDeCapa(boundsAround(veracruz, 5_000), puebla);
  assert.ok(centro && publicDistance(centro, veracruz) < 100, "fuera de lo cargado, se pide lo de ahí");
});
