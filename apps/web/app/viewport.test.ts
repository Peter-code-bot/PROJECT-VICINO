/**
 * La pagina se puede ampliar con los dedos (WCAG 1.4.4).
 *
 * `maximumScale: 1` lo impedia. Tapaba, eso si, otro problema: el iPhone acerca
 * la pantalla solo al tocar un campo con letra de menos de 16 px. Ese lo cubre
 * ahora la regla de campos de globals.css, que se mide en un navegador en
 * tests/app-movil-isolated.spec.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Viewport } from "next";
import { cargarReal } from "../lib/pruebas/cargar-real";

test("el layout raiz no le pone tope al zoom de la pagina", async () => {
  const { viewport } = await cargarReal<{ viewport: Viewport }>("app/layout.tsx", {
    stubs: {
      "next/font/google": { Inter: () => ({ variable: "i" }), Outfit: () => ({ variable: "o" }) },
    },
    aislarEntrada: { reales: ["react"] },
  });
  assert.equal(viewport.maximumScale, undefined);
  assert.notEqual(viewport.userScalable, false);
});
