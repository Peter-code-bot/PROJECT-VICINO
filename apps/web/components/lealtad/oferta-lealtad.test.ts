/** La tarjeta de lealtad en el perfil de la tienda cuenta con la meta que se le cobra a quien mira. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const PROGRAMA = { id: "p1", seller_id: "t1", nombre: "Sellos", premio: "un café", meta_sellos: 10, condiciones: null, color: "#4A7970", plantilla: "sellos", status: "activo" };

async function oferta(membresia: object | null) {
  const { OfertaLealtad } = await cargarReal<{ OfertaLealtad: (props: { programa: object; sellerId: string; sesion: boolean; esDueno: boolean; membresia: object | null }) => ReactElement }>("components/lealtad/oferta-lealtad.tsx", {
    stubs: { "./unirme-boton": { UnirmeBoton: () => "Unirme" } },
  });
  return renderToStaticMarkup(createElement(OfertaLealtad, { programa: PROGRAMA, sellerId: "t1", sesion: true, esDueno: false, membresia }))
    .replace(/<[^>]+>/g, "|");
}

test("a quien ya es miembro se le cuenta con la meta que aceptó, también en el título", async () => {
  const texto = await oferta({ id: "m1", sellos_disponibles: 3, meta_canje: 8, program: { meta_sellos: 10 } });
  assert.match(texto, /Llevas 3 de 8\./);
  assert.match(texto, /Junta 8 sellos y recibe un café/);
});

test("a quien no se ha unido, y si la base no manda la meta, se le dice la vigente", async () => {
  assert.match(await oferta(null), /Junta 10 sellos y recibe un café/);
  assert.match(await oferta({ id: "m1", sellos_disponibles: 3, program: { meta_sellos: 10 } }), /Llevas 3 de 10\./);
});
