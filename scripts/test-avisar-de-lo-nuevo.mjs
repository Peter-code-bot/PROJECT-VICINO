// La alarma de .github/workflows/fallos-silenciosos.yml corre cada hora y no repite la misma falla.
//
// Se corren los pasos del flujo como estan escritos en el YAML, con sus condiciones, y los checks de
// verdad. Sin red: el fetch se sustituye antes de cargar cada uno.
//
//   node --test scripts/test-avisar-de-lo-nuevo.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { huella, repartir, sinLoQueCambia } from './lib/avisos.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLUJO = fs.readFileSync(path.join(RAIZ, '.github/workflows/fallos-silenciosos.yml'), 'utf8').replaceAll('\r', '');
const HORA = 60 * 60 * 1000;

const PASOS = FLUJO.split(/^ {6}- /m).slice(1).map((texto) => ({
  id: /^ {8}id: (.+)$/m.exec(texto)?.[1],
  si: /^ {8}if: \$\{\{ (.+) \}\}$/m.exec(texto)?.[1],
  sigue: /^ {8}continue-on-error: true$/m.test(texto),
  orden: /^ {8}run: node (.+)$/m.exec(texto)?.[1].split(' '),
  recibeLosPasos: /^ {10}PASOS: \$\{\{ toJSON\(steps\) \}\}$/m.test(texto),
}));

/** Lo que contesta la base: solo las filas que caben en el LIMIT de la consulta. */
const base = ({ token = 200, fallos = [], corruptas = 0 }) => `
  const { fallos, token, corruptas } = ${JSON.stringify({ token, fallos, corruptas })};
  globalThis.fetch = async (_url, { body }) => {
    const { query } = JSON.parse(body);
    const filas = query.includes('status_code') ? fallos.slice(0, Number(/LIMIT (\\d+)/.exec(query)[1]))
      : query.includes('count(*) AS n') ? [{ n: 90, desde: 'antes', hasta: 'ahora' }]
      : query.includes('FFFD') ? [{ donde: 'tabla.columna', filas: corruptas }] : [{ ok: 1 }];
    return new Response(JSON.stringify(token === 200 ? filas : { message: 'no' }), { status: token });
  };`;

