/**
 * Lo que el layout raiz le pide al navegador del telefono.
 *
 * La pagina se puede ampliar con los dedos (WCAG 1.4.4).
 *
 * `maximumScale: 1` lo impedia. Tapaba, eso si, otro problema: el iPhone acerca
 * la pantalla solo al tocar un campo con letra de menos de 16 px. Ese lo cubre
 * ahora la regla de campos de globals.css, que se mide en un navegador en
 * tests/app-movil-isolated.spec.ts.
 *
 * Y el iPhone no convierte en enlaces los numeros que parecen telefonos: lo hace antes de que
 * React termine de cargar, el texto ya no coincide con el del servidor y la ficha se repinta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Metadata, Viewport } from "next";
import { cargarReal } from "../lib/pruebas/cargar-real";

const layout = () => cargarReal<{ metadata: Metadata; viewport: Viewport }>("app/layout.tsx", {
  stubs: {
    "next/font/google": { Inter: () => ({ variable: "i" }), Outfit: () => ({ variable: "o" }) },
  },
  aislarEntrada: { reales: ["react"] },
});

test("el layout raiz no le pone tope al zoom de la pagina", async () => {
  const { viewport } = await layout();
  assert.equal(viewport.maximumScale, undefined);
  assert.notEqual(viewport.userScalable, false);
});

test("el iPhone no convierte en enlaces los numeros que parecen telefonos", async () => {
  const { metadata } = await layout();
  assert.deepEqual(metadata.formatDetection, { telephone: false });
});
