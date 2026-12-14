import assert from "node:assert/strict";
import test from "node:test";
import { origenSupabasePreconnect } from "./origen-preconnect";

test("devuelve solo el origen de una URL valida", () => {
  assert.equal(
    origenSupabasePreconnect("https://abc.supabase.co/rest/v1/?x=1"),
    "https://abc.supabase.co",
  );
  assert.equal(
    origenSupabasePreconnect("  https://abc.supabase.co  "),
    "https://abc.supabase.co",
  );
});

test("sin variable, vacia o invalida devuelve null sin lanzar", () => {
  assert.equal(origenSupabasePreconnect(undefined), null);
  assert.equal(origenSupabasePreconnect(""), null);
  assert.equal(origenSupabasePreconnect("no es una url"), null);
  assert.equal(origenSupabasePreconnect("javascript:alert(1)"), null);
  assert.equal(origenSupabasePreconnect("ftp://abc.supabase.co"), null);
});

test("descarta credenciales y puerto por defecto", () => {
  assert.equal(
    origenSupabasePreconnect("https://usuario:clave@abc.supabase.co:443/x"),
    "https://abc.supabase.co",
  );
});
