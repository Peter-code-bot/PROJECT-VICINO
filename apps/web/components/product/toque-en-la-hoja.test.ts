/**
 * La X de BottomSheet se toca en 44 px y se sigue viendo de 32: lo que crece es una capa invisible del botón. Cabe en
 * el hueco que ya había alrededor, así que ni mueve ni tapa el título. Todas las hojas usan esta X, y el título de
 * algunas lleva el nombre de alguien, que puede ser una sola palabra muy larga.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const DEDO = 44;

/** Los px de una utilidad de Tailwind, que cuenta de 4 en 4. Sin ella, nada. */
function px(clases: string[], utilidad: string): number {
  const valor = clases.map((clase) => clase.slice(utilidad.length)).find((resto, i) => clases[i]!.startsWith(utilidad) && /^-[\d.]+$/.test(resto));
  return valor ? Number(valor.slice(1)) * 4 : 0;
}

const clasesDe = (elemento: { props?: Record<string, unknown> | null } | undefined) => String(elemento?.props?.className).split(/\s+/);

async function cabecera(side: "bottom" | "right") {
  const pintor = pintorDeCliente();
  const { BottomSheet } = await cargarReal<{ BottomSheet: (props: object) => unknown }>("components/product/bottom-sheet.tsx", {
    stubs: { react: pintor.react, "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => undefined } },
  });
  const arbol = pintor.montar(BottomSheet, { open: true, onClose() {}, side, title: "Cuentas" }).arbol();
  const franja = buscarElementos(arbol, "div").filter((div) => buscarElementos(div, "h2").length > 0).at(-1);
  return { franja: clasesDe(franja), titulo: clasesDe(buscarElementos(franja, "h2")[0]), equis: clasesDe(buscarElementos(franja, "button")[0]) };
}

for (const side of ["bottom", "right"] as const) {
  test(`la X se toca en ${DEDO} px y se ve igual de chica (${side})`, async () => {
    const { franja, equis } = await cabecera(side);
    assert.deepEqual([px(equis, "h"), px(equis, "w")], [32, 32], "el círculo no crece");
    const alrededor = px(equis, "after:-inset");
    assert.ok(32 + 2 * alrededor >= DEDO, `se toca en ${32 + 2 * alrededor} px`);
    assert.ok(["relative", "after:absolute", "after:content-['']"].every((clase) => equis.includes(clase)), equis.join(" "));
    for (const hueco of ["gap", "px", "py"]) {
      assert.ok(alrededor < px(franja, hueco), `${hueco}: lo que crece cabe sin tocar al vecino`);
    }
  });
}

test("un título de una sola palabra larguísima se parte: no encoge la X ni la saca de la hoja", async () => {
  const { titulo, equis } = await cabecera("bottom");
  assert.ok(["min-w-0", "break-words"].every((clase) => titulo.includes(clase)), titulo.join(" "));
  assert.ok(equis.includes("shrink-0"), equis.join(" "));
});
