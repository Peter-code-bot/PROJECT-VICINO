/** «Tu cuenta fue eliminada» se lee en los dos temas: en oscuro el gris fijo se perdía con el fondo. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { color, contraste } from "../../../lib/pruebas/contraste";

test("usa los colores de la app, que cambian con el tema", async () => {
  const { default: Pagina } = await cargarReal<{ default: () => ReactElement }>("app/(marketplace)/cuenta-eliminada/page.tsx");
  const html = renderToStaticMarkup(Pagina());
  assert.doesNotMatch(html, /(text|bg)-(gray|blue|white|black)/);
  assert.equal(html.match(/text-muted-foreground/g)?.length, 2);
  assert.match(html, /<a [^>]*min-h-11[^>]*>Volver al inicio/);
});

for (const oscuro of [false, true]) {
  test(`el texto se lee sobre el fondo (${oscuro ? "oscuro" : "claro"})`, () => {
    assert.ok(contraste(color("fg-muted", oscuro), color("bg", oscuro)) >= 4.5);
  });
}
