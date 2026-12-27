/** Los textos legales que trae la web, leídos de su lista (packages/shared/src/constants/privacy.ts). */
import fs from 'node:fs';

const LISTA = new URL('../../packages/shared/src/constants/privacy.ts', import.meta.url);

/**
 * Las versiones de cada documento, de la más vieja a la más nueva. Si la lista cambia de
 * forma no adivina: falla, que es mejor que dejar de comprobar sin avisar.
 */
export function textosDeLaWeb(fuente = fs.readFileSync(LISTA, 'utf8')) {
  const lista = /export const TEXTOS_LEGALES\b[^=]*=\s*\{([\s\S]*?)\n\};/.exec(fuente)?.[1] ?? '';
  return Object.fromEntries(['terminos', 'aviso'].map((documento) => {
    const renglones = new RegExp(`\\b${documento}:\\s*\\[([\\s\\S]*?)\\n?\\s*\\]`).exec(lista)?.[1] ?? '';
    const versiones = [...renglones.matchAll(/^\s*\{\s*version:\s*"([^"]+)"/gm)].map(([, version]) => version);
    if (versiones.length === 0) throw new Error(`No encontré los textos de «${documento}» en ${LISTA.pathname}.`);
    return [documento, versiones];
  }));
}

/**
 * Lo que trae la web contra lo que dice la base. `filas`: todas las de legal_documents, de
 * la fecha más nueva a la más vieja, con `vigente` si ya valen.
 */
export function compararTextos(deLaWeb, filas) {
  return Object.entries(deLaWeb).flatMap(([documento, versiones]) => {
    const suyas = filas.filter((fila) => fila.documento === documento);
    const vigente = suyas.find((fila) => fila.vigente);
    const anunciadas = suyas.filter((fila) => !fila.vigente);
    const revisar = (fila, que) => versiones.includes(fila.version)
      ? { bien: true, texto: `${documento}: ${fila.version} ${que}` }
      : { bien: false, texto: `${documento}: ${fila.version} ${que} y la web no lo trae (trae ${versiones.join(', ')})` };
    return [
      vigente ? revisar(vigente, 'vale hoy') : { bien: false, texto: `${documento}: la base no tiene NINGUNA versión vigente` },
      ...anunciadas.map((fila) => revisar(fila, 'está anunciado')),
    ];
  });
}
