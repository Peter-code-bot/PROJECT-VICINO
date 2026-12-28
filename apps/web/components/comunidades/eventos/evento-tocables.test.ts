/** Los campos y los botones de los eventos de comunidad miden 44 px o más: h-11 o min-h-11. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

for (const [archivo, constantes] of [
  ["./evento-form-sheet.tsx", ["CLASE_CAMPO"]],
  ["./evento-foto-campo.tsx", ["CLASE_BOTON"]],
  ["../admin/eventos-seccion.tsx", ["CLASE_BOTON"]],
] as const) {
  test(`${archivo}: se toca en 44 px`, async () => {
    const codigo = await readFile(new URL(archivo, import.meta.url), "utf8");
    for (const nombre of constantes) {
      const clases = codigo.match(new RegExp(`const ${nombre} =\\s*"([^"]+)"`))?.[1]?.split(" ");
      assert.ok(clases, `${archivo} ya no tiene ${nombre}`);
      assert.ok(clases.includes("h-11") || clases.includes("min-h-11"), `${nombre} mide menos de 44 px`);
    }
    assert.doesNotMatch(codigo, /(?<![\w-])h-(9|10) (?=[^"]*rounded-(full|xl))/, `${archivo} tiene un control de menos de 44 px`);
  });
}
