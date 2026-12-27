/**
 * Memoria de las alarmas de .github/workflows/fallos-silenciosos.yml.
 *
 * Corren cada hora, y una falla que sigue ahi pondria el flujo en rojo cada hora: un correo que
 * llega repetido se deja de leer. Se avisa cuando aparece, cuando deja de ser un tropiezo, y otra
 * vez si un dia despues sigue igual.
 *
 * El repo es publico: de cada falla se guarda su huella y cuando se aviso, nada de lo que decia.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';

export const RECORDAR_CADA_MS = 24 * 60 * 60 * 1000;

/** La misma falla da la misma huella. */
export const huella = (...partes) =>
  createHash('sha256').update(JSON.stringify(partes)).digest('hex').slice(0, 16);

/** Los ids, las horas y los milisegundos cambian cada vez que se repite la misma falla. */
export const sinLoQueCambia = (texto) =>
  String(texto ?? '').toLowerCase().replace(/[\w:.-]*\d[\w:.-]*/g, '#').replace(/\s+/g, ' ').trim();

/**
 * La misma falla cuando ya no es un tropiezo. Se avisa aparte: quien vio que algo no salio una vez
 * tiene que enterarse de que dejo de salir todo.
 */
export const constante = (falla) => `${falla}+`;
const sinConstante = (falla) => falla.replace(/\+$/, '');

/** Un check le dice al ultimo paso QUE fallo. Fuera de GitHub no hace nada. */
export const dejarHuellas = (huellas) => {
  if (!process.env.GITHUB_OUTPUT) return;
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `huellas=${[...new Set(huellas)].join(',')}\n`);
};

/** { falla: cuando se aviso }. Si no hay o no se entiende, se vuelve a avisar: es el lado que no tapa nada. */
export const leerAvisados = (archivo) => {
  try {
    const leido = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    return leido && typeof leido === 'object' && !Array.isArray(leido) ? leido : {};
  } catch {
    return {};
  }
};

/**
 * Reparte lo que fallo entre lo que toca avisar y lo que ya se aviso.
 *
 * `pasos` es el contexto `steps` de GitHub. Un paso que falla sin dejar huellas es que no pudo
 * mirar, y eso tambien es una falla: lleva solo su nombre.
 */
export const repartir = (pasos, avisados, ahora) => {
  const huellasDe = (paso) => (pasos[paso]?.outputs?.huellas ?? '').split(',').filter(Boolean);
  const fallas = Object.keys(pasos)
    .filter((paso) => pasos[paso].outcome === 'failure')
    .flatMap((paso) => (huellasDe(paso).length > 0 ? huellasDe(paso).map((h) => `${paso}:${h}`) : [paso]));

  const seAvisoHoy = (falla) => {
    const hace = ahora - Date.parse(avisados[falla]);
    return hace >= 0 && hace < RECORDAR_CADA_MS;
  };
  const nuevas = fallas.filter((falla) => !seAvisoHoy(falla));
  const repetidas = fallas.filter(seAvisoHoy);

  // Lo que ya no falla se olvida: si vuelve, es otra vez. Pero solo si se miro: que hoy no sirva el
  // token no quiere decir que lo demas se arreglo. Y que fue constante se recuerda mientras la falla
  // no se vaya del todo: si no, avisaria cada vez que baja y vuelve a subir.
  const seRecuerda = Object.keys(avisados).filter((falla) => {
    const [paso] = falla.split(':');
    return fallas.includes(sinConstante(falla)) || (pasos[paso]?.outcome !== 'success' && huellasDe(paso).length === 0);
  });
  const hoy = new Date(ahora).toISOString();
  // El tropiezo y lo constante son la misma falla: con avisar de uno, al otro dia toca un solo recordatorio.
  const yaSeDijo = new Set(nuevas.map(sinConstante));
  return {
    nuevas,
    repetidas,
    avisados: Object.fromEntries([
      ...seRecuerda.map((falla) => [falla, yaSeDijo.has(sinConstante(falla)) ? hoy : avisados[falla]]),
      ...nuevas.map((falla) => [falla, hoy]),
    ]),
  };
};
