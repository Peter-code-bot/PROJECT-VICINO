/**
 * Mover el centro con el GPS: sin permiso, la hoja dice cómo activarlo y que el mapa se puede mover a mano.
 *
 * Desde apps/web:
 *   node --import tsx --test components/comunidades/admin/mover-centro-sheet.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMUNIDAD, pantalla } from "../../../lib/pruebas/pantalla-de-comunidad";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

for (const [caso, code, dice] of [
  ["sin permiso", 1, "No tenemos permiso para usar tu ubicación. Actívalo en los ajustes de tu teléfono o mueve el mapa a mano."],
  ["si el GPS no contesta", 3, "No se pudo obtener tu ubicación"],
] as const) {
  test(`mover el centro, ${caso}: «${dice}»`, async (t) => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (_llega: unknown, falla: (error: { code: number }) => void) => falla({ code }) },
    });
    t.after(() => { Reflect.deleteProperty(navigator, "geolocation"); });
    const hoja = await pantalla(
      "admin/mover-centro-sheet.tsx",
      "MoverCentroSheet",
      { open: true, onClose: () => {}, communityId: COMUNIDAD, centro: { lat: 19.04, lng: -98.2 }, onMovido: () => {} },
      {},
      {
        primerEfecto: true,
        stubs: {
          "react-dom": { createPortal: (nodo: unknown) => nodo },
          "framer-motion": { AnimatePresence: () => null, motion: { div: "div" } },
          "next/dynamic": { default: () => () => null },
        },
      },
    );
    await hoja.tocar("Usar mi ubicación actual");
    assert.ok(textoDe(hoja.arbol()).includes(dice), textoDe(hoja.arbol()));
  });
}
