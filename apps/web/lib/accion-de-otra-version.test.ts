/** Si una actualizacion de Next cambia el error, esta prueba lo dice antes que una persona con la pagina vieja. */
import assert from "node:assert/strict";
import test from "node:test";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { esAccionDeOtraVersion } from "./accion-de-otra-version";

test("reconoce el error que lanza el Next instalado", () => {
  assert.equal(esAccionDeOtraVersion(new UnrecognizedActionError('Server Action "40995e31" was not found on the server.')), true);
});

test("una red cortada o algo que no es un error no se confunde con una version anterior", () => {
  for (const otro of [new TypeError("Failed to fetch"), new Error("UnrecognizedActionError"), null, undefined, "UnrecognizedActionError"]) {
    assert.equal(esAccionDeOtraVersion(otro), false);
  }
});
