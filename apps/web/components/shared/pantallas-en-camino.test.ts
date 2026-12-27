/**
 * Con red lenta, tocar un enlace dejaba la pantalla anterior como si no se hubiera tocado nada. Estas enseñan su forma
 * mientras llegan, en la misma caja que la pantalla: sus márgenes y su ancho. El alto de cada pieza no se mide aquí.
 * Lo que pasa al llegar (el «#», el aviso de Next, sin JavaScript) lo prueba scripts/test-plan-20260929.mjs.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, WEB } from "../../lib/pruebas/cargar-real";

const RUTAS = "app/(marketplace)";
/** Cada pantalla y el archivo que dibuja su caja, si no es su page.tsx. */
const PANTALLAS: Record<string, string> = {
  configuracion: "page.tsx",
  "configuracion/bloqueados": "page.tsx",
  "configuracion/notificaciones": "page.tsx",
  "centro-de-ayuda": "page.tsx",
  "acerca-de": "page.tsx",
  terminos: "../../../components/legal/pagina-legal.tsx",
  privacidad: "../../../components/legal/pagina-legal.tsx",
  mapa: "map-explorer.tsx",
  "solicitudes/[id]": "page.tsx",
  "comunidades/unirse/[token]": "../../../../../components/comunidades/invitacion/vista-invitacion.tsx",
};

const clases = (texto: string) => texto.split(/\s+/).filter((clase) => clase && !clase.startsWith("animate-") && !clase.startsWith("focus-visible:")).sort().join(" ");

for (const [ruta, archivo] of Object.entries(PANTALLAS)) {
  test(`${ruta}: mientras llega se ve su forma, y un lector de pantalla oye qué está cargando`, async () => {
    const { default: Cargando } = await cargarReal<{ default: () => null }>(`${RUTAS}/${ruta}/loading.tsx`);
    const html = renderToStaticMarkup(createElement(Cargando));
    const [, aviso = "", dibujo = ""] = html.match(/^<div class="pantalla-en-camino"><noscript>.+<\/noscript><div class="sr-only" role="status"[^>]*><h1>([^<]+)<\/h1><\/div><div aria-hidden="true"[^>]*>(.+)<\/div><\/div>$/) ?? [];
    assert.match(aviso, /^(Cargando|Abriendo) \S/, html.slice(0, 600));
    assert.doesNotMatch(dibujo, /<(a|button|input|h[1-6])\b/, "no hay nada que tocar ni que leer hasta que llegue");

    const [, caja = ""] = dibujo.match(/^<div class="([^"]+)"/) ?? [];
    const fuente = readFileSync(path.join(WEB, RUTAS, ruta, archivo), "utf8");
    const enLaPantalla = [...fuente.matchAll(/className="([^"]+)"/g)].map(([, lista = ""]) => clases(lista));
    assert.ok(enLaPantalla.includes(clases(caja)), `la pantalla ya no usa la caja del esqueleto: ${caja}`);
  });
}

// Con uno, la respuesta empezaría antes de llegar al redirect() y saldría 200 en vez de 307.
test("comunidades no lleva esqueleto: su página solo manda a la pestaña del inicio", () => {
  assert.ok(!existsSync(path.join(WEB, RUTAS, "comunidades/loading.tsx")));
});
