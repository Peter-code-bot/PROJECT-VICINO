/**
 * Cabeceras del arnes del staging contra el gateway de Supabase.
 *
 *   node --test scripts/staging/fixtures.test.mjs
 *
 * No toca la red ni el staging. Los valores son de forma (prefijo y tres
 * segmentos), no llaves: ni un byte de una llave real.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cabeceras, esJwt } from './fixtures.mjs';

const jwt = (rol) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: rol })).toString('base64url')}.FIRMA-FALSA`;
const nuevas = { anon: 'sb_publishable_FALSA', service: 'sb_secret_FALSA' };
const antiguas = { anon: jwt('anon'), service: jwt('service_role') };
const usuario = jwt('authenticated');

test('esJwt distingue un JWT de una llave sb_', () => {
  assert.equal(esJwt(usuario), true);
  assert.equal(esJwt(antiguas.service), true);
  assert.equal(esJwt(nuevas.anon), false);
  assert.equal(esJwt(nuevas.service), false);
  assert.equal(esJwt(undefined), false);
  assert.equal(esJwt(null), false);
});

test('llaves nuevas, anon: solo apikey, sin Bearer', () => {
  assert.deepEqual(cabeceras(nuevas), { apikey: nuevas.anon });
  assert.deepEqual(cabeceras(nuevas, null), { apikey: nuevas.anon });
  assert.deepEqual(cabeceras(nuevas, nuevas.anon), { apikey: nuevas.anon });
});

test('llaves nuevas, servicio: la llave va en apikey y nunca como Bearer (PGRST301)', () => {
  assert.deepEqual(cabeceras(nuevas, nuevas.service), { apikey: nuevas.service });
});

test('llaves nuevas, usuario: la publicable en apikey y su JWT en Bearer', () => {
  assert.deepEqual(cabeceras(nuevas, usuario), { apikey: nuevas.anon, Authorization: `Bearer ${usuario}` });
});

test('llaves antiguas (JWT): se conserva el Bearer de siempre', () => {
  assert.deepEqual(cabeceras(antiguas), { apikey: antiguas.anon, Authorization: `Bearer ${antiguas.anon}` });
  assert.deepEqual(cabeceras(antiguas, antiguas.anon), { apikey: antiguas.anon, Authorization: `Bearer ${antiguas.anon}` });
  assert.deepEqual(cabeceras(antiguas, antiguas.service), { apikey: antiguas.service, Authorization: `Bearer ${antiguas.service}` });
  assert.deepEqual(cabeceras(antiguas, usuario), { apikey: antiguas.anon, Authorization: `Bearer ${usuario}` });
});

test('un token que no es JWT ni la llave de servicio falla, y el error no lo ensena', () => {
  const ajena = 'sb_publishable_OTRA';
  assert.throws(() => cabeceras(nuevas, ajena), (e) => e instanceof Error && !e.message.includes(ajena));
  assert.throws(() => cabeceras(nuevas, ''), Error);
});
