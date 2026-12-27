/** El anuncio de un cambio: «Leer el documento» abre el texto que viene, no el que ya vale. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import { cambioAnunciado, conTextosLegales } from "../../lib/pruebas/textos-legales";
import type { AvisoLegal } from "./banner-cambio-legal";

type Banner = typeof import("./banner-cambio-legal");

async function pintar(avisos: AvisoLegal[], web = { terminos: ["7.1", "7.2", "7.3"], aviso: ["8.4", "8.5"] }): Promise<string> {
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const { BannerCambioLegal } = await cargarReal<Banner>("components/legal/banner-cambio-legal.tsx", {
    stubs: { ...conTextosLegales(web), react: efectos.react },
    globales: { window: { localStorage: { getItem: () => null, setItem: () => {} } } },
  });
  const pantalla = pintor.montar(BannerCambioLegal as (props: object) => unknown, { avisos });
  pantalla.arbol();
  efectos.correr();
  return renderToStaticMarkup(createElement("div", null, pantalla.arbol() as ReactNode));
}

const enlaces = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(([, href, texto]) => `${texto}: ${href}`);

test("cada documento lleva a su propio texto nuevo, con la fecha de la Ciudad de México", async () => {
  const html = await pintar([
    cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00"),
    // En la hora de este servidor ya sería el 11.
    cambioAnunciado("aviso", "8.5", "2030-02-11T05:59:59+00:00"),
  ]);
  assert.deepEqual(enlaces(html), ["Leer el documento: /terminos/proximos", "Leer el documento: /privacidad/proxima"]);
  assert.match(html, /Vamos a actualizar Términos y Condiciones.*26 de enero de 2030.*Vamos a actualizar Aviso de Privacidad.*10 de febrero de 2030/);
});

test("si esta web no tiene el texto que viene, el enlace dice que abre el actual", async () => {
  const html = await pintar([cambioAnunciado("terminos", "7.9", "2030-01-26T06:00:00+00:00")]);
  assert.deepEqual(enlaces(html), ["Leer el documento actual: /terminos"]);
});

test("dos cambios del mismo documento: el segundo se abre por su versión", async () => {
  const html = await pintar([
    cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00"),
    cambioAnunciado("terminos", "7.3", "2030-03-15T06:00:00+00:00"),
  ]);
  assert.deepEqual(enlaces(html), ["Leer el documento: /terminos/proximos", "Leer el documento: /terminos/proximos?version=7.3"]);
});

test("sin cambios anunciados no pinta nada", async () => {
  assert.equal(await pintar([]), "<div></div>");
});
