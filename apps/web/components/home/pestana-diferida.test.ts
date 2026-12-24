/**
 * Las pestañas de Inicio bajan su código al tocarlas. Si el archivo no llega, eso no puede tirar la página.
 *
 * React guarda el primer fallo de una pieza diferida y ya no la vuelve a pedir: sin señal un instante, la página
 * entera se cambiaba por la de error. Aquí el fallo se vuelve un aviso dentro de la pestaña, con «Reintentar».
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComponentType, ReactElement } from "react";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const Feed = () => null;
const Esqueleto = () => null;

async function pestana() {
  const pintor = pintorDeCliente();
  const reportarError = espia();
  const { bajarPestana } = await cargarReal<typeof import("./pestana-diferida")>("components/home/pestana-diferida.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/shared/loading-skeletons": { SkeletonRejilla: Esqueleto },
      "@/lib/observability/reportar": { reportarError },
    },
  });
  let llega = async (): Promise<ComponentType<{ zona: string }>> => { throw new Error("ChunkLoadError"); };
  let pedidas = 0;
  const cargar = bajarPestana(() => { pedidas += 1; return llega(); });
  return {
    cargar,
    pedidas: () => pedidas,
    reportes: reportarError.llamadas,
    /** Con qué responde la red desde ahora. */
    red: (respuesta: typeof llega) => { llega = respuesta; },
    montar: (Pieza: ComponentType<{ zona: string }>) =>
      pintor.montar(Pieza as (props: { zona: string }) => ReactElement, { zona: "centro" }),
  };
}

test("si el código llega, la pestaña es la de siempre", async () => {
  const { cargar, red } = await pestana();
  red(async () => Feed);
  assert.equal(await cargar(), Feed);
});

test("si no llega lo dice, y «Reintentar» la pinta ahí mismo", async () => {
  const { cargar, red, montar, pedidas, reportes } = await pestana();
  const pintada = montar(await cargar());
  assert.equal(reportes.length, 1, "queda en Sentry");
  assert.match(textoDe(pintada.arbol()), /No pudimos abrir esta pestaña\. Revisa tu conexión e intenta de nuevo\./);
  assert.deepEqual(pintada.botones(), ["Reintentar"]);

  await pintada.tocar("Reintentar");
  assert.deepEqual([pedidas(), pintada.botones()], [2, ["Reintentar"]], "sigue sin señal");

  let responder: (pieza: typeof Feed) => void = () => {};
  red(() => new Promise((listo) => { responder = listo; }));
  const tocado = pintada.tocar("Reintentar");
  assert.equal(buscarElementos(pintada.arbol(), Esqueleto).length, 1, "mientras baja se ve el esqueleto");
  responder(Feed);
  await tocado;
  assert.deepEqual(buscarElementos(pintada.arbol(), Feed).map(({ props }) => props), [{ zona: "centro" }]);
});

test("volver a tocar la pestaña también la baja, y entonces abre sin preguntar", async () => {
  const { cargar, red, montar } = await pestana();
  const Aviso = await cargar();
  red(async () => Feed);
  await cargar();
  assert.equal(buscarElementos(montar(Aviso).arbol(), Feed).length, 1);
});
