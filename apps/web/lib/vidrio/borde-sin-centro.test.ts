/**
 * El borde del vidrio solo pinta la orilla, pero glisse calculaba también todo el centro, que va vacío: con
 * la página recién abierta, un teléfono modesto dejaba de responder un rato. patches/glisse@0.5.0.patch se
 * brinca el centro, y el dibujo tiene que salir idéntico. Si glisse lo trae de fábrica, el parche sobra.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { WEB } from "../pruebas/cargar-real";

type Dibujar = (caja: { width: number; height: number; radius: number }, brillo: number, densidad: number, linea: number[]) => { data: Uint8ClampedArray };

for (const archivo of ["index.js", "index.cjs"]) {
  test(`el borde del vidrio sale igual sin calcular el centro (${archivo})`, () => {
    const libreria = readFileSync(path.join(WEB, "node_modules/glisse/dist", archivo), "utf8");
    const piezas = [/^const (?:RIM_WIDTH|EDGE_WIDTH|clamp\$2) = .+$/gm, /^function (?:distance|rimMap)\([\s\S]*?^}$/gm]
      .flatMap((pieza) => libreria.match(pieza) ?? []).join("\n");
    const completo = piezas.replace(/^.*column = columns - 1 - column;$/m, "");
    assert.notEqual(piezas, completo, "falta el salto: ¿se aplicó el parche?");
    const [conSalto, sinSalto] = [piezas, completo].map((codigo) => new Function(`${codigo}\nreturn rimMap;`)() as Dibujar);
    // La barra de abajo, la píldora de la zona, un botón redondo, una medida con decimales y un cristal sin esquinas.
    for (const [width, height, radius] of [[296, 62, 31], [100, 44, 22], [36, 36, 18], [343.5, 61.33, 12], [9, 200, 0]] as const) {
      for (const densidad of [1, 2.625, 3]) {
        const [salto, entero] = [conSalto!, sinSalto!].map((dibujar) => dibujar({ width, height, radius }, 0.3, densidad, [0, 0, 0, 0.08]).data);
        assert.ok(salto!.some(Boolean), "el borde se pinta");
        // Por bytes: si difieren, comparar los arreglos escribe millones de líneas y se acaba la memoria.
        assert.ok(Buffer.from(salto!.buffer).equals(Buffer.from(entero!.buffer)), `${width}×${height} a ${densidad}×`);
      }
    }
  });
}
