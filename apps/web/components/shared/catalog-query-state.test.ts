/** «Reintentar» de los catálogos: mientras espera o vuelve a pedir no se puede tocar otra vez, y no suelta el foco. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogFailure } from "../../lib/catalogo/estado-consulta";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

async function montar(failure: CatalogFailure, reintentando = false) {
  const pintor = pintorDeCliente();
  let refrescos = 0;
  const { CatalogQueryState } = await cargarReal<{ CatalogQueryState: (props: object) => unknown }>("components/shared/catalog-query-state.tsx", {
    stubs: {
      react: { ...pintor.react, useTransition: () => [reintentando, (accion: () => void) => accion()] },
      "next/navigation": { useRouter: () => ({ refresh: () => { refrescos += 1; } }) },
    },
  });
  const pantalla = pintor.montar(CatalogQueryState, { failure, section: "las publicaciones" });
  const boton = () => buscarElementos(pantalla.arbol(), "button")[0]!;
  return {
    dice: () => [textoDe(boton()), boton().props?.["aria-disabled"]],
    apagado: () => boton().props?.disabled,
    tocar: () => (boton().props?.onClick as () => void)(),
    refrescos: () => refrescos,
  };
}

test("vuelve a pedir la página", async () => {
  const estado = await montar({ kind: "failure" });
  assert.deepEqual(estado.dice(), ["Reintentar", false]);
  estado.tocar();
  assert.equal(estado.refrescos(), 1);
});

for (const [cuando, falla, reintentando, dice] of [
  ["mientras vuelve a pedir", { kind: "failure" }, true, "Reintentando…"],
  ["mientras hay que esperar", { kind: "rate_limited", retryAfter: 30 }, false, "Reintentar en 30 s"],
] as const) {
  test(`${cuando} no se puede tocar otra vez, y no suelta el foco`, async () => {
    const estado = await montar(falla, reintentando);
    assert.deepEqual(estado.dice(), [dice, true]);
    assert.equal(estado.apagado(), undefined, "un botón desactivado suelta el foco");
    estado.tocar();
    assert.equal(estado.refrescos(), 0);
  });
}
