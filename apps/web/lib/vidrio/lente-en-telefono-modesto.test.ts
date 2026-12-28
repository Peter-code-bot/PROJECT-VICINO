/**
 * Dibujar el lente del vidrio (doblar lo que pasa por detrás) deja sin responder a un teléfono modesto
 * casi medio segundo al abrir Inicio. Ahí el vidrio queda como en Safari, que no sabe hacerlo: borroso y
 * con su brillo. Lo decide patches/glisse@0.5.0.patch; si glisse lo trae de fábrica, el parche sobra.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { telefonoModesto } from "../observability/cuando-grabar";
import { WEB } from "../pruebas/cargar-real";

const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

for (const archivo of ["index.js", "index.cjs"]) {
  test(`glisse dibuja el lente en Chrome, menos en un teléfono modesto (${archivo})`, () => {
    const libreria = readFileSync(path.join(WEB, "node_modules/glisse/dist", archivo), "utf8");
    const regla = libreria.match(/const refractsBackdrop = (.+);/)?.[1];
    const dibuja = new Function("navigator", `return (${regla})()`) as (navegador: object) => boolean;
    for (const deviceMemory of [2, 4, 8, undefined]) {
      assert.equal(dibuja({ userAgent: CHROME, deviceMemory }), !telefonoModesto({ deviceMemory }), `${deviceMemory} GB`);
    }
  });
}
