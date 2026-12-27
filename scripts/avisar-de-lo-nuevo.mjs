#!/usr/bin/env node
/**
 * Ultimo paso de .github/workflows/fallos-silenciosos.yml: lo pone en rojo por lo que no se habia
 * avisado, por un tropiezo que ya es constante, por lo que se habia arreglado y vuelve, o por lo que
 * un dia despues no ha parado (scripts/lib/avisos.mjs).
 *
 *   PASOS='<toJSON(steps)>' node scripts/avisar-de-lo-nuevo.mjs avisados.json
 *
 * Los checks de antes fallan sin detener el flujo (continue-on-error), y PASOS trae como acabo cada
 * uno. Sale 1 si hay que avisar, 0 si no, y 2 si PASOS no dice nada: sin mirar no se aprueba.
 *
 * Quien lo corre a mano, o vuelve a correr una corrida, quiere saber como esta ahora, no si ya se
 * dijo: ahi lo repetido tambien sale en rojo. Lo que ya paso, no.
 */

import fs from 'node:fs';

import { leerAvisados, repartir } from './lib/avisos.mjs';
import { anotacion } from './lib/token-supabase.mjs';

const leerPasos = () => {
  try {
    const pasos = JSON.parse(process.env.PASOS ?? '');
    return Object.values(pasos).some(({ outcome }) => ['success', 'failure'].includes(outcome)) ? pasos : null;
  } catch {
    return null;
  }
};

const [archivo] = process.argv.slice(2);
const pasos = leerPasos();

if (!archivo || !pasos) {
  console.log(anotacion('error', 'No se comprobo nada', 'Falta el archivo de avisados, o PASOS no dice como acabo ningun check.'));
  process.exitCode = 2;
} else {
  const antes = leerAvisados(archivo);
  const { nuevas, siguen, repetidas, pasadas, avisados } = repartir(pasos, antes, Date.now());
  fs.writeFileSync(archivo, `${JSON.stringify(avisados, null, 2)}\n`);

  const titulo = (falla) => {
    if (siguen.includes(falla)) return 'Un dia despues sigue fallando';
    if (falla.endsWith('+')) return 'Ya es constante';
    return antes[falla] ? 'Volvio a fallar' : 'Falla nueva';
  };
  const tocan = [...nuevas, ...siguen];
  for (const falla of tocan) {
    console.log(anotacion('error', titulo(falla), `${falla}. Que fallo se lee arriba, en el registro de ese paso.`));
  }
  for (const falla of repetidas) {
    console.log(anotacion('warning', 'Sigue fallando, ya avisado', `${falla}, avisado el ${antes[falla]}.`));
  }
  for (const falla of pasadas) {
    console.log(anotacion('notice', 'Ya no ha vuelto a fallar', `${falla}, avisado el ${antes[falla]}.`));
  }
  if (tocan.length + repetidas.length + pasadas.length === 0) console.log('Nada que avisar.');

  // Al volver a correr una, GitHub le deja el evento de la primera vez («schedule»): se nota en el intento.
  const aMano = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' || Number(process.env.GITHUB_RUN_ATTEMPT) > 1;
  process.exitCode = tocan.length > 0 || (aMano && repetidas.length > 0) ? 1 : 0;
}
