#!/usr/bin/env node
/**
 * Avisa si la limpieza de «Mis redes» no esta borrando lo que se pidio borrar.
 *
 *   node scripts/check-limpieza-de-redes.mjs
 *
 * Que se mira y por que, en scripts/lib/limpieza-de-redes.mjs. Sale 0 si va bien, o si la migracion no esta aplicada y no hay nada que
 * mirar; 1 si no se esta borrando, o si no se pudo preguntar; y 2 sin token. Solo lee.
 *
 * El token sale de VICINO_SUPABASE_PAT, SUPABASE_ACCESS_TOKEN o del .env. Nunca se imprime.
 */
import { dejarHuellas, huella } from './lib/avisos.mjs';
import { revisarLimpieza } from './lib/limpieza-de-redes.mjs';
import { PROJECT_REF, SIN_TOKEN, leerToken } from './lib/token-supabase.mjs';

const ENDPOINT = `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`;
const ESPERA_MAXIMA_MS = 30_000;

const consultarCon = (token) => async (sql) => {
  const respuesta = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
    signal: AbortSignal.timeout(ESPERA_MAXIMA_MS),
  });
  if (!respuesta.ok) throw new Error(`Management API ${respuesta.status}: ${(await respuesta.text()).slice(0, 200)}`);
  return respuesta.json();
};

const revisar = async () => {
  const token = leerToken();
  if (!token) {
    console.error(SIN_TOKEN.mensaje);
    return SIN_TOKEN.codigo;
  }

  const motivos = await revisarLimpieza(consultarCon(token));
  if (motivos === null) {
    console.log('La migracion 20261231001100_borrar_en_las_redes no esta aplicada: no hay limpieza que mirar.');
    return 0;
  }
  if (motivos.length === 0) {
    console.log('OK: la limpieza de «Mis redes» corre, y no hay solicitudes de borrado atrasadas.');
    return 0;
  }

  dejarHuellas(motivos.map((motivo) => huella(motivo)));
  console.error('LA LIMPIEZA DE «MIS REDES» NO ESTA BORRANDO LO QUE DEBE:');
  for (const motivo of motivos) console.error(`  ${motivo}`);
  console.error(
    '\nPor que fallo se lee en la base; aqui no se imprime, porque este registro es publico.\n' +
      'Las consultas, en docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md: «Si Sentry avisa\n' +
      '«Alguien pidio en Meta que se borre lo suyo»».',
  );
  return 1;
};

revisar()
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((error) => {
    // No poder mirar no es que vaya bien.
    console.error(`No se pudo mirar la limpieza de «Mis redes»: ${error.message}`);
    process.exitCode = 1;
  });
