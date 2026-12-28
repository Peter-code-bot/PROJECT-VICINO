/**
 * El reparto de lo más reciente: las mismas publicaciones, sin más de dos seguidas de la misma
 * cuenta. En las pruebas, la letra es la cuenta y el número, la antigüedad: «a1» es de `a` y la
 * más nueva de todas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { repartirPorCuenta } from "./repartir-por-cuenta";

const deLaLetra = (publicacion: string) => (publicacion[0] === "?" ? undefined : publicacion[0]);
/** "aab" -> a1 a2 b3, que es como llegan: de la más nueva a la más vieja. */
const lista = (cuentas: string) => [...cuentas].map((cuenta, i) => `${cuenta}${i + 1}`);
const repartir = (cuentas: string, opciones?: Parameters<typeof repartirPorCuenta>[2]) =>
  repartirPorCuenta(lista(cuentas), deLaLetra, opciones).publicaciones.join(" ");

/** Cuántas seguidas de la misma cuenta hay como mucho; las de cuenta desconocida no cuentan. */
function masSeguidas(cuentas: readonly (string | undefined)[]): number {
  let mayor = 0;
  let seguidas = 0;
  cuentas.forEach((cuenta, i) => {
    seguidas = cuenta !== undefined && cuenta === cuentas[i - 1] ? seguidas + 1 : 1;
    mayor = Math.max(mayor, seguidas);
  });
  return mayor;
}

test("de una sola cuenta: salen todas, en su orden", () => {
  assert.equal(repartir("aaaaa"), "a1 a2 a3 a4 a5");
  assert.equal(repartir("a"), "a1");
  assert.equal(repartir(""), "");
});

test("de dos cuentas: a la tercera seguida se le adelanta la más nueva de la otra", () => {
  assert.equal(repartir("aaaabb"), "a1 a2 b5 a3 a4 b6");
  assert.equal(repartir("aaabbb"), "a1 a2 b4 a3 b5 b6");
});

test("de muchas: solo se mueve lo que hace falta, y cada cuenta conserva su orden", () => {
  assert.equal(repartir("aaabcaad"), "a1 a2 b4 a3 c5 a6 a7 d8");
  assert.equal(repartir("aabbccaabb"), lista("aabbccaabb").join(" "), "si ya venía repartida, no se toca");
});

test("la primera sigue siendo la más nueva aunque sobren de otra cuenta", () => {
  assert.equal(repartir("baaaaaa"), "b1 a2 a3 a4 a5 a6 a7");
  assert.equal(repartir("baaaac"), "b1 a2 a3 c6 a4 a5");
});

test("no deja para el final a la cuenta con más: la va soltando mientras haya con quién alternarla", () => {
  assert.equal(repartir("bcaaaa"), "b1 a3 a4 c2 a5 a6");
});

test("solo mira hasta donde se enseña: lo de más atrás no adelanta a nadie", () => {
  const cuentas = `bcdefghijk${"a".repeat(60)}`;
  const enInicio = repartirPorCuenta(lista(cuentas), deLaLetra, { visibles: 20 }).publicaciones.slice(0, 20);
  assert.equal(enInicio.join(" "), "b1 c2 d3 e4 f5 g6 a11 a12 h7 a13 a14 i8 a15 a16 j9 a17 a18 k10 a19 a20");
});

test("una cuenta que no se conoce ni se limita ni cuenta como repetida", () => {
  assert.equal(repartir("????"), "?1 ?2 ?3 ?4");
  assert.equal(repartir("aa?a"), "a1 a2 ?3 a4");
});

test("sigue la cuenta de la página anterior, y dice cómo termina esta", () => {
  assert.equal(repartir("aab", { racha: { cuenta: "a", seguidas: 2 } }), "b3 a1 a2");
  assert.equal(repartir("aab", { racha: { cuenta: "a", seguidas: 1 } }), "a1 b3 a2");
  assert.equal(repartir("aab", { racha: { cuenta: "c", seguidas: 2 } }), "a1 a2 b3");
  const termina = (cuentas: string, racha?: { cuenta: string; seguidas: number }) => repartirPorCuenta(lista(cuentas), deLaLetra, { racha }).racha;
  assert.deepEqual(termina("ba"), { cuenta: "a", seguidas: 1 });
  assert.deepEqual(termina("baa"), { cuenta: "a", seguidas: 2 });
  assert.deepEqual(termina("a", { cuenta: "a", seguidas: 1 }), { cuenta: "a", seguidas: 2 });
  assert.deepEqual(termina("aaaaa"), { cuenta: "a", seguidas: 2 }, "más de dos no dicen nada nuevo");
  assert.equal(termina("a?"), undefined);
  assert.equal(termina(""), undefined);
  assert.deepEqual(termina("", { cuenta: "a", seguidas: 2 }), { cuenta: "a", seguidas: 2 });
});

test("no cambia la lista que recibe", () => {
  const original = lista("aaab");
  repartirPorCuenta(original, deLaLetra);
  assert.deepEqual(original, lista("aaab"));
});

/** Todas las listas de `largo` cuentas entre a, b y c. */
const todas = (largo: number): string[] => (largo === 0 ? [""] : todas(largo - 1).flatMap((resto) => ["a", "b", "c"].map((cuenta) => resto + cuenta)));

/** Si con esas, y esa primero, hay algún orden cuyas primeras `huecos` no lleven tres seguidas de la misma. */
function sePuede(cuentas: string, huecos: number, ultima: string, seguidas: number): boolean {
  if (huecos === 0 || cuentas === "") return true;
  return [...new Set(cuentas)].some((cuenta) => {
    const van = cuenta === ultima ? seguidas + 1 : 1;
    return van <= 2 && sePuede(cuentas.replace(cuenta, ""), huecos - 1, cuenta, van);
  });
}

test("en todas las listas de hasta siete: están las mismas, la primera es la más nueva y, si se puede, nunca van tres seguidas", () => {
  for (let largo = 1; largo <= 7; largo++) {
    for (const cuentas of todas(largo)) {
      for (const visibles of [largo, Math.ceil(largo / 2)]) {
        const publicaciones = lista(cuentas);
        const salen = repartirPorCuenta(publicaciones, deLaLetra, { visibles }).publicaciones;
        const caso = `${cuentas} (${visibles}): ${salen.join(" ")}`;
        assert.deepEqual([...salen].sort(), [...publicaciones].sort(), caso);
        assert.equal(salen[0], publicaciones[0], caso);
        for (const cuenta of "abc") {
          assert.deepEqual(salen.filter((p) => p[0] === cuenta), publicaciones.filter((p) => p[0] === cuenta), caso);
        }
        const primera = cuentas[0]!;
        if (sePuede(cuentas.slice(1), visibles - 1, primera, 1)) {
          assert.ok(masSeguidas(salen.slice(0, visibles).map(deLaLetra)) <= 2, caso);
        }
      }
    }
  }
});
