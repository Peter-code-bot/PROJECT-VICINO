// La alarma de .github/workflows/fallos-silenciosos.yml corre cada hora y no repite la misma falla.
//
// Se corren los pasos del flujo como estan escritos en el YAML, con sus condiciones, y los checks de
// verdad. Sin red: el fetch se sustituye antes de cargar cada uno. El reloj tambien lo pone la prueba.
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
/** «2 13:05» es el segundo dia, a las 13:05. */
const momento = (hora) => (typeof hora === 'number' ? hora : Date.parse(`2027-01-0${hora.replace(' ', 'T')}Z`));

const PASOS = FLUJO.split(/^ {6}- /m).slice(1).map((texto) => ({
  id: /^ {8}id: (.+)$/m.exec(texto)?.[1],
  si: /^ {8}if: \$\{\{ (.+) \}\}$/m.exec(texto)?.[1],
  sigue: /^ {8}continue-on-error: true$/m.test(texto),
  orden: /^ {8}run: node (.+)$/m.exec(texto)?.[1].split(' '),
  recibeLosPasos: /^ {10}PASOS: \$\{\{ toJSON\(steps\) \}\}$/m.test(texto),
}));

/**
 * Lo que contesta la base a esa hora, de todo lo que ha fallado hasta entonces. Las horas y el LIMIT son los de la consulta;
 * que junte bien lo guardado con lo de ahora lo prueba scripts/test-respuestas-que-fallaron-sql.ts, contra Postgres. `limpieza` es
 * como va la de «Mis redes», nada si su migracion no esta aplicada; `captura`, lo que fallo de las metricas; `rota`, un trozo de la consulta que la base no acepta.
 */
const contesta = (query, { ahora, fallos, corruptas, hayTabla, parada, callada, huecos, limpieza, atrasadas, captura }) => {
  if (query.includes('metricas_privadas.salud')) return captura;
  if (query.includes('job_run_details')) return limpieza ? [limpieza] : [];
  if (query.includes('solicitudes_de_borrado')) return [{ atrasadas }];
  if (query.includes('to_regclass')) return [{ hay_tabla: hayTabla }];
  if (query.includes('AS huecos')) {
    return [{ n: 90, desde: 'antes', hasta: 'hace un rato', guardado: 'hace rato', parada, callada, huecos, se_mira_desde: '2026-12-26T00:00:00Z' }];
  }
  if (query.includes('status_code')) {
    const texto = (ms) => new Date(ms).toISOString();
    const despuesDe = (columna) => ahora - Number(new RegExp(`interval '([\\d.]+) hours' AS ${columna}`).exec(query)[1]) * 3600000;
    return fallos
      .filter(({ ultima }) => ultima <= ahora)
      .sort((a, b) => b.ultima - a.ultima)
      .slice(0, Number(/LIMIT (\d+)/.exec(query)[1]))
      .map((f) => ({ ...f, primera: texto(f.primera), ultima: texto(f.ultima), sigue: f.ultima > despuesDe('sigue'), de_hoy: f.ultima > despuesDe('de_hoy') }));
  }
  return query.includes('FFFD') ? [{ donde: 'tabla.columna', filas: corruptas }] : [{ ok: 1 }];
};
const base = ({ ahora, token = 200, fallos = [], corruptas = 0, hayTabla = true, parada = !hayTabla, callada = false, huecos = [], limpieza = null, atrasadas = false, captura = [], rota = null }) => `
  const contesta = ${contesta};
  const datos = ${JSON.stringify({ ahora, token, fallos, corruptas, hayTabla, parada, callada, huecos, limpieza, atrasadas, captura, rota })};
  Date.now = () => datos.ahora;
  globalThis.fetch = async (_url, { body }) => {
    const { query } = JSON.parse(body);
    const status = datos.rota && query.includes(datos.rota) ? 400 : datos.token;
    return new Response(JSON.stringify(status === 200 ? contesta(query, datos) : { message: 'no' }), { status });
  };`;

