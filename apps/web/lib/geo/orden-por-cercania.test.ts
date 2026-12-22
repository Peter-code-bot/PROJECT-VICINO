import assert from "node:assert/strict";
import { test } from "node:test";
import { ordenarPorCercania, ordenDeBusqueda } from "./orden-por-cercania";

const ids = (texto: string) => texto.split(" ").map((id) => ({ id }));
const leer = (filas: readonly { id: string }[]) => filas.map(({ id }) => id).join(" ");

test("pone primero lo más cercano sin quitar ni agregar publicaciones", () => {
  assert.equal(leer(ordenarPorCercania(ids("a b c d"), ids("x d b y a c"))), "d b a c");
});

test("lo que no está en la lista de cercanía va al final, en el orden que traía", () => {
  assert.equal(leer(ordenarPorCercania(ids("a b c d"), ids("d"))), "d a b c");
});

test("sin lista de cercanía no cambia nada", () => {
  assert.equal(leer(ordenarPorCercania(ids("a b c"), [])), "a b c");
});

test("no modifica la lista que recibe", () => {
  const publicaciones = Object.freeze(ids("a b"));
  ordenarPorCercania(publicaciones, ids("b a"));
  assert.equal(leer(publicaciones), "a b");
});

for (const [elegido, conUbicacion, sinUbicacion] of [
  [undefined, "nearest", "newest"],
  ["", "nearest", "newest"],
  // Un enlace compartido puede traer «nearest» a quien no ha dado su ubicación.
  ["nearest", "nearest", "newest"],
  // Uno que no existe no ordena nada: el panel diría «Más cercanos» y la lista saldría por fecha.
  ["inventado", "nearest", "newest"],
  ["newest", "newest", "newest"],
  ["price_asc", "price_asc", "price_asc"],
  ["price_desc", "price_desc", "price_desc"],
  ["most_sold", "most_sold", "most_sold"],
] as const) {
  test(`orden pedido ${JSON.stringify(elegido) ?? "ninguno"}: con ubicación sale ${conUbicacion}; sin ella, ${sinUbicacion}`, () => {
    assert.equal(ordenDeBusqueda(elegido, true), conUbicacion);
    assert.equal(ordenDeBusqueda(elegido, false), sinUbicacion);
  });
}
