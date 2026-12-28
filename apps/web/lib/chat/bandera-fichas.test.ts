/** Las etiquetas y el recordatorio por cliente solo existen con la bandera en "1": cualquier otra cosa los deja apagados. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const BANDERA = "NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE";
const antes = process.env[BANDERA];

const poner = (valor: string | undefined) => {
  if (valor === undefined) delete process.env[BANDERA];
  else process.env[BANDERA] = valor;
};

after(() => poner(antes));

for (const [valor, encendida] of [
  [undefined, false], ["", false], ["0", false], ["true", false], [" 1", false], ["11", false], ["1", true],
] as const) {
  test(`${valor === undefined ? "sin poner" : JSON.stringify(valor)}: ${encendida ? "encendida" : "apagada"}`, async () => {
    poner(valor);
    const { FICHAS_DE_CLIENTE_ACTIVAS } = await cargarReal<typeof import("./bandera-fichas")>("lib/chat/bandera-fichas.ts");
    assert.equal(FICHAS_DE_CLIENTE_ACTIVAS, encendida);
  });
}
