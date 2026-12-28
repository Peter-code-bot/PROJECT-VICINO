/** El borrador de un evento sale del almacen de la pestaña: si no tiene la forma de siempre, no se usa. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { pestana } from "../pruebas/pantalla-de-comunidad";
import { leerBorradorEvento, recordarBorradorEvento, type BorradorEvento } from "./borrador-evento";
import { valoresIniciales } from "./eventos/formulario-evento";

const DONDE = { communityId: "c1", userId: "yo", eventId: null };
const BORRADOR: BorradorEvento = {
  valores: { ...valoresIniciales(), titulo: "Bazar", fechaInicio: "2099-12-24", lat: 19.05, lng: -98.21 },
  sinFoto: false,
  conFoto: false,
  enDuda: false,
  base: "",
};

let tienda: ReturnType<typeof pestana>;
beforeEach(() => {
  tienda = pestana();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: tienda });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, "sessionStorage");
});

test("borrador de evento: vuelve igual, y con null deja de haberlo", () => {
  recordarBorradorEvento(DONDE, BORRADOR);
  assert.deepEqual(leerBorradorEvento(DONDE), BORRADOR);
  recordarBorradorEvento(DONDE, null);
  assert.equal(leerBorradorEvento(DONDE), null);
  assert.equal(tienda.guardado.size, 0);
});

for (const [caso, guardado] of [
  ["no es JSON", "{a medias"],
  ["es null", "null"],
  ["es de otra forma", JSON.stringify({ titulo: "Bazar" })],
  ["le falta un campo", JSON.stringify({ ...BORRADOR, valores: { ...BORRADOR.valores, cupo: undefined } })],
  ["un campo es de otro tipo", JSON.stringify({ ...BORRADOR, valores: { ...BORRADOR.valores, titulo: 7 } })],
  ["trae medio punto", JSON.stringify({ ...BORRADOR, valores: { ...BORRADOR.valores, lng: null } })],
  ["el punto no existe", JSON.stringify({ ...BORRADOR, valores: { ...BORRADOR.valores, lat: 1900 } })],
] as const) {
  test(`borrador de evento: si ${caso}, se ignora`, () => {
    recordarBorradorEvento(DONDE, BORRADOR);
    const [clave] = [...tienda.guardado.keys()];
    assert.ok(clave, "se guardo");
    tienda.guardado.set(clave, guardado);
    assert.equal(leerBorradorEvento(DONDE), null);
  });
}