/** Una corrida del flujo en `carpeta`, que es lo que la memoria guarda de una a otra. */
function corrida(carpeta, { a = '1 12:17', evento = 'schedule', intento = 1, credencial = 'success', ...datos } = {}) {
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
      const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(base({ ...datos, ahora: momento(a) }))}`, path.join(RAIZ, guion), ...argumentos], {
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
    const outputs = Object.fromEntries([...fs.readFileSync(deja, 'utf8').matchAll(/^(\w+)=(.*)$/gm)].map(([, nombre, valor]) => [nombre, valor]));
    if (id) pasos[id] = { outcome: codigo === 0 ? 'success' : 'failure', outputs };
    if (codigo !== 0 && !sigue) return { rojo: true, salida: salida.join('') };
  }
  return { rojo: false, salida: salida.join('') };
}

function enCarpeta(cuerpo) {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'avisados-'));
  try {
    return cuerpo(carpeta);
  } finally {
    fs.rmSync(carpeta, { recursive: true, force: true });
  }
}

/** La alarma corre a esas horas, una tras otra: en cuales se puso en rojo, y con que titulos. */
const rojos = (fallos, horas) => enCarpeta((carpeta) => horas.flatMap((a) => {
  const { rojo, salida } = corrida(carpeta, { a, fallos });
  return rojo ? [`${a} ${[...new Set([...salida.matchAll(/^::error title=(.+?)::/gm)].map(([, titulo]) => titulo))].join(', ')}`] : [];
}));

const una = (hora, falla) => ({ ...falla, cuantas: 1, primera: momento(hora), ultima: momento(hora) });
/** Los ids y los milisegundos cambian cada vez. */
const cifra = (hora) => (momento(hora) / 1000) % 9973;
const agotado = (hora) => una(hora, { status_code: null, timed_out: true, error_msg: `Timeout of 30000 ms reached. Total time: ${30000 + cifra(hora)}.5 ms`, cuerpo: '' });
const error500 = (hora) => una(hora, { status_code: 500, timed_out: false, error_msg: null, cuerpo: `{"error":"no salio","id":"${cifra(hora)}a-b1"}` });
/** La misma falla cada tanto, de un momento a otro. */
const seguido = (falla, desde, hasta, cada = HORA) =>
  Array.from({ length: Math.floor((momento(hasta) - momento(desde)) / cada) + 1 }, (_, i) => falla(momento(desde) + i * cada));

test('la misma falla avisa al aparecer y un dia despues, no cada hora', () => enCarpeta((carpeta) => {
  // Cada 5 horas: no para, y no llega a constante.
  const fallos = [agotado('1 01:10'), agotado('1 01:20'), ...seguido(agotado, '1 01:00', '2 06:00', 5 * HORA)];
  const primera = corrida(carpeta, { a: '1 01:05', fallos });
  assert.equal(primera.rojo, true);
  assert.match(primera.salida, /^::error title=Falla nueva::respuestas:/m);

  const siguiente = corrida(carpeta, { a: '1 02:17', fallos });
  assert.equal(siguiente.rojo, false, siguiente.salida);
  assert.match(siguiente.salida, /^::warning title=Sigue fallando%2C ya avisado::respuestas:/m);
  assert.match(siguiente.salida, /y 2 mas desde/);

  // Quien lo corre a mano quiere saber como esta, no si ya se dijo.
  assert.equal(corrida(carpeta, { a: '1 02:20', fallos, evento: 'workflow_dispatch' }).rojo, true);

  assert.equal(corrida(carpeta, { a: '2 01:00', fallos }).rojo, false);
  const otroDia = corrida(carpeta, { a: '2 01:17', fallos });
  assert.equal(otroDia.rojo, true);
  assert.match(otroDia.salida, /^::error title=Un dia despues sigue fallando::respuestas:/m);
}));

test('un tropiezo que se vuelve constante avisa otra vez, y solo una', () => {
  const fallos = [...seguido(agotado, '1 01:00', '1 03:00'), ...seguido(agotado, '1 08:00', '2 20:00'), ...seguido(agotado, '3 00:30', '3 04:30', 2 * HORA)];
  assert.deepEqual(rojos(fallos, [
    // En dos horas distintas todavia es un tropiezo; en tres, ya no.
    '1 01:17', '1 02:17', '1 03:17',
    // Baja a dos y vuelve a subir sin haber parado: ya se dijo.
    '1 08:40', '1 09:17',
    // Al otro dia toca un recordatorio, no uno por el tropiezo y otro por lo constante.
    '2 03:10', '2 03:20', '2 03:30',
    // Ni aunque a la hora del recordatorio haya bajado y despues vuelva a subir.
    '3 03:20', '3 04:45',
  ]), ['1 01:17 Falla nueva', '1 03:17 Ya es constante', '2 03:20 Un dia despues sigue fallando', '3 03:20 Un dia despues sigue fallando']);
});

test('cien veces en la misma hora tampoco es un tropiezo', () => {
  const cienVeces = seguido(agotado, '1 01:00', '1 01:16:30', 10_000);
  assert.equal(cienVeces.length, 100);
  assert.deepEqual(rojos(cienVeces, ['1 01:00:05', '1 01:16:25', '1 01:16:35']), ['1 01:00:05 Falla nueva', '1 01:16:35 Ya es constante']);
});

test('tres tropiezos sueltos en un dia no son constantes, y la caida que viene despues si avisa', () => {
  const fallos = [...seguido(agotado, '1 00:05', '1 10:05', 5 * HORA), ...seguido(agotado, '1 13:05', '2 09:05')];
  assert.deepEqual(rojos(fallos, ['1 00:17', '1 05:17', '1 10:17', '1 13:17', '1 14:17', '1 15:17', '2 09:17']), ['1 00:17 Falla nueva', '1 14:17 Ya es constante']);
});

test('lo que la base guardo de una hora y lo que acaba de llegar son la misma falla', () => enCarpeta((carpeta) => {
  const fallos = [{ ...agotado('1 02:01'), cuantas: 98, primera: momento('1 02:00:30') }, agotado('1 03:00'), agotado('1 03:10')];
  const primera = corrida(carpeta, { a: '1 03:05', fallos });
  assert.match(primera.salida, /^99 respuesta\(s\) NO fueron un exito, 1 distinta\(s\):$/m);
  assert.match(primera.salida, /2027-01-01T03:00:00\.000Z {2}y 98 mas desde 2027-01-01T02:00:30\.000Z$/m);
  assert.equal(primera.salida.match(/^::error title=Falla nueva::/gm).length, 1);
  // Cien entre las dos ya no son un tropiezo.
  assert.match(corrida(carpeta, { a: '1 03:17', fallos }).salida, /^::error title=Ya es constante::respuestas:/m);
}));

test('lo que ya paso avisa si nadie lo habia visto, y a mano ya no es rojo', () => enCarpeta((carpeta) => {
  const fallos = [agotado('1 01:00')];
  const primera = corrida(carpeta, { a: '1 08:17', fallos });
  assert.equal(primera.rojo, true);
  assert.match(primera.salida, /^::error title=Falla nueva::respuestas:/m);

  const aMano = corrida(carpeta, { a: '1 08:20', fallos, evento: 'workflow_dispatch' });
  assert.equal(aMano.rojo, false, 'ahora ya no falla');
  assert.match(aMano.salida, /^::notice title=Ya no ha vuelto a fallar::respuestas:/m);
}));

test('lo que ya se arreglo no vuelve a avisar al otro dia', () => {
  // Al otro dia sigue en la lista, porque fallo despues del aviso.
  const caida = seguido(error500, '1 10:05', '1 14:55', HORA / 6);
  assert.deepEqual(rojos(caida, ['1 10:17', '1 12:17', '1 21:17', '2 10:17', '2 12:17', '2 13:17', '2 14:17', '2 15:17']), ['1 10:17 Falla nueva', '1 12:17 Ya es constante']);
  assert.deepEqual(rojos(['1 10:05', '1 11:05'].map(error500), ['1 10:17', '1 11:17', '2 10:17', '2 11:17']), ['1 10:17 Falla nueva']);
});

test('si se arregla y vuelve, avisa otra vez, aunque sea el mismo dia', () => {
  const caidas = [...seguido(error500, '1 00:05', '1 03:55', HORA / 6), ...seguido(error500, '1 12:05', '2 09:55', HORA / 2)];
  assert.deepEqual(
    rojos(caidas, ['1 00:17', '1 02:17', '1 03:17', '1 11:17', '1 12:17', '1 13:17', '1 14:17', '1 15:17', '2 02:17', '2 12:17']),
    ['1 00:17 Falla nueva', '1 02:17 Ya es constante', '1 12:17 Volvio a fallar', '1 14:17 Ya es constante'],
  );
  // Tambien si nadie miro entre una y otra, y la segunda ya habia acabado.
  const dosCortas = [...seguido(error500, '1 00:05', '1 03:05'), ...seguido(error500, '1 12:05', '1 15:05')];
  assert.deepEqual(rojos(dosCortas, ['1 00:17', '2 14:17', '2 15:17']), ['1 00:17 Falla nueva', '2 14:17 Volvio a fallar']);
});

test('lo que falla siempre avisa una vez al dia, corra cada cuanto corra', () => {
  // Cada 6 horas, segundos antes o segundos despues: es la misma falla, no una que vuelve cuatro veces al dia.
  const cadaSeis = ['1 00:00:00', '1 06:00:03', '1 12:00:01', '1 18:00:04', '2 00:00:02', '2 06:00:05'].map(error500);
  assert.deepEqual(rojos(cadaSeis, ['1 00:17', '1 05:17', '1 06:17', '1 12:17', '1 18:17', '2 00:17', '2 06:17']), ['1 00:17 Falla nueva', '2 00:17 Un dia despues sigue fallando']);
  // Una vez al dia: cada dia es otra vez. Tambien si esta alarma llega horas despues.
  const diaria = ['1 03:20', '2 03:19', '3 03:20'].map(error500);
  assert.deepEqual(rojos(diaria, ['1 04:17', '1 11:17', '2 03:17', '2 10:17', '2 17:17', '3 10:17']), ['1 04:17 Falla nueva', '2 10:17 Volvio a fallar', '3 10:17 Volvio a fallar']);
});

test('si algo se quedo sin mirar no se aprueba, y no tapa a las demas fallas', () => {
  for (const [datos, dice, alOtroDia] of [
    [{ hayTabla: false }, /^No existe vigilancia_privada\.respuestas_por_hora: falta aplicar la migracion/m, true],
    [{ parada: true }, /^La base lleva mas de 3 horas sin guardar lo que fallo: llega a hace rato\.$/m, true],
    [{ callada: true }, /^Nadie contesta desde hace un rato, /m, true],
    [{ huecos: ['las 8 a las 17'] }, /^De las 8 a las 17 no se guardo nada:/m, false],
  ]) {
    enCarpeta((carpeta) => {
      const primera = corrida(carpeta, datos);
      assert.equal(primera.rojo, true);
      assert.match(primera.salida, dice);
      assert.equal(corrida(carpeta, datos).rojo, false, 'avisa una vez');
      assert.equal(corrida(carpeta, { ...datos, fallos: [error500('1 12:05')] }).rojo, true, 'lo que fallo es otra cosa');
      assert.equal(corrida(carpeta, { ...datos, a: '2 13:17' }).rojo, alOtroDia, 'y otra si un dia despues sigue');
    });
    enCarpeta((carpeta) => {
      const fallos = [error500('1 12:05')];
      assert.equal(corrida(carpeta, { fallos }).rojo, true);
      assert.equal(corrida(carpeta, { ...datos, fallos }).rojo, true, 'una falla ya avisada no lo tapa');
    });
  }
});

test('volver a correrla dice como esta ahora, no si ya se aviso', () => enCarpeta((carpeta) => {
  const fallos = [error500('1 12:05')];
  assert.equal(corrida(carpeta, { fallos }).rojo, true);
  assert.equal(corrida(carpeta, { fallos, intento: 2 }).rojo, true, 'la falla sigue ahi');
  assert.equal(corrida(carpeta, { fallos, a: '1 19:17', intento: 3 }).rojo, false, 'ya paso');
  assert.equal(corrida(carpeta, { a: '1 19:20', intento: 4 }).rojo, false, 'ya no hay ninguna');
}));

test('otra falla avisa aunque la primera siga y sea la que mas se repite', () => enCarpeta((carpeta) => {
  const muchas = seguido(agotado, '1 02:00', '1 11:50', HORA / 6);
  assert.equal(corrida(carpeta, { fallos: muchas }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: muchas }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: [...muchas, error500('1 12:05')] }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: [...muchas, error500('1 12:06')], corruptas: 0 }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 1 }).rojo, true);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 1 }).rojo, false);
  assert.equal(corrida(carpeta, { fallos: muchas, corruptas: 2 }).rojo, true, 'una fila corrupta mas es otra falla');
}));

// Que la base conteste bien a cada consulta se prueba con la migracion, en scripts/test-borrar-en-las-redes-sql.ts.
test('la limpieza de «Mis redes» avisa una vez por cada cosa que le pasa; sin su migracion no hay nada que mirar', () => enCarpeta((carpeta) => {
  const avisa = (datos) => corrida(carpeta, datos).rojo;
  const bien = { programada: true, fallo: false, parada: false };
  const fallo = { ...bien, fallo: true };
  assert.equal(avisa({ limpieza: null, atrasadas: true }), false, 'sin la migracion');
  assert.equal(avisa({ limpieza: bien }), false);

  const primera = corrida(carpeta, { limpieza: fallo });
  assert.equal(primera.rojo, true);
  assert.match(primera.salida, /^::error title=Falla nueva::limpieza:/m);
  assert.match(primera.salida, /La ultima corrida fallo/);
  assert.equal(avisa({ limpieza: fallo }), false, 'ya se dijo');
  assert.equal(avisa({ limpieza: fallo, atrasadas: true }), true, 'ademas, una solicitud atrasada');
  assert.equal(avisa({ limpieza: { ...fallo, parada: true }, atrasadas: true }), true, 'ademas, dejo de correr');
  assert.equal(avisa({ limpieza: { ...fallo, parada: true }, atrasadas: true }), false, 'las tres se dijeron');

  assert.equal(avisa({ limpieza: bien }), false);
  assert.equal(avisa({ limpieza: fallo }), true, 'se arreglo y volvio a fallar');
  assert.equal(avisa({ limpieza: { programada: false, fallo: null, parada: null } }), true, 'alguien la quito de pg_cron');
  for (const rota of ['job_run_details', 'solicitudes_de_borrado']) {
    assert.equal(avisa({ limpieza: bien }), false);
    assert.equal(avisa({ limpieza: bien, rota }), true, `no se pudo preguntar por ${rota}`);
  }
}));

test('la captura de metricas avisa una vez por cada cosa que deja de contar', () => enCarpeta((carpeta) => {
  const avisa = (a, captura, datos = {}) => corrida(carpeta, { a, captura, ...datos });
  const mensaje = { metrica: 'mensaje', de_hoy: true };
  const venta = { metrica: 'venta', de_hoy: true };
  assert.equal(avisa('1 01:17', []).rojo, false);
  const primera = avisa('1 02:17', [mensaje]);
  assert.equal(primera.rojo, true);
  assert.match(primera.salida, /^::error title=Falla nueva::captura:/m);
  assert.match(primera.salida, /^ {2}mensaje: hoy$/m);
  assert.equal(avisa('1 03:17', [mensaje]).rojo, false, 'ya se dijo');
  assert.equal(avisa('1 04:17', [mensaje, venta]).rojo, true, 'ademas, las ventas');
  // Al dia siguiente ya no ha fallado: no es que siga.
  const ayer = [{ ...mensaje, de_hoy: false }, { ...venta, de_hoy: false }];
  assert.equal(avisa('2 05:17', ayer).rojo, false);
  assert.equal(avisa('2 06:17', [mensaje]).rojo, true, 'un dia despues volvio a fallar');
  assert.equal(avisa('3 01:17', []).rojo, false);
  assert.equal(avisa('3 02:17', [{ ...venta, de_hoy: false }]).rojo, true, 'fallo anoche y nadie lo habia visto');
  assert.equal(avisa('3 03:17', [], { rota: 'metricas_privadas.salud' }).rojo, true, 'no se pudo preguntar');
}));

test('sin poder mirar tambien avisa una vez, y no olvida lo que ya se habia avisado', () => enCarpeta((carpeta) => {
  assert.equal(corrida(carpeta, { fallos: [error500('1 12:05')] }).rojo, true);
  const rechazado = corrida(carpeta, { token: 401 });
  assert.equal(rechazado.rojo, true);
  assert.match(rechazado.salida, /^::error title=SUPABASE_ACCESS_TOKEN rechazado/m);
  assert.equal(corrida(carpeta, { token: 401 }).rojo, false);
  assert.equal(corrida(carpeta, { token: 503 }).rojo, true, 'no poder comprobar el token no es lo mismo que un token rechazado');
  assert.equal(corrida(carpeta, { fallos: [error500('1 12:06')] }).rojo, false, 'un token que fallo un rato no es noticia de lo demas');
  assert.equal(corrida(carpeta, { credencial: 'failure' }).rojo, true);
  assert.equal(corrida(carpeta, { credencial: 'failure' }).rojo, false);
}));

test('lo que se guarda no dice que fallo', () => enCarpeta((carpeta) => {
  corrida(carpeta, { fallos: [error500('1 12:05')], corruptas: 1 });
  const guardado = Object.entries(JSON.parse(fs.readFileSync(path.join(carpeta, 'avisados.json'), 'utf8')));
  assert.equal(guardado.length, 2);
  for (const [falla, cuando] of guardado) {
    assert.match(falla, /^[a-z]+:[0-9a-f]{16}$/);
    assert.equal(new Date(cuando).toISOString(), cuando);
  }
}));

test('el registro de Actions, que es publico, no dice de quien era', () => enCarpeta((carpeta) => {
  const cuerpo = '{"ok":false,"error":"list(\\"3F0C1D2E-1111-4222-8333-444455556666\\"): no salio\\n para ana@ejemplo.test"}';
  const falla = una('1 12:05', { status_code: 500, timed_out: false, error_msg: 'se corto en 3f0c1d2e-1111-42', cuerpo });
  const { salida } = corrida(carpeta, { fallos: [falla] });
  assert.ok(salida.includes('error: se corto en <id>\n'), salida);
  assert.ok(salida.includes(String.raw`cuerpo: {"ok":false,"error":"list(\"<id>\"): no salio\n para <correo>"}`), salida);
  assert.doesNotMatch(salida, /3f0c1d2e|ejemplo\.test/i);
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
    const { nuevas, siguen } = repartir(pasos, { 'respuestas:a': cuando }, ahora);
    assert.deepEqual([...nuevas, ...siguen], ['respuestas:a'], String(cuando));
  }
  assert.deepEqual(repartir(pasos, { 'respuestas:a': new Date(ahora - HORA).toISOString() }, ahora).repetidas, ['respuestas:a']);
});

test('la huella no cambia con los ids, las horas ni los milisegundos, y si con lo demas', () => {
  const de = (f) => huella(f.status_code, f.timed_out, sinLoQueCambia(f.error_msg), sinLoQueCambia(f.cuerpo));
  const [uno, otro] = ['1 12:05', '1 12:06'];
  assert.notDeepEqual([agotado(uno).error_msg, error500(uno).cuerpo], [agotado(otro).error_msg, error500(otro).cuerpo]);
  assert.equal(de(agotado(uno)), de(agotado(otro)));
  assert.equal(de(error500(uno)), de(error500(otro)));
  assert.notEqual(de(error500(uno)), de({ ...error500(uno), status_code: 401 }));
  assert.notEqual(de(error500(uno)), de({ ...error500(uno), cuerpo: '{"error":"otra cosa"}' }));
});

test('el flujo se pide cada hora, fuera del minuto en punto, y guarda lo avisado tambien cuando avisa', () => {
  const [, minuto] = /- cron: "(\d+) \* \* \* \*"/.exec(FLUJO) ?? [];
  assert.ok(Number(minuto) > 0, 'el cron ya no es cada hora, o quedo en punto');
  assert.deepEqual([...FLUJO.matchAll(/^ {10}path: (.+)$/gm)].map(([, ruta]) => ruta), ['avisados.json', 'avisados.json']);
  assert.equal(PASOS.find(({ recibeLosPasos }) => recibeLosPasos)?.orden.at(-1), 'avisados.json');
  assert.match(FLUJO, /if: \$\{\{ !cancelled\(\) .*\}\}\n {8}uses: actions\/cache\/save@/);
});
