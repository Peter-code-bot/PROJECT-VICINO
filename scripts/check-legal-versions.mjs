#!/usr/bin/env node
/**
 * Comprueba que la web trae los textos legales que nombra la base.
 *
 *   node scripts/check-legal-versions.mjs
 *
 * La base dice que version vale y cual se anuncia (legal_documents); el texto lo
 * lleva la web (packages/shared/src/constants/privacy.ts). Ninguna restriccion de
 * la base puede vigilar el codigo, asi que se vigila aqui:
 *
 *   - Si falta el que vale, la web ensena el anterior y no se lo puede pedir a nadie.
 *   - Si falta uno anunciado, «Leer el documento» abre el actual en vez del que viene,
 *     y el dia del cambio pasa lo de arriba.
 *
 * Que la web traiga uno que la base todavia no nombra esta bien: la web va primero
 * (docs/CAMBIAR-TEXTOS-LEGALES.md).
 *
 * Sale 0 si estan todos, 1 si falta alguno, y 2 si no pudo comprobarlo (sin credencial).
 * El 2 es distinto a proposito: "no se pudo mirar" no es "esta bien".
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compararTextos, textosDeLaWeb } from './lib/textos-legales.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_REF = 'oxxdkwywprkfghhbnoto';
const ENDPOINT = `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`;

const readToken = () => {
  const fromEnv = process.env.VICINO_SUPABASE_PAT || process.env.SUPABASE_ACCESS_TOKEN;
  if (fromEnv) return fromEnv.trim();

  const envFile = path.join(REPO_ROOT, '.env');
  if (fs.existsSync(envFile)) {
    const line = fs
      .readFileSync(envFile, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('SUPABASE_ACCESS_TOKEN='));
    if (line) return line.slice('SUPABASE_ACCESS_TOKEN='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
};

const main = async () => {
  const token = readToken();
  if (!token) {
    process.stderr.write(
      'No hay credencial para consultar produccion: NO SE PUDO COMPROBAR.\n' +
        'Esto no equivale a "esta bien".\n'
    );
    process.exit(2);
  }

  const deLaWeb = textosDeLaWeb();
  const consulta = `
    SELECT documento, version, vigente_desde <= now() AS vigente
    FROM public.legal_documents
    WHERE vigente_desde < 'infinity' -- los demas se retiraron antes de su fecha
    ORDER BY documento, vigente_desde DESC, publicado_en DESC`;

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: `BEGIN READ ONLY;${consulta};ROLLBACK;` }),
  });
  if (!response.ok) {
    process.stderr.write(`No se pudo consultar produccion: HTTP ${response.status}\n`);
    process.exit(2);
  }

  const revision = compararTextos(deLaWeb, (await response.json()) ?? []);
  for (const { bien, texto } of revision) console.log(`${bien ? 'OK   ' : 'FALLA'}  ${texto}`);

  const faltan = revision.filter(({ bien }) => !bien).length;
  if (faltan > 0) {
    process.stderr.write(
      `\nA la web le faltan ${faltan} texto(s).\n` +
        'Publica la web con el texto y su renglon antes que nada: los pasos y el orden\n' +
        'estan en docs/CAMBIAR-TEXTOS-LEGALES.md.\n'
    );
    process.exit(1);
  }

  console.log('\nLa web trae todos los textos que nombra la base.');
};

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
