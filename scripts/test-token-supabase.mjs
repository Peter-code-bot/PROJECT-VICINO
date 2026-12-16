// Pruebas de scripts/check-token-supabase.mjs y de scripts/lib/token-supabase.mjs.
// Sin red: el fetch se sustituye antes de cargar el script, asi que nada sale a
// api.supabase.com.
//
//   node --test scripts/test-token-supabase.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { anotacion, leerToken, veredicto } from './lib/token-supabase.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-token-supabase.mjs');
const TOKEN_FALSO = 'sbp_token_de_prueba_que_no_debe_salir_en_ningun_log';

/** Corre el script con un fetch falso que contesta `status`, o que falla si `status` es null. */
const correr = (status, { enCi = true } = {}) => {
  const respuesta = status === null
    ? 'globalThis.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); };'
    : `globalThis.fetch = async () => new Response(JSON.stringify({ message: "Invalid access token" }), { status: ${status} });`;
  const env = { ...process.env, SUPABASE_ACCESS_TOKEN: TOKEN_FALSO, GITHUB_ACTIONS: enCi ? 'true' : '' };
  // VICINO_SUPABASE_PAT gana sobre SUPABASE_ACCESS_TOKEN: si estuviera en el
  // entorno de quien corre la prueba, el script leeria ese token y no el falso.
  delete env.VICINO_SUPABASE_PAT;
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(respuesta)}`, SCRIPT], {
    env,
    encoding: 'utf8',
  });
  return { codigo: r.status, salida: `${r.stdout}${r.stderr}` };
};

test('2xx: el token vale y sale 0', () => {
  assert.equal(veredicto(200).codigo, 0);
  assert.equal(veredicto(201).codigo, 0);
});

test('401: dice que el token caduco o se revoco, y donde se crea otro', () => {
  const v = veredicto(401);
  assert.equal(v.codigo, 1);
  assert.match(v.titulo, /SUPABASE_ACCESS_TOKEN/);
  assert.match(v.titulo, /401/);
  assert.match(v.mensaje, /caduc/);
  assert.match(v.mensaje, /supabase\.com\/dashboard\/account\/tokens/);
});

test('403: el token se reconoce pero no tiene acceso; es otro rechazo, con otro titulo', () => {
  const v = veredicto(403);
  assert.equal(v.codigo, 1);
  assert.match(v.titulo, /403/);
  assert.notEqual(v.titulo, veredicto(401).titulo);
});

test('5xx, 429 u otro codigo: no dice nada del token, asi que es "sin comprobar" (2), nunca "esta bien"', () => {
  for (const status of [404, 429, 500, 502, 503]) {
    assert.equal(veredicto(status).codigo, 2, `HTTP ${status}`);
    assert.match(veredicto(status).titulo, new RegExp(String(status)));
  }
});

test('la anotacion de GitHub escapa lo que romperia el formato', () => {
  assert.equal(
    anotacion('error', 'a, b: c', '50% de\r\nfallo'),
    '::error title=a%2C b%3A c::50%25 de%0D%0Afallo',
  );
});

test('leerToken: VICINO_SUPABASE_PAT gana, luego SUPABASE_ACCESS_TOKEN, luego el .env, y si no hay nada devuelve null', () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'token-supabase-'));
  try {
    assert.equal(leerToken({}, raiz), null);
    fs.writeFileSync(path.join(raiz, '.env'), 'OTRA=1\nSUPABASE_ACCESS_TOKEN="del_env"\n');
    assert.equal(leerToken({}, raiz), 'del_env');
    assert.equal(leerToken({ SUPABASE_ACCESS_TOKEN: ' del_entorno ' }, raiz), 'del_entorno');
    assert.equal(leerToken({ SUPABASE_ACCESS_TOKEN: 'b', VICINO_SUPABASE_PAT: 'a' }, raiz), 'a');
  } finally {
    fs.rmSync(raiz, { recursive: true, force: true });
  }
});

test('script entero con 401 en CI: sale 1, deja una anotacion de error y nunca imprime el token', () => {
  const { codigo, salida } = correr(401);
  assert.equal(codigo, 1, salida);
  assert.match(salida, /^::error title=SUPABASE_ACCESS_TOKEN rechazado \(401\)::/m);
  assert.ok(!salida.includes(TOKEN_FALSO), 'el token aparecio en la salida');
});

test('script entero con 200: sale 0 y no deja anotacion', () => {
  const { codigo, salida } = correr(200);
  assert.equal(codigo, 0, salida);
  assert.doesNotMatch(salida, /^::/m);
  assert.ok(!salida.includes(TOKEN_FALSO));
});

test('script entero sin red: sale 2 ("no se pudo mirar"), no 0', () => {
  const { codigo, salida } = correr(null);
  assert.equal(codigo, 2, salida);
  assert.match(salida, /ENOTFOUND/);
  assert.ok(!salida.includes(TOKEN_FALSO));
});

test('fuera de CI no escribe anotaciones, sino una linea para leer', () => {
  const { codigo, salida } = correr(401, { enCi: false });
  assert.equal(codigo, 1);
  assert.doesNotMatch(salida, /^::/m);
  assert.match(salida, /SUPABASE_ACCESS_TOKEN rechazado \(401\)/);
});
