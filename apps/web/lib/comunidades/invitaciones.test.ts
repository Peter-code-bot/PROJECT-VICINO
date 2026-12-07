import assert from "node:assert/strict";
import test from "node:test";
import { tokenInvitacionSchema } from "@vicino/shared";
import {
  enlaceInvitacion,
  enlaceWhatsApp,
  estadoDeInvitacion,
  normalizarTokenInvitacion,
  textoInvitacion,
} from "./invitaciones";

const TOKEN = "ab12".repeat(16);

test("token: minusculas y recorte; 63 o 65 caracteres, %20 o punto final -> null", () => {
  assert.equal(normalizarTokenInvitacion(TOKEN), TOKEN);
  assert.equal(normalizarTokenInvitacion(`  ${TOKEN.toUpperCase()}\n`), TOKEN);
  assert.equal(normalizarTokenInvitacion(TOKEN.slice(1)), null);
  assert.equal(normalizarTokenInvitacion(`${TOKEN}a`), null);
  assert.equal(normalizarTokenInvitacion(`${TOKEN}%20`), null);
  assert.equal(normalizarTokenInvitacion(`${TOKEN}.`), null);
  assert.equal(normalizarTokenInvitacion(`${TOKEN.slice(1)}g`), null);
  assert.equal(normalizarTokenInvitacion(""), null);
});

test("token: acepta exactamente lo que acepta el validador compartido", () => {
  const casos = [TOKEN, TOKEN.toUpperCase(), ` ${TOKEN} `, TOKEN.slice(1), `${TOKEN}a`, `${TOKEN}.`, "zz"];
  for (const c of casos) {
    assert.equal(normalizarTokenInvitacion(c) !== null, tokenInvitacionSchema.safeParse(c).success, c);
  }
});

test("enlace, texto y WhatsApp", () => {
  const enlace = enlaceInvitacion(TOKEN);
  assert.ok(enlace.endsWith(`/comunidades/unirse/${TOKEN}`));
  assert.ok(/^https?:\/\/[^/]+\/comunidades\/unirse\//.test(enlace));
  assert.ok(!enlace.endsWith("/"));
  const texto = textoInvitacion("Bazar & amigos", "https://x.test/a");
  assert.equal(texto, 'Te invito a la comunidad "Bazar & amigos" en VICINO: https://x.test/a');
  assert.equal(enlaceWhatsApp(texto), `https://wa.me/?text=${encodeURIComponent(texto)}`);
});

test("estado de invitacion en el mismo orden que la base", () => {
  const ahora = new Date("2026-12-10T12:00:00.000Z");
  const base = { expira_at: "2026-12-20T00:00:00.000Z", revocada_at: null, max_usos: null, usos: 0 };
  assert.equal(estadoDeInvitacion(base, ahora), "vigente");
  assert.equal(estadoDeInvitacion({ ...base, max_usos: 3, usos: 2 }, ahora), "vigente");
  // Fronteras: expira_at == ahora ya caduco; usos == max_usos ya se agoto.
  assert.equal(estadoDeInvitacion({ ...base, expira_at: ahora.toISOString() }, ahora), "caducada");
  assert.equal(estadoDeInvitacion({ ...base, expira_at: "2026-12-10T12:00:00.001Z" }, ahora), "vigente");
  assert.equal(estadoDeInvitacion({ ...base, max_usos: 3, usos: 3 }, ahora), "agotada");
  // Orden: revocada > caducada > agotada.
  const todo = { expira_at: "2026-12-01T00:00:00.000Z", revocada_at: "2026-12-02T00:00:00.000Z", max_usos: 1, usos: 1 };
  assert.equal(estadoDeInvitacion(todo, ahora), "revocada");
  assert.equal(estadoDeInvitacion({ ...todo, revocada_at: null }, ahora), "caducada");
  assert.equal(estadoDeInvitacion({ ...todo, revocada_at: null, expira_at: base.expira_at }, ahora), "agotada");
});
