/**
 * «Guardando tu avance…» va y viene mientras la persona ya contesta la siguiente pregunta: no debe
 * mover lo que está por tocar. Medido en Chrome a 320, 375 y 430 px: antes bajaba y subía 40 px.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

type Aviso = (props: { session: object; busy: boolean; onRetry: () => void; error?: string }) => null;

async function pintar(session: object, error?: string): Promise<string> {
  const { OnboardingSaveStatus } = await cargarReal<{ OnboardingSaveStatus: Aviso }>("components/onboarding/onboarding-save-status.tsx");
  const completa = { pending: 0, error: undefined, finalPending: false, conflict: false, uncertain: false, recoverConfirmed: () => undefined, ...session };
  return renderToStaticMarkup(createElement(OnboardingSaveStatus, { session: completa, busy: false, onRetry: () => undefined, error }));
}

test("mientras guarda, lo dice sin ocupar sitio", async () => {
  const html = await pintar({ pending: 1 });
  assert.match(html, /^<div data-onboarding-save-status="true" class="relative h-0"><p role="status" class="[^"]*\babsolute\b[^"]*">Guardando tu avance…<\/p><\/div>$/);
});

test("con la letra del teléfono al 180 % sigue cabiendo en el hueco: no toca la descripción de arriba", async () => {
  const clases = (await pintar({ pending: 1 })).match(/<p [^>]*class="([^"]*)"/)?.[1] ?? "";
  // La letra crece con el teléfono; el hueco (mt-6, 24 px) y la separación de abajo (2 px), no.
  assert.match(clases, /\bbottom-0\.5\b/);
  assert.match(clases, /\btext-xs\b/);
  assert.match(clases, /\bleading-none\b/);
  assert.ok(2 + 12 * 1.8 < 24);
});

test("lo que pide hacer algo sí ocupa su sitio, arriba de la pregunta", async () => {
  const fallo = await pintar({ pending: 1, error: "No pudimos guardar." });
  assert.match(fallo, /Hay pasos pendientes de guardar\./);
  assert.match(fallo, /role="alert">No pudimos guardar\.</);
  assert.match(fallo, /Reintentar guardado/);
  const porConfirmar = await pintar({ pending: 1, finalPending: true });
  assert.match(porConfirmar, /Guardando tu avance…/);
  assert.match(porConfirmar, /Falta confirmar tu entrada\./);
  const otro = await pintar({ pending: 1 }, "Escribe un nombre.");
  assert.match(otro, /role="alert">Escribe un nombre\.</);
  for (const html of [fallo, porConfirmar, otro]) assert.doesNotMatch(html, /h-0|absolute/);
});

test("sin nada pendiente no pinta nada", async () => {
  assert.equal(await pintar({}), "");
});
