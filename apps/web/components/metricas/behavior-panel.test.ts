/**
 * Cuántas de las vistas en Explorar terminan en la ficha, dicho en una frase.
 *
 * Decía «CTR de Explorar» y «exposiciones elegibles». Lo que se cuenta son
 * vistas y no personas: la misma cuenta suma otra vez en su siguiente visita.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetricCell } from "@vicino/shared";
import { syntheticBehaviorReport } from "../../lib/metricas/fixtures";
import { cargarReal } from "../../lib/pruebas/cargar-real";

const cargado = cargarReal<{ BehaviorPanel: ComponentType<Record<string, unknown>> }>("components/metricas/behavior-panel.tsx", {
  stubs: { "next/link": { default: () => null } },
});

/** El panel con esa celda en el resumen y en cada publicación, sin etiquetas. */
async function leer(celda: MetricCell, scope: "vendedor" | "admin" = "vendedor"): Promise<string> {
  const base = syntheticBehaviorReport();
  const report = {
    ...base,
    resumen: { ...base.resumen, ctr_explorar: celda },
    publicaciones: base.publicaciones.map((publicacion) => ({ ...publicacion, ctr_explorar: celda })),
  };
  const { BehaviorPanel } = await cargado;
  const html = renderToStaticMarkup(createElement(BehaviorPanel, { scope, days: 7, result: { estado: "disponible", report } }));
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

const tasa = (numerador: number, denominador: number): MetricCell =>
  ({ estado: "completo", valor: numerador / denominador, numerador, denominador });

const FRASES: ReadonlyArray<readonly [numerador: number, denominador: number, frase: string, cifras: string]> = [
  [80, 2000, "De cada 100 veces que alguien vio esta publicación en Explorar, la abrió 4 veces.", "80 / 2,000 (4 %)"],
  [5, 500, "De cada 100 veces que alguien vio esta publicación en Explorar, la abrió 1 vez.", "5 / 500 (1 %)"],
  // Redondeado saldría «0 veces», y sí la abrieron.
  [5, 2000, "De cada 100 veces que alguien vio esta publicación en Explorar, la abrió menos de 1 vez.", "5 / 2,000 (0.25 %)"],
  // Y aquí «100 veces», aunque no fueron todas.
  [1995, 2000, "De cada 100 veces que alguien vio esta publicación en Explorar, la abrió más de 99 veces.", "1,995 / 2,000 (99.75 %)"],
  [500, 500, "De cada 100 veces que alguien vio esta publicación en Explorar, la abrió 100 veces.", "500 / 500 (100 %)"],
  [0, 500, "De las 500 veces que alguien vio esta publicación en Explorar, no la abrió ninguna.", "0 / 500 (0 %)"],
  // Con menos de 100 vistas, «de cada 100» sería inventar.
  [15, 20, "De las 20 veces que alguien vio esta publicación en Explorar, la abrió 15.", "15 / 20 (75 %)"],
];

for (const [numerador, denominador, frase, cifras] of FRASES) {
  test(`${numerador} de ${denominador}: ${frase}`, async () => {
    const texto = await leer(tasa(numerador, denominador));
    assert.ok(texto.includes(frase), texto);
    assert.ok(texto.includes(cifras), "las cifras de siempre siguen ahí");
  });
}

test("el resumen habla de tus publicaciones; el del equipo, de cualquiera", async () => {
  assert.match(await leer(tasa(80, 2000)), /que alguien vio una de tus publicaciones en Explorar, la abrió 4 veces\./);
  assert.match(await leer(tasa(80, 2000), "admin"), /que alguien vio una publicación en Explorar, la abrió 4 veces\./);
});

test("sin vistas o con muy pocas no se dice ninguna proporción", async () => {
  const casos: MetricCell[] = [
    { estado: "sin_medicion" }, { estado: "muestra_insuficiente" }, { estado: "parcial" },
    { estado: "completo", numerador: 0, denominador: 0 },
  ];
  for (const celda of casos) {
    const texto = await leer(celda);
    assert.doesNotMatch(texto, /De cada 100|De las \d|NaN/, celda.estado);
  }
  assert.match(await leer({ estado: "sin_medicion" }), /De Explorar a la ficha Sin medición/);
});

test("el del equipo no trae otra cifra de respuestas ni de ventas: las oficiales van aparte", async () => {
  const deVentasORespuestas = /respuesta|venta|vendid|compra|El comportamiento usa/i;
  const equipo = await leer(tasa(80, 2000), "admin");
  assert.doesNotMatch(equipo, deVentasORespuestas);
  for (const sigue of ["Contactos en VICINO", "Vieron una tarjeta", "Abrieron la ficha", "Iniciaron contacto", "Retención exacta D7"]) assert.ok(equipo.includes(sigue), sigue);

  const tienda = await leer(tasa(80, 2000));
  for (const sigue of ["Contactos con respuesta", "Ventas confirmadas (operaciones)", "Unidades vendidas", "Recibieron respuesta", "Confirmaron compra", "Ventas y unidades:"]) {
    assert.ok(tienda.includes(sigue), sigue);
  }
});

test("dice que son vistas y ya no usa siglas ni «exposiciones»", async () => {
  const texto = await leer(tasa(80, 2000));
  assert.match(texto, /cuenta vistas, no personas/);
  assert.doesNotMatch(texto, /CTR|exposici/);
});
