/** Los enlaces a las tiendas salen en el navegador; en la app no, que ya la tienen. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

type Componente = (props: { texto?: string; className?: string }) => unknown;
const TEXTO = "Con la app te suena el teléfono.";

/** Como queda en el teléfono o la computadora, después de cargar. */
async function pintar(userAgent: string, nativa = false) {
  const { BajarLaApp } = await cargarReal<{ BajarLaApp: Componente }>("components/shared/bajar-la-app.tsx", {
    stubs: {
      react: { useSyncExternalStore: (_oir: unknown, leer: () => unknown) => leer() },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => nativa } },
    },
    globales: { navigator: { userAgent } },
  });
  const arbol = BajarLaApp({ texto: TEXTO });
  return { arbol, enlaces: buscarElementos(arbol, "a").map(({ props }) => ({ texto: textoDe(props?.children), ...(props as { href: string; target: string; rel: string }) })) };
}

test("en el navegador de un teléfono sale su tienda, en otra pestaña", async () => {
  const { arbol, enlaces } = await pintar("… Android 15 …");
  assert.deepEqual(enlaces.map(({ texto }) => texto), ["Bajar en Google Play"]);
  assert.equal(enlaces[0]?.target, "_blank");
  assert.equal(enlaces[0]?.rel, "noopener noreferrer");
  assert.ok(textoDe(arbol).includes(TEXTO));
});

test("dentro de la app no sale nada, ni el texto: un iPhone no debe nombrar otra tienda", async () => {
  for (const cual of ["… iPhone … VICINO-iOS", "… Android … VICINO-Android"]) assert.equal((await pintar(cual, true)).arbol, null);
});

test("en una computadora salen las dos, y se tocan en 44 px", async () => {
  const { arbol, enlaces } = await pintar("… Windows NT 10.0 …");
  assert.deepEqual(enlaces.map(({ texto }) => texto), ["Bajar en la App Store", "Bajar en Google Play"]);
  assert.equal(renderToStaticMarkup(arbol as ReactElement).match(/<a [^>]*min-h-11/g)?.length, 2);
});

test("el servidor no manda ninguna: la app recibe esa misma página, y sin JavaScript también la enseña", async () => {
  const { BajarLaApp } = await cargarReal<{ BajarLaApp: Componente }>("components/shared/bajar-la-app.tsx");
  assert.equal(renderToStaticMarkup(createElement(BajarLaApp as (props: { texto: string }) => null, { texto: TEXTO })), "");
});
