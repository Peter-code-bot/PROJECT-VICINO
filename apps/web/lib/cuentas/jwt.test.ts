import assert from "node:assert/strict";
import test from "node:test";
import { expDeJwt, sessionIdDeJwt } from "./jwt";

function jwt(claims: Record<string, unknown>): string {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify(claims))}.firma`;
}

test("lee session_id sin verificar la firma y devuelve null ante cualquier cosa rara", () => {
  assert.equal(sessionIdDeJwt(jwt({ sub: "u", session_id: "s-1", exp: 1 })), "s-1");
  assert.equal(sessionIdDeJwt(jwt({ sub: "u" })), null);
  assert.equal(sessionIdDeJwt(jwt({ session_id: 42 })), null);
  assert.equal(sessionIdDeJwt("no.es.jwt"), null);
  assert.equal(sessionIdDeJwt("sin-puntos"), null);
  assert.equal(sessionIdDeJwt(""), null);
});

test("expDeJwt lee exp de un token valido", () => {
  assert.equal(expDeJwt(jwt({ exp: 1_800_000_000 })), 1_800_000_000);
});

test("expDeJwt sin exp o con exp no numerico da null", () => {
  assert.equal(expDeJwt(jwt({})), null);
  assert.equal(expDeJwt(jwt({ exp: "1" })), null);
  assert.equal(expDeJwt(jwt({ exp: null })), null);
});

test("expDeJwt malformado da null", () => {
  for (const t of ["", "a.b", "a.%%%.c", "a.b.c.d"]) assert.equal(expDeJwt(t), null);
});
