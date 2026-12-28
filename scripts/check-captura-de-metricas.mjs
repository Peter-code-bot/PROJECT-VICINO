#!/usr/bin/env node
/**
 * Avisa si la captura de metricas de comportamiento fallo hoy o ayer.
 *
 *   node scripts/check-captura-de-metricas.mjs
 *
 * Que se mira y por que, en scripts/lib/captura-de-metricas.mjs. Sale 0 si va bien; 1 si fallo, o si no se pudo preguntar; y 2 sin
 * token. Solo lee.
 *
 * El token sale de VICINO_SUPABASE_PAT, SUPABASE_ACCESS_TOKEN o del .env. Nunca se imprime.
 */
import { dejarHuellas, huella } from './lib/avisos.mjs';
import { revisarCaptura } from './lib/captura-de-metricas.mjs';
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

  const fallas = await revisarCaptura(consultarCon(token));
  if (fallas.length === 0) {
    console.log('OK: la captura de metricas no ha fallado hoy ni ayer.');
    return 0;
  }

  dejarHuellas(
    fallas.map(({ metrica }) => huella(metrica)),
    fallas.filter(({ deHoy }) => !deHoy).map(({ metrica }) => huella(metrica)),
  );
  console.error('LA CAPTURA DE METRICAS FALLO, y el reporte de esos dias no va a salir:');
  for (const { metrica, deHoy } of fallas) console.error(`  ${metrica}: ${deHoy ? 'hoy' : 'ayer, hoy no'}`);
  console.error('\nCuantas veces, en metricas_privadas.salud. Los mensajes, favoritos y ventas si se guardaron.');
  return 1;
};

revisar()
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((error) => {
    // No poder mirar no es que vaya bien.
    console.error(`No se pudo mirar la captura de metricas: ${error.message}`);
    process.exitCode = 1;
  });
