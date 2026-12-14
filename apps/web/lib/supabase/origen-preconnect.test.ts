import assert from "node:assert/strict";
import test from "node:test";
import { origenSupabasePreconnect } from "./origen-preconnect";

const VARIABLE = "NEXT_PUBLIC_SUPABASE_URL";

/**
 * Corre `fn` con NEXT_PUBLIC_SUPABASE_URL en `valor` (undefined = sin
 * variable) y la deja como estaba. Asi las pruebas no dependen del entorno
 * de quien las corre.
 */
function conVariable(valor: string | undefined, fn: () => void): void {
  const antes = process.env[VARIABLE];
  if (valor === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = valor;
  try {
    fn();
  } finally {
    if (antes === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = antes;
  }
}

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

test("sin argumento lee NEXT_PUBLIC_SUPABASE_URL", () => {
  conVariable("https://abc.supabase.co/rest/v1", () => {
    assert.equal(origenSupabasePreconnect(), "https://abc.supabase.co");
  });
});

test("sin variable, vacia o invalida devuelve null sin lanzar", () => {
  conVariable(undefined, () => {
    assert.equal(origenSupabasePreconnect(), null);
  });
  conVariable("", () => {
    assert.equal(origenSupabasePreconnect(), null);
  });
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