/** Una corrida del flujo en `carpeta`, que es lo que la memoria guarda de una a otra. */
function corrida(carpeta, { evento = 'schedule', intento = 1, credencial = 'success', ...datos } = {}) {
  const pasos = {};
  const salida = [];
  for (const { id, si, sigue, orden, recibeLosPasos } of PASOS) {
    if (!id && !orden) continue;
    const pide = /^steps\.(\w+)\.outcome == 'success'$/.exec(si ?? '')?.[1];
    assert.ok(!si || pide, `esta prueba no entiende «${si}»`);
    if (pide && pasos[pide]?.outcome !== 'success') {
      pasos[id] = { outcome: 'skipped', outputs: {} };
      continue;
    }
    let codigo = credencial === 'success' ? 0 : 1;
    const deja = path.join(carpeta, 'output');
    fs.writeFileSync(deja, '');
    if (orden) {
      const [guion, ...argumentos] = orden;
      const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(base(datos))}`, path.join(RAIZ, guion), ...argumentos], {
        cwd: carpeta,
        encoding: 'utf8',
        env: {
          ...process.env,
          VICINO_SUPABASE_PAT: '',
          SUPABASE_ACCESS_TOKEN: 'falso',
          GITHUB_ACTIONS: 'true',
          GITHUB_EVENT_NAME: evento,
          GITHUB_RUN_ATTEMPT: String(intento),
          GITHUB_OUTPUT: deja,
          PASOS: recibeLosPasos ? JSON.stringify(pasos) : '',
        },
      });
      codigo = r.status;
      salida.push(r.stdout, r.stderr);
    }
    const huellas = /^huellas=(.*)$/m.exec(fs.readFileSync(deja, 'utf8'))?.[1];
    if (id) pasos[id] = { outcome: codigo === 0 ? 'success' : 'failure', outputs: huellas ? { huellas } : {} };
    if (codigo !== 0 && !sigue) return { rojo: true, salida: salida.join('') };
  }
  return { rojo: false, salida: salida.join('') };
}

function enCarpeta(cuerpo) {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'avisados-'));
  try {
    cuerpo(carpeta);
  } finally {
    fs.rmSync(carpeta, { recursive: true, force: true });
  }
}

/** Como si lo guardado fuera de hace `ms`. */
function envejecer(carpeta, ms) {
  const archivo = path.join(carpeta, 'avisados.json');
  const avisados = Object.entries(JSON.parse(fs.readFileSync(archivo, 'utf8')));
  assert.ok(avisados.length > 0, 'no se guardo nada');
  fs.writeFileSync(archivo, JSON.stringify(Object.fromEntries(avisados.map(([falla, cuando]) => [falla, new Date(Date.parse(cuando) - ms).toISOString()]))));
}

/** Cuando paso: la ultima cifra del id es la hora, y las de antes, el minuto. */
const cuandoPaso = (id) => `2027-01-01T0${id % 10}:${String(Math.floor(id / 10) % 60).padStart(2, '0')}:00Z`;
const agotado = (id) => ({ id, status_code: null, timed_out: true, error_msg: `Timeout of 30000 ms reached. Total time: ${30000 + id}.5 ms`, cuerpo: '', created: cuandoPaso(id) });
const error500 = (id) => ({ id, status_code: 500, timed_out: false, error_msg: null, cuerpo: `{"error":"no salio","id":"${id}a-b1"}`, created: '2027-01-01T01:00:00Z' });

test('la misma falla avisa al aparecer y un dia despues, no cada hora', () => enCarpeta((carpeta) => {
  const primera = corrida(carpeta, { fallos: [agotado(1)] });
  assert.equal(primera.rojo, true);
  assert.match(primera.salida, /^::error title=Falla nueva::respuestas:/m);

  envejecer(carpeta, HORA);
  const siguiente = corrida(carpeta, { fallos: [agotado(21), agotado(11), agotado(1)] });
  assert.equal(siguiente.rojo, false, siguiente.salida);
  assert.match(siguiente.salida, /^::warning title=Sigue fallando%2C ya avisado::respuestas:/m);
  assert.match(siguiente.salida, /y 2 mas desde/);

  // Quien lo corre a mano quiere saber como esta, no si ya se dijo.
  assert.equal(corrida(carpeta, { fallos: [agotado(3)], evento: 'workflow_dispatch' }).rojo, true);

  envejecer(carpeta, 23 * HORA);
  const otroDia = corrida(carpeta, { fallos: [agotado(9)] });
  assert.equal(otroDia.rojo, true);
  assert.match(otroDia.salida, /Un dia despues sigue fallando/);
}));

test('un tropiezo que se vuelve constante avisa otra vez, y solo una', () => enCarpeta((carpeta) => {
  const avisa = (...fallos) => corrida(carpeta, { fallos }).rojo;
  assert.equal(avisa(agotado(1)), true);
  envejecer(carpeta, 3 * HORA);
  assert.equal(avisa(agotado(2), agotado(11), agotado(1)), false, 'en dos horas distintas todavia es un tropiezo');
  const enTresHoras = corrida(carpeta, { fallos: [agotado(3), agotado(2), agotado(1)] });
  assert.equal(enTresHoras.rojo, true, 'en tres horas distintas ya no');
  assert.match(enTresHoras.salida, /^::error title=Ya es constante::respuestas:/m);

  // Baja y vuelve a subir sin que la falla se vaya del todo: ya se dijo.
  assert.equal(avisa(agotado(3), agotado(2)), false);
  assert.equal(avisa(agotado(4), agotado(3), agotado(2)), false);

  // Al otro dia toca un recordatorio, no uno por el tropiezo y otro por lo constante.
  const siguen = [agotado(6), agotado(5), agotado(4)];
  envejecer(carpeta, 21 * HORA);
  assert.equal(avisa(...siguen), false);
  envejecer(carpeta, 3 * HORA);
  assert.equal(avisa(...siguen), true);
  assert.equal(avisa(...siguen), false);
  // Ni aunque a la hora del recordatorio haya bajado y despues vuelva a subir.
  envejecer(carpeta, 24 * HORA);
  assert.equal(avisa(agotado(6), agotado(5)), true);
  assert.equal(avisa(agotado(7), ...siguen), false);
}));

test('cien veces en la misma hora tampoco es un tropiezo', () => enCarpeta((carpeta) => {
  const enUnaHora = Array.from({ length: 100 }, (_, i) => agotado(10 * i + 1));
  assert.equal(corrida(carpeta, { fallos: enUnaHora.slice(0, 1) }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: enUnaHora.slice(0, 99) }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: enUnaHora }).rojo, true);
}));

test('volver a correrla dice como esta ahora, no si ya se aviso', () => enCarpeta((carpeta) => {
  assert.equal(corrida(carpeta, { fallos: [error500(1)] }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: [error500(1)], intento: 2 }).rojo, true, 'la falla sigue ahi');
  assert.equal(corrida(carpeta, { intento: 3 }).rojo, false, 'ya no hay ninguna');
}));

test('otra falla avisa aunque la primera siga y sea la que mas se repite', () => enCarpeta((carpeta) => {
  const muchas = Array.from({ length: 60 }, (_, i) => agotado(i + 1));
  assert.equal(corrida(carpeta, { fallos: muchas }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: muchas }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: [...muchas, error500(1)] }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: [...muchas, error500(2)], corruptas: 0 }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 1 }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 1 }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 2 }).rojo, true, 'una fila corrupta mas es otra falla');
}));

test('si se arregla y vuelve, avisa otra vez', () => enCarpeta((carpeta) => {
  assert.equal(corrida(carpeta, { fallos: [error500(1)] }).rojo, true);
  assert.equal(corrida(carpeta).rojo, false);
  assert.equal(corrida(carpeta, { fallos: [error500(2)] }).rojo, true);
}));

test('sin poder mirar tambien avisa una vez, y no olvida lo que ya se habia avisado', () => enCarpeta((carpeta) => {
  assert.equal(corrida(carpeta, { fallos: [error500(1)] }).rojo, true);
  const rechazado = corrida(carpeta, { token: 401 });
  assert.equal(rechazado.rojo, true);
  assert.match(rechazado.salida, /^::error title=SUPABASE_ACCESS_TOKEN rechazado/m);
  assert.equal(corrida(carpeta, { token: 401 }).rojo, false);
  assert.equal(corrida(carpeta, { token: 503 }).rojo, true, 'no poder comprobar el token no es lo mismo que un token rechazado');
  assert.equal(corrida(carpeta, { fallos: [error500(2)] }).rojo, false, 'un token que fallo un rato no es noticia de lo demas');
  assert.equal(corrida(carpeta, { credencial: 'failure' }).rojo, true);
  assert.equal(corrida(carpeta, { credencial: 'failure' }).rojo, false);
}));

test('lo que se guarda no dice que fallo', () => enCarpeta((carpeta) => {
  corrida(carpeta, { fallos: [error500(1)], corruptas: 1 });
  const guardado = Object.entries(JSON.parse(fs.readFileSync(path.join(carpeta, 'avisados.json'), 'utf8')));
  assert.equal(guardado.length, 2);
  for (const [falla, cuando] of guardado) {
    assert.match(falla, /^[a-z]+:[0-9a-f]{16}$/);
    assert.equal(new Date(cuando).toISOString(), cuando);
  }
}));

test('si no se sabe como acabaron los checks, no se aprueba', () => {
  for (const pasos of ['', '{}', 'null', '{"token":{"outcome":"skipped"}}']) {
    const r = spawnSync(process.execPath, [path.join(RAIZ, 'scripts/avisar-de-lo-nuevo.mjs'), 'avisados.json'], { cwd: os.tmpdir(), env: { ...process.env, PASOS: pasos }, encoding: 'utf8' });
    assert.equal(r.status, 2, `${pasos}: ${r.stdout}${r.stderr}`);
  }
});

test('una memoria rota o con fecha de mañana no calla nada', () => {
  const pasos = { respuestas: { outcome: 'failure', outputs: { huellas: 'a' } } };
  const ahora = Date.now();
  for (const cuando of ['', 'ayer', 7, null, new Date(ahora + HORA).toISOString()]) {
    assert.deepEqual(repartir(pasos, { 'respuestas:a': cuando }, ahora).nuevas, ['respuestas:a'], String(cuando));
  }
  assert.deepEqual(repartir(pasos, { 'respuestas:a': new Date(ahora - HORA).toISOString() }, ahora).nuevas, []);
});

test('la huella no cambia con los ids, las horas ni los milisegundos, y si con lo demas', () => {
  const de = (f) => huella(f.status_code, f.timed_out, sinLoQueCambia(f.error_msg), sinLoQueCambia(f.cuerpo));
  assert.equal(de(agotado(1)), de(agotado(2)));
  assert.equal(de(error500(1)), de(error500(2)));
  assert.notEqual(de(error500(1)), de({ ...error500(1), status_code: 401 }));
  assert.notEqual(de(error500(1)), de({ ...error500(1), cuerpo: '{"error":"otra cosa"}' }));
});

test('el flujo se pide cada hora, fuera del minuto en punto, y guarda lo avisado tambien cuando avisa', () => {
  const [, minuto] = /- cron: "(\d+) \* \* \* \*"/.exec(FLUJO) ?? [];
  assert.ok(Number(minuto) > 0, 'el cron ya no es cada hora, o quedo en punto');
  assert.deepEqual([...FLUJO.matchAll(/^ {10}path: (.+)$/gm)].map(([, ruta]) => ruta), ['avisados.json', 'avisados.json']);
  assert.equal(PASOS.find(({ recibeLosPasos }) => recibeLosPasos)?.orden.at(-1), 'avisados.json');
  assert.match(FLUJO, /if: \$\{\{ !cancelled\(\) .*\}\}\n {8}uses: actions\/cache\/save@/);
});
