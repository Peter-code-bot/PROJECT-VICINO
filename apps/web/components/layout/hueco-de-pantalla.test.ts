/**
 * Con red lenta, un enlace que se toca cuando su esqueleto todavía viene en camino dejaba la pantalla en blanco hasta
 * que llegaba la nueva. El toque de verdad, con Next y su «#», lo prueba scripts/test-plan-20260929.mjs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buscarElementos, cargarReal, WEB } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

/** El hueco ya puesto, con `piezas` elementos de la pantalla dentro. `quedan` los cambia, como lo haría Next. */
async function poner(piezas: number) {
  const lugar = { childElementCount: piezas };
  let avisar = (): void => {};
  class Vigia {
    constructor(mirar: () => void) { avisar = mirar; }
    observe(): void {}
    disconnect(): void { avisar = () => {}; }
  }
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const { HuecoDePantalla } = await cargarReal<typeof import("./hueco-de-pantalla")>("components/layout/hueco-de-pantalla.tsx", {
    stubs: { react: efectos.react },
    globales: { MutationObserver: Vigia },
  });
  const hueco = pintor.montar(HuecoDePantalla, { children: null });
  const [caja] = buscarElementos(hueco.arbol(), "div");
  (caja?.props?.ref as { current: unknown }).current = lugar;
  efectos.correr();
  return {
    dice: () => textoDe(hueco.arbol()),
    quedan: (otras: number) => { lugar.childElementCount = otras; avisar(); },
  };
}

test("con la pantalla puesta no dice nada; si se queda vacía dice que se está abriendo, hasta que llega la otra", async () => {
  const { dice, quedan } = await poner(1);
  assert.equal(dice(), "");
  quedan(0);
  assert.equal(dice(), "Abriendo…");
  quedan(3);
  assert.equal(dice(), "");
});

test("si se llega desde fuera, el marco entra al mismo tiempo que el hueco, y también se dice", async () => {
  const { dice, quedan } = await poner(0);
  assert.equal(dice(), "Abriendo…");
  quedan(1);
  assert.equal(dice(), "");
});

test("lo lleva el marco de todas las pantallas y el del alta; el de una conversación, que trae su propia caja, lo dice sin código", () => {
  const marco = (cual: string): string => readFileSync(path.join(WEB, "app", cual), "utf8");
  assert.match(marco("(marketplace)/layout.tsx"), /<HuecoDePantalla>\{children\}<\/HuecoDePantalla>/);
  // Visto con Next de verdad en scripts/test-alta-next-real.mjs.
  assert.match(marco("(onboarding)/layout.tsx"), /<OnboardingViewport><HuecoDePantalla>\{children\}<\/HuecoDePantalla><\/OnboardingViewport>/);
  assert.match(marco("(marketplace)/chat/[id]/layout.tsx"), /empty:before:content-\['Abriendo…'\]">\s*\{children\}\s*<\/div>/);
});
