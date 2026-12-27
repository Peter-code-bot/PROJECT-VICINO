#!/usr/bin/env node
/**
 * Comprueba que Supabase ACEPTA el token antes de que lo usen los pasos que
 * leen produccion, y si no lo acepta, lo dice con su nombre.
 *
 *   node scripts/check-token-supabase.mjs
 *
 * POR QUE EXISTE. El 24-nov-2026 el secreto SUPABASE_ACCESS_TOKEN dejo de
 * valer: Supabase contesta 401 "Invalid access token" desde entonces. Fue
 * 90 dias justos despues de guardarlo (26-ago-2026, 22:26 UTC), asi que todo
 * apunta a un token creado con caducidad. La CI paso doce dias en rojo sin que
 * nadie lo leyera bien, porque el secreto seguia EXISTIENDO, el paso "Comprobar
 * que hay credencial" pasaba en verde, y cada script contaba el 401 a su modo:
 *   - gen-types.mjs ensenaba la primera linea de stderr del CLI, que era un
 *     aviso de --project-id obsoleto, y el workflow lo rotulaba "Tipos
 *     desfasados";
 *   - check-legal-versions.mjs decia "HTTP 401";
 *   - check-fallos-silenciosos.mjs y check-texto-corrupto.mjs, "Invalid access
 *     token" dentro de un volcado.
 * Ninguno decia lo unico util: que el token caduco o lo revocaron, y que hay
 * que crear otro. Este paso lo dice una vez, en el resumen de la corrida, y los
 * pasos que lo necesitan ya no arrancan para fallar cada uno a su manera.
 *
 * Sale 0 si Supabase acepta el token, 1 si lo rechaza (401 o 403) y 2 si no se
 * pudo comprobar: falta el token, no hubo red o Supabase contesto otra cosa.
 * "No se pudo mirar" no es "esta bien", igual que en check-legal-versions.mjs.
 *
 * Solo lectura: manda `select 1` al mismo endpoint que usan los otros scripts,
 * asi que comprueba justo el permiso que van a necesitar. El token no se
 * imprime nunca, y la respuesta de Supabase tampoco.
 */

import { dejarHuellas, huella, sinLoQueCambia } from './lib/avisos.mjs';
import { PROJECT_REF, SIN_TOKEN, anotacion, leerToken, sinRespuesta, veredicto } from './lib/token-supabase.mjs';

const ENDPOINT = `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`;
const ESPERA_MAXIMA_MS = 30_000;

const informar = ({ codigo, titulo, mensaje }) => {
  if (codigo === 0) {
    console.log(`OK: ${mensaje}`);
  } else if (process.env.GITHUB_ACTIONS === 'true') {
    console.log(anotacion('error', titulo, mensaje));
  } else {
    console.error(`${titulo}: ${mensaje}`);
  }
  if (codigo !== 0) dejarHuellas([huella(sinLoQueCambia(titulo))]);
  return codigo;
};

const comprobar = async () => {
  const token = leerToken();
  if (!token) return SIN_TOKEN;

  let respuesta;
  try {
    respuesta = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'select 1 as ok' }),
      signal: AbortSignal.timeout(ESPERA_MAXIMA_MS),
    });
  } catch (error) {
    return sinRespuesta(error);
  }
  // El cuerpo no hace falta y no se imprime: se descarta para cerrar la conexion.
  await respuesta.body?.cancel().catch(() => {});
  return veredicto(respuesta.status);
};

comprobar()
  .then((resultado) => {
    process.exitCode = informar(resultado);
  })
  .catch((error) => {
    // Un fallo inesperado del propio script tampoco es "esta bien".
    process.exitCode = informar(sinRespuesta(error));
  });
