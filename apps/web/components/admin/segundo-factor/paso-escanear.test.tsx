/**
 * El QR, la clave y el enlace llevan el secreto del segundo factor, y Session
 * Replay de Sentry graba los atributos (src, href) sin enmascarar. Todo lo que
 * lleve el secreto tiene que ir dentro del bloque data-sentry-block.
 *
 *   cd apps/web && node --import tsx --test components/admin/segundo-factor/paso-escanear.test.tsx
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { agruparClave } from "@/lib/admin/segundo-factor";
import { PasoEscanear } from "./paso-escanear";

const CLAVE = "ABCDEFGH".repeat(4);
const QR = "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E";
const ENLACE = `otpauth://totp/vicinomarket.com:cuenta?secret=${CLAVE}`;

/** Parte el HTML en lo que hay dentro del bloque sin grabar y lo de fuera. */
function partir(html: string): { dentro: string; fuera: string } {
  const inicio = html.indexOf("<div data-sentry-block");
  assert.notEqual(inicio, -1, "falta el bloque data-sentry-block");
  let nivel = 0;
  for (const etiqueta of html.slice(inicio).matchAll(/<(\/?)div\b[^>]*>/g)) {
    nivel += etiqueta[1] ? -1 : 1;
    if (nivel > 0) continue;
    const fin = inicio + etiqueta.index + etiqueta[0].length;
    return { dentro: html.slice(inicio, fin), fuera: html.slice(0, inicio) + html.slice(fin) };
  }
  throw new Error("el bloque data-sentry-block no se cierra");
}

const pintar = (qr: string | null, enlace: string | null) =>
  renderToStaticMarkup(<PasoEscanear qr={qr} secreto={CLAVE} enlace={enlace} onVerificar={async () => null} onGenerarOtro={() => {}} />);

test("el QR, la clave y el enlace van dentro del bloque que Sentry no graba", () => {
  const { dentro, fuera } = partir(pintar(QR, ENLACE));
  for (const secreto of [QR, agruparClave(CLAVE), ENLACE]) {
    assert.ok(dentro.includes(secreto), secreto);
    assert.ok(!fuera.includes(secreto), secreto);
  }
  assert.doesNotMatch(fuera, /otpauth:|data:image|ABCDEFGH/);
});

test("sin QR ni enlace la clave sigue dentro del bloque", () => {
  const { dentro, fuera } = partir(pintar(null, null));
  assert.ok(dentro.includes(agruparClave(CLAVE)));
  assert.doesNotMatch(fuera, /ABCDEFGH/);
});
