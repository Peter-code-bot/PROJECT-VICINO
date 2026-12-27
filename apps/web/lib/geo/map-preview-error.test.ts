import assert from "node:assert/strict";
import test from "node:test";
import { mapPreviewError } from "./map-preview-error";

test("solo se ofrece reintentar lo que puede cambiar", () => {
  const sinUbicacion = mapPreviewError(404, "location_missing");
  const sinPublicacion = mapPreviewError(404, "not_available");
  assert.equal(sinUbicacion.retryable, false);
  assert.equal(sinPublicacion.retryable, false);
  assert.notEqual(sinUbicacion.message, sinPublicacion.message);
  for (const status of [409, 429, 503]) assert.equal(mapPreviewError(status).retryable, true, String(status));
});

test("se espera lo que pide el servidor, en segundos o con fecha; si no se entiende, lo de siempre", () => {
  assert.equal(mapPreviewError(429).delay, 60);
  assert.equal(mapPreviewError(429, "", "2").delay, 2);
  assert.equal(mapPreviewError(429, "", "pronto").delay, 60);
  assert.equal(mapPreviewError(503).delay, 5);
  const enUnMinuto = mapPreviewError(503, "", new Date(Date.now() + 60_000).toUTCString()).delay;
  assert.ok(enUnMinuto >= 59 && enUnMinuto <= 60, String(enUnMinuto));
  assert.equal(mapPreviewError(503, "", new Date(0).toUTCString()).delay, 0);
});

test("lo que diga la respuesta nunca se enseña", () => {
  for (const status of [404, 409, 429, 500, 503]) {
    assert.ok(!mapPreviewError(status, "TEXTO_DE_LA_RESPUESTA").message.includes("TEXTO"), String(status));
  }
});
