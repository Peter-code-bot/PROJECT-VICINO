// Pruebas de como gen-types.mjs cuenta un fallo del CLI de Supabase
// (scripts/lib/fallo-cli-supabase.mjs). Sin red y sin lanzar el CLI: se le
// pasan las salidas tal como las dio el 6-dic-2026 el CLI 3.5.0 con un token
// rechazado.
//
//   node --test scripts/test-gen-types.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { motivoDelFallo } from './lib/fallo-cli-supabase.mjs';

const TOKEN = 'sbp_token_de_prueba';

// Lo que dio `supabase gen types` con un token rechazado: el error va por la
// salida estandar como JSON, y por stderr solo avisos.
const STDOUT_401 =
  '{"target":{"kind":"linked","project_ref":"oxxdkwywprkfghhbnoto","environment":"unverified"},' +
  '"_tag":"Error","error":{"code":"GenTypesUnexpectedStatusError",' +
  '"message":"failed to retrieve generated types: {\\"message\\":\\"Invalid access token\\"}"}}\n';
const STDERR_401 =
  'npm warn Unknown project config "public-hoist-pattern". This will stop working in the next major version of npm.\n' +
  'Warning: --project-id is deprecated and will be removed in v4. Use --remote=<ref> instead\n' +
  'Target: project oxxdkwywprkfghhbnoto\n';

test('el error JSON de la salida estandar gana a los avisos de stderr', () => {
  assert.equal(
    motivoDelFallo(STDOUT_401, STDERR_401, TOKEN),
    'GenTypesUnexpectedStatusError: failed to retrieve generated types: {"message":"Invalid access token"}',
  );
});

test('sin JSON, la primera linea de stderr que no es un aviso ni el Target', () => {
  const stderr = `${STDERR_401}Error: unknown flag: --project-id\nTry rerunning the command with --debug\n`;
  assert.equal(motivoDelFallo('', stderr, TOKEN), 'Error: unknown flag: --project-id');
});

test('si stderr solo trae avisos, se dice eso en vez de ensenar un aviso como si fuera el error', () => {
  assert.match(motivoDelFallo('', STDERR_401, TOKEN), /sin detalle/);
  assert.match(motivoDelFallo('', '', TOKEN), /sin detalle/);
});

test('una salida estandar que no es JSON no se toma por el error', () => {
  const stderr = 'Error: connection refused\n';
  assert.equal(motivoDelFallo('export type Json =\n  | string\n', stderr, TOKEN), 'Error: connection refused');
});

test('el token se tacha si el CLI lo repite, y la linea se recorta', () => {
  const conToken = JSON.stringify({ _tag: 'Error', error: { message: `token ${TOKEN} invalido ${'x'.repeat(400)}` } });
  const motivo = motivoDelFallo(conToken, '', TOKEN);
  assert.ok(!motivo.includes(TOKEN), motivo);
  assert.match(motivo, /^token \*\*\* invalido/);
  assert.ok(motivo.length <= 200, `mide ${motivo.length}`);
});

test('el CLI se pide con su version exacta: una nueva no entra sin que nadie la revise', () => {
  const guion = readFileSync(new URL('./gen-types.mjs', import.meta.url), 'utf8');
  const pedidas = [...guion.matchAll(/'supabase@([^']+)'/g)].map(([, version]) => version);
  assert.equal(pedidas.length, 1, `se pide ${pedidas.length} veces`);
  assert.match(pedidas[0], /^\d+\.\d+\.\d+$/);
  // La 4 ya no acepta --project-id: al subir de version mayor, los dos cambian juntos.
  assert.equal(guion.includes("'--project-id'"), Number(pedidas[0].split('.')[0]) < 4);
});
