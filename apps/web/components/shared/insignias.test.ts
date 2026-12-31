/**
 * El sello de «Verificado» y la insignia del nivel son dos cosas y se ven como dos cosas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TRUST_LEVELS, type TrustLevel } from "@vicino/shared";
import { color, contraste, type Color } from "@/lib/pruebas/contraste";
import { InsigniasDeConfianza } from "./insignias-de-confianza";
import { SellerBadge } from "./seller-badge";
import { SelloVerificado } from "./sello-verificado";

const MORADO = /#7A4FCC/i;
const NIVELES = Object.keys(TRUST_LEVELS) as TrustLevel[];

const sello = renderToStaticMarkup(createElement(SelloVerificado));
const nivel = (level: TrustLevel, showLabel = true) => renderToStaticMarkup(createElement(SellerBadge, { level, showLabel }));
const insignias = (cuenta: object, showLabel = true) =>
  renderToStaticMarkup(createElement(InsigniasDeConfianza, { cuenta, showLabel }));

/** Los trazos de un dibujo: lo que queda de él cuando se le quita el color. */
const trazos = (html: string) => [...html.matchAll(/\sd="([^"]+)"/g)].map(([, d]) => d!);
const deHex = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Color;

test("el sello es morado y se anuncia como «Verificado»", () => {
  assert.match(sello, MORADO);
  assert.match(sello, /role="img"/);
  assert.match(sello, /aria-label="Verificado"/);
  assert.match(renderToStaticMarkup(createElement(SelloVerificado, { nombre: "Vendedor verificado" })), /aria-label="Vendedor verificado"/);
});

test("ningún nivel lleva el morado, la palabra ni el dibujo del sello", () => {
  assert.equal(trazos(sello).length, 2, "el sello es una silueta y su palomita");
  for (const level of NIVELES) {
    for (const showLabel of [true, false]) {
      const html = nivel(level, showLabel);
      assert.doesNotMatch(html, MORADO, level);
      assert.doesNotMatch(html, /verificad/i, level);
      assert.deepEqual(trazos(html).filter((d) => trazos(sello).includes(d)), [], level);
    }
  }
});

test("la insignia de «Activo» dice «Activo» y su dibujo no es una palomita ni el de otro nivel", () => {
  const activo = nivel("verificado");
  assert.match(activo, />Activo</);
  const [dibujo, ...mas] = trazos(activo);
  assert.ok(dibujo);
  assert.deepEqual(mas, [], "un solo trazo relleno: en chico se ve como una mancha con su forma");
  assert.match(activo, /fill-current/);
  // Una palomita es una línea abierta; este dibujo es una figura cerrada.
  assert.match(dibujo, /z$/i);
  for (const otro of NIVELES.filter((level) => level !== "verificado")) {
    assert.ok(!trazos(nivel(otro)).includes(dibujo), `«${TRUST_LEVELS[otro].label}» lleva el mismo dibujo`);
  }
});

test("la insignia de «Activo» se lee, y se distingue del fondo en los dos temas", () => {
  const fondo = nivel("verificado").match(/bg-\[(#[0-9A-Fa-f]{6})\]/)?.[1];
  assert.ok(fondo, "la insignia lleva un fondo propio");
  const blanco: Color = [255, 255, 255];
  assert.ok(contraste(blanco, deHex(fondo)) >= 4.5, `la letra: ${contraste(blanco, deHex(fondo)).toFixed(2)}`);
  for (const oscuro of [false, true]) {
    for (const token of ["bg", "card"]) {
      // Es un objeto gráfico, no texto: pide 3 en alguno de sus dos tonos (el fondo o el dibujo blanco que lleva dentro).
      const debajo = color(token, oscuro);
      const mejor = Math.max(contraste(deHex(fondo), debajo), contraste(blanco, debajo));
      assert.ok(mejor >= 3, `sobre --${token} (${oscuro ? "oscuro" : "claro"}): ${mejor.toFixed(2)}`);
    }
  }
});

test("sin el nombre a la vista, el nivel se dice igual a quien usa un lector de pantalla", () => {
  for (const level of NIVELES) {
    const { label } = TRUST_LEVELS[level];
    assert.match(nivel(level, false), new RegExp(`<span class="sr-only">Nivel: ${label}</span>`), level);
    assert.doesNotMatch(nivel(level), /sr-only/, `${level}: a la vista ya se lee, y no se dice dos veces`);
  }
});

test("«Nuevo» no lleva fondo: su letra es un gris que se lee sobre las tarjetas en los dos temas", () => {
  // Que ese gris se lee sobre cada fondo lo mide app/verde-de-texto.test.ts.
  assert.match(nivel("nuevo"), /class="[^"]*\btext-fg-muted\b/);
  assert.doesNotMatch(nivel("nuevo"), /text-\[#/);
});

test("quien tiene la identidad aprobada enseña el sello, venda o no venda", () => {
  for (const trust_level of [...NIVELES, null, "new"]) {
    for (const showLabel of [true, false]) {
      assert.match(insignias({ is_verified: true, trust_level }, showLabel), MORADO, String(trust_level));
      assert.doesNotMatch(insignias({ is_verified: false, trust_level }, showLabel), MORADO, String(trust_level));
      assert.doesNotMatch(insignias({ trust_level }, showLabel), MORADO, String(trust_level));
    }
  }
});

test("junto al sello va el nivel ganado, y nunca «Nuevo»", () => {
  assert.doesNotMatch(insignias({ is_verified: true, trust_level: "nuevo" }), /Nuevo/);
  assert.doesNotMatch(insignias({ is_verified: true, trust_level: "verificado", trust_points: 30 }), /Nuevo|Activo/);
  assert.match(insignias({ is_verified: true, trust_level: "verificado", trust_points: 60 }), /Activo/);
  assert.match(insignias({ is_verified: true, trust_level: "elite" }), /Élite/);
  assert.match(insignias({ is_verified: false, trust_level: "nuevo" }), /Nuevo/);
  assert.match(insignias({ is_verified: false, trust_level: "verificado" }), /Activo/);
});

test("un nivel que no existe se pinta como «Nuevo» en vez de tronar", () => {
  assert.match(insignias({ trust_level: "new" }), /Nuevo/);
  assert.match(insignias({}), /Nuevo/);
});
