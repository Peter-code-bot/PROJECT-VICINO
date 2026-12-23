/** Las pestañas del inicio que no están abiertas se leen: con menos contraste parecían apagadas. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { color, contraste, mezclar } from "@/lib/pruebas/contraste";

const pestanas = readFileSync("components/home/home-tabs.tsx", "utf8");

for (const oscuro of [false, true]) {
  test(`una pestaña sin abrir tiene contraste de 3 o más (${oscuro ? "oscuro" : "claro"})`, () => {
    const cerradas = [...pestanas.matchAll(/"text-\[color:var\(--(fg|brand)\)\]\/(\d+) [^"]*"/g)];
    assert.equal(cerradas.length, 2);
    for (const cerrada of cerradas) {
      const [, nombre, alfa] = (oscuro && cerrada[0].match(/ dark:text-([\w-]+)\/(\d+)/)) || cerrada;
      const fondo = color("bg", oscuro);
      const valor = contraste(mezclar(color(nombre!, oscuro), fondo, Number(alfa) / 100), fondo);
      assert.ok(valor >= 3, `--${nombre} al ${alfa} %: ${valor.toFixed(2)}`);
    }
  });
}
