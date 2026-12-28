/** «Mis redes» solo existe con la bandera en "1": cualquier otra cosa la deja apagada. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const antes = process.env[BANDERA];

const poner = (valor: string | undefined) => {
  if (valor === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = valor;
};

after(() => poner(antes));

for (const [valor, encendida] of [
  [undefined, false], ["", false], ["0", false], ["true", false], ["si", false], [" 1", false], ["11", false], ["1", true],
] as const) {
  test(`${valor === undefined ? "sin poner" : JSON.stringify(valor)}: ${encendida ? "encendida" : "apagada"}`, async () => {
    poner(valor);
    const { CONECTAR_REDES_ACTIVO } = await cargarReal<typeof import("./bandera-conectar")>("lib/redes/bandera-conectar.ts");
    assert.equal(CONECTAR_REDES_ACTIVO, encendida);
  });
}
