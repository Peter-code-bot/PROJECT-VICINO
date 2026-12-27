/**
 * El Aviso que se lee encima de la verificación, sin navegar a su página: tiene que ser el
 * de la versión que se está aceptando, no el primero de la lista. Con textos inventados,
 * para que haya más de uno y se note si se confunden.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createElement } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { conTextosLegales } from "../../lib/pruebas/textos-legales";

type Modulo = typeof import("./aviso-privacidad-cuerpo");

/** Va en su propio trozo, así que hay que esperar a que llegue: renderToStaticMarkup solo pintaría la espera. */
async function pintar(version: string): Promise<string> {
  const { AvisoPrivacidadCuerpo } = await cargarReal<Modulo>("components/legal/aviso-privacidad-cuerpo.tsx", {
    stubs: conTextosLegales({ terminos: ["7.1"], aviso: ["8.3", "8.4"] }),
  });
  return new Promise((listo, falla) => {
    let html = "";
    const salida = new PassThrough().on("data", (parte) => { html += parte; }).on("end", () => listo(html));
    const { pipe } = renderToPipeableStream(createElement(AvisoPrivacidadCuerpo, { version }), {
      onAllReady: () => pipe(salida),
      onError: falla,
    });
  });
}

test("cada versión enseña su propio texto, no el primero de la lista", async () => {
  assert.match(await pintar("8.3"), /Texto de aviso 8\.3: versión 8\.3/);
  const html = await pintar("8.4");
  assert.match(html, /Texto de aviso 8\.4: versión 8\.4/);
  assert.doesNotMatch(html, /8\.3/);
});

test("una versión que esta web no trae no pinta nada", async () => {
  assert.equal(await pintar("8.5"), "");
});
