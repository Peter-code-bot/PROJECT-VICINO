/**
 * Piezas sin red de scripts/check-token-supabase.mjs: leer el token, traducir
 * la respuesta de Supabase a un veredicto y escribir la anotacion de GitHub.
 * Viven aqui para poder probarlas sin lanzar el script, que corre siempre que
 * se le llama: un script que pudiera saltarse su comprobacion y salir con 0
 * seria el fallo silencioso que viene a evitar.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROJECT_REF = 'oxxdkwywprkfghhbnoto';
const PAGINA_DE_TOKENS = 'https://supabase.com/dashboard/account/tokens';
const SIN_COMPROBAR = 'Token de Supabase sin comprobar';

/**
 * Mismo orden que gen-types.mjs y los check-*.mjs: el paso tiene que probar el
 * token que ellos van a usar, no otro.
 */
export const leerToken = (env = process.env, raiz = REPO_ROOT) => {
  const delEntorno = env.VICINO_SUPABASE_PAT || env.SUPABASE_ACCESS_TOKEN;
  if (delEntorno) return delEntorno.trim();
  const archivo = path.join(raiz, '.env');
  if (fs.existsSync(archivo)) {
    const linea = fs
      .readFileSync(archivo, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('SUPABASE_ACCESS_TOKEN='));
    if (linea) return linea.slice('SUPABASE_ACCESS_TOKEN='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
};

/** Lo que contesto Supabase, traducido a un veredicto. */
export const veredicto = (status) => {
  if (status >= 200 && status < 300) {
    return { codigo: 0, titulo: 'Token de Supabase aceptado', mensaje: 'Supabase acepta el token.' };
  }
  if (status === 401) {
    return {
      codigo: 1,
      titulo: 'SUPABASE_ACCESS_TOKEN rechazado (401)',
      mensaje:
        'Hay token, pero Supabase ya no lo acepta: caduco o lo revocaron. ' +
        `Crea uno nuevo en ${PAGINA_DE_TOKENS} y ponlo en el secreto ` +
        'SUPABASE_ACCESS_TOKEN del repo (Settings > Secrets and variables > Actions). ' +
        'Hasta entonces ningun paso que lee produccion comprueba nada.',
    };
  }
  if (status === 403) {
    return {
      codigo: 1,
      titulo: 'SUPABASE_ACCESS_TOKEN sin acceso al proyecto (403)',
      mensaje:
        `Supabase reconoce el token, pero no le deja consultar el proyecto ${PROJECT_REF}: ` +
        'puede ser de otra cuenta u organizacion, o no tener permiso para consultas. ' +
        `Crea uno con acceso al proyecto en ${PAGINA_DE_TOKENS}.`,
    };
  }
  return {
    codigo: 2,
    titulo: `${SIN_COMPROBAR} (HTTP ${status})`,
    mensaje:
      `Supabase contesto ${status}, que no dice si el token vale. No se comprobo nada. ` +
      'Si se repite, mira https://status.supabase.com.',
  };
};

export const SIN_TOKEN = {
  codigo: 2,
  titulo: SIN_COMPROBAR,
  mensaje:
    'No hay token: falta el secreto SUPABASE_ACCESS_TOKEN (en local, VICINO_SUPABASE_PAT, ' +
    'o SUPABASE_ACCESS_TOKEN en .env). No se comprobo nada.',
};

/** Sin respuesta de Supabase. Solo se nombra el codigo o el tipo del error: el token nunca viaja ahi. */
export const sinRespuesta = (error) => ({
  codigo: 2,
  titulo: SIN_COMPROBAR,
  mensaje:
    `No se pudo llegar a api.supabase.com (${error?.cause?.code ?? error?.name ?? 'error desconocido'}). ` +
    'No se comprobo nada. Si se repite, mira https://status.supabase.com.',
});

/**
 * Comando de flujo de GitHub Actions. Hay que escapar lo que el formato usa:
 * % y saltos de linea en el mensaje; ademas : y , en las propiedades.
 */
export const anotacion = (tipo, titulo, mensaje) => {
  const dato = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const propiedad = (s) => dato(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return `::${tipo} title=${propiedad(titulo)}::${dato(mensaje)}`;
};
