#!/usr/bin/env node
/**
 * Lee lo unico que sabe de verdad si las llamadas salientes funcionan.
 *
 *   node scripts/check-fallos-silenciosos.mjs
 *
 * POR QUE EXISTE
 *
 * pg_cron marca un trabajo como 'succeeded' en cuanto ENCOLA el POST. No mira
 * la respuesta. Asi que un endpoint que devuelva 401, 500 o que agote el tiempo
 * de espera aparece como exito en cron.job_run_details, y no hay ninguna
 * alerta. Este proyecto ya pago esa lección: los avisos de citas y los push
 * llevaban tiempo sin llegar y el panel decia que todo iba bien.
 *
 * La unica evidencia real vive en net._http_response, y pg_net la borra a las 6
 * horas. GitHub se salta muchas corridas de este script, asi que la base guarda
 * cada hora lo que fallo (vigilancia_privada.respuestas_por_hora, migracion
 * 20261231001200). Aqui se leen las ultimas 24 horas: lo guardado, y de pg_net
 * solo lo que llego despues.
 *
 * LIMITE HONESTO, DICHO AQUI PARA QUE NADIE SE CONFIE
 *
 * net.http_request_queue se vacia cuando la peticion se completa, asi que la
 * URL de destino ya no esta cuando llega la respuesta. En la practica el
 * CUERPO suele delatar el endpoint -- comprobado: se distinguen
 * send-appointment-reminders por sus reminders_1d/reminders_1h y
 * purge-verification-documents por sus *_purged -- y por eso el script lo
 * imprime recortado, y sin decir de quien era porque el registro de Actions es
 * publico. Pero eso es una pista, no una identificacion: una funcion
 * que devuelva 401 antes de escribir nada en el cuerpo saldria aqui sin
 * nombre.
 *
 * La identificacion de verdad exige guardar el id que devuelve net.http_post
 * junto al nombre del trabajo en el momento de encolar, y eso son cinco
 * funciones tocadas. Queda anotado, no hecho.
 *
 * Por lo mismo, dos funciones que fallan con el mismo texto son aqui la misma
 * falla. Si la primera fue un tropiezo, la otra avisa en cuanto es constante; si
 * la primera ya lo era, la otra espera al recordatorio del dia.
 *
 * En 24 horas cabe lo que ya se arreglo y lo que volvio a fallar. Por eso de cada
 * falla se dice tambien si ya paso y cuando empezo lo de ahora: scripts/lib/avisos.mjs
 * no repite lo primero, y de lo segundo avisa otra vez. Y si algo se quedo sin mirar
 * (falta la tabla, la base dejo de guardar, o estuvo parada mas de lo que pg_net
 * conserva), o si ya no contesta nadie, se dice y se falla.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { constante, dejarHuellas, huella, sinLoQueCambia } from './lib/avisos.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_REF = 'oxxdkwywprkfghhbnoto';
const ENDPOINT = `https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`;
const GUARDADO = 'vigilancia_privada.respuestas_por_hora';
/**
 * Con estas horas sin fallar, algo ya paso; si falla despues, es que volvio. Seis y media y no seis:
 * expire-confirmations-6h llama cada seis, y si falla siempre no es que vuelva cuatro veces al dia.
 */
const HORAS_SIN_FALLAR = 6.5;
const HORA_MS = 60 * 60 * 1000;

const leerToken = () => {
  const delEntorno = process.env.VICINO_SUPABASE_PAT || process.env.SUPABASE_ACCESS_TOKEN;
  if (delEntorno) return delEntorno.trim();
  const archivo = path.join(REPO_ROOT, '.env');
  if (fs.existsSync(archivo)) {
    const linea = fs
      .readFileSync(archivo, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('SUPABASE_ACCESS_TOKEN='));
    if (linea) return linea.slice('SUPABASE_ACCESS_TOKEN='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
};

const consultar = async (token, sql) => {
  const r = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  if (!r.ok) throw new Error(`Management API ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

/**
 * Lo guardado llega hasta la ultima hora completa, y de pg_net se lee solo de ahi en adelante: asi
 * ninguna respuesta se cuenta dos veces. Sin la tabla se lee todo lo que pg_net conserva.
 *
 * De las fallas se lee toda la semana guardada, solo para saber si lo de hoy ya venia de antes. Y
 * `se_mira_desde` es desde cuando no falta ninguna hora: una que nadie miro no es una sin fallas.
 */
const consultas = (hayTabla) => {
  const horas = hayTabla
    ? `SELECT desde, hasta, respuestas, fallas FROM ${GUARDADO} WHERE tropiezo IS NULL`
    : `SELECT now() AS desde, now() AS hasta, 0 AS respuestas, '[]'::jsonb AS fallas WHERE false`;
  const sinGuardar = `created >= coalesce((SELECT max(hasta) FROM horas), '-infinity')`;
  return {
    // Nunca se selecciona la columna `headers`: lleva el Authorization Bearer de
    // la peticion original.
    fallos: `
      WITH horas AS (${horas}), fallos AS (
        SELECT f.*
          FROM horas, jsonb_to_recordset(fallas) AS f(status_code integer, timed_out boolean, error_msg text,
                                                      cuerpo text, cuantas integer, primera timestamptz, ultima timestamptz)
        UNION ALL
        (SELECT status_code, timed_out, error_msg, left(coalesce(content, ''), 160), 1, created, created
           FROM net._http_response
          WHERE ${sinGuardar}
            AND (status_code IS NULL
                 OR status_code NOT BETWEEN 200 AND 299
                 OR timed_out
                 OR error_msg IS NOT NULL)
          ORDER BY created DESC
          LIMIT 1000))
      SELECT *, ultima > now() - interval '${HORAS_SIN_FALLAR} hours' AS sigue, ultima > now() - interval '24 hours' AS de_hoy
        FROM fallos
       ORDER BY ultima DESC;`,
    // Un hueco es una hora guardada que empieza despues de donde acabo la anterior. Y tres horas sin que
    // nadie conteste no son calma: cada hora salen tres llamadas, a las :00, :07 y :30.
    total: `
      WITH horas AS (${horas}), tramos AS (
        SELECT desde, hasta, respuestas, hasta AS guardado, lag(hasta) OVER (ORDER BY hasta) AS anterior FROM horas
        UNION ALL
        SELECT greatest((SELECT max(hasta) FROM horas), now() - interval '6 hours'), max(created), count(*), NULL,
               (SELECT max(hasta) FROM horas)
          FROM net._http_response WHERE ${sinGuardar})
      SELECT coalesce(sum(respuestas), 0)::integer AS n, min(desde) AS desde,
             max(hasta) FILTER (WHERE respuestas > 0) AS hasta, max(guardado) AS guardado,
             coalesce(max(guardado) < now() - interval '3 hours', true) AS parada,
             coalesce(max(hasta) FILTER (WHERE respuestas > 0) < now() - interval '3 hours', true) AS callada,
             coalesce(jsonb_agg(format('%s a %s', anterior, desde)) FILTER (WHERE guardado IS NOT NULL AND desde > anterior), '[]') AS huecos,
             (SELECT max(desde) FROM tramos WHERE desde IS DISTINCT FROM anterior) AS se_mira_desde
        FROM tramos
       WHERE hasta > now() - interval '24 hours';`,
  };
};

/** Lo que nadie miro, y si ya nadie contesta. Tampoco se aprueba, y cada cosa lleva su huella como una falla mas. */
const loQueFaltaPorMirar = (hayTabla, { hasta, guardado, parada, callada, huecos }) => {
  const sinTabla = `No existe ${GUARDADO}: falta aplicar la migracion 20261231001200.\n` +
    'Aqui solo se leyo lo que pg_net conserva, que son 6 horas.';
  const sinGuardar = `La base lleva mas de 3 horas sin guardar lo que fallo: ${guardado ? `llega a ${guardado}` : 'no hay nada en 24 horas'}.\n` +
    `Mira por que en la columna tropiezo de ${GUARDADO}, y en\n` +
    'cron.job_run_details lo que dejo vicino-guardar-respuestas-que-fallaron.';
  const nadieContesta = `${hasta ? `Nadie contesta desde ${hasta}` : 'No hay ninguna respuesta registrada'}, y cada hora hay varias llamadas programadas.\n` +
    'No es que todo vaya bien: es que no sale ninguna. Revisa pg_cron, pg_net,\n' +
    'cron.job_run_details y que el secreto del vault siga estando.';
  return [
    ...(hayTabla ? [] : [{ falla: huella('sin tabla'), mensaje: sinTabla }]),
    ...(hayTabla && parada ? [{ falla: huella('sin guardar'), mensaje: sinGuardar }] : []),
    ...(callada ? [{ falla: huella('nadie contesta'), mensaje: nadieContesta }] : []),
    ...huecos.map((hueco) => ({
      falla: huella('hueco', hueco),
      mensaje: `De ${hueco} no se guardo nada: la base estuvo parada, y pg_net ya lo borro.\n` +
        'Lo que fallo ahi solo se vio si esta alarma corrio en esas horas.',
      yaPaso: true,
    })),
  ];
};

/** Una funcion puede contestar con el id o el correo de alguien: para saber cual fallo no hacen falta. */
const sinDecirDeQuien = (texto) =>
  String(texto)
    .replace(/[0-9a-f]{8}-[0-9a-f-]+/gi, '<id>')
    .replace(/[^\s"'<>]+@[^\s"'<>]+/g, '<correo>')
    .replace(/\s+/g, ' ');

/** De lo guardado viene un renglon por hora y falla, con cuantas fueron; de pg_net, uno por respuesta. */
const cuantasSon = (veces) => veces.reduce((suma, { cuantas }) => suma + cuantas, 0);

/**
 * Fallar en tres horas distintas ya no es un tropiezo. Cien veces, tampoco: en una caida grande las
 * mil filas de la consulta no alcanzan para ver tres horas. Solo cuenta lo de ahora: tres tropiezos
 * sueltos en un dia no son una caida, y darlos por constantes taparia la que venga despues.
 */
const esConstante = (veces) => {
  const deAhora = veces.filter(({ sigue }) => sigue);
  return cuantasSon(deAhora) >= 100 || new Set(deAhora.map(({ ultima }) => String(ultima).slice(0, 13))).size >= 3;
};

/**
 * Cuando empezo lo de ahora: la primera falla despues de HORAS_SIN_FALLAR. Si antes de ella no se han
 * mirado tantas horas, puede que ya viniera fallando: no se sabe, y no contesta. Las veces van de la
 * ultima a la primera.
 */
const empezo = (veces, seMiraDesde) => {
  const inicio = veces.find(({ primera }, i) => {
    const anterior = Math.max(Date.parse(seMiraDesde), Date.parse(veces[i + 1]?.ultima ?? seMiraDesde));
    return Date.parse(primera) - anterior >= HORAS_SIN_FALLAR * HORA_MS;
  });
  return inicio && Date.parse(inicio.primera);
};

const main = async () => {
  const token = leerToken();
  if (!token) {
    // Salir en verde sin haber mirado es el fallo silencioso que este script
    // viene a cazar. Se sale con 2, que no es exito.
    console.error(
      'No hay SUPABASE_ACCESS_TOKEN, asi que este script NO COMPROBO NADA.\n' +
        'Sale con 2 a proposito: un check que aprueba sin mirar es peor que no tenerlo.',
    );
    process.exit(2);
  }

  const [{ hay_tabla: hayTabla }] = await consultar(token, `SELECT to_regclass('${GUARDADO}') IS NOT NULL AS hay_tabla;`);
  const sql = consultas(hayTabla);
  const leidas = await consultar(token, sql.fallos);
  const fallos = leidas.filter((f) => f.de_hoy);
  const [total] = await consultar(token, sql.total);
  const sinMirar = loQueFaltaPorMirar(hayTabla, total);

  const { n } = total;
  console.log(`Respuestas salientes en las ultimas 24 horas: ${n}`);
  if (n > 0) {
    console.log(`  desde ${total.desde}`);
    console.log(`  hasta ${total.hasta}`);
  }
  for (const { mensaje } of sinMirar) console.error(`\n${mensaje}`);

  if (fallos.length + sinMirar.length === 0) {
    console.log(`\nLas ${n} respuestas son 2xx, sin timeouts y sin error_msg.`);
    return;
  }

  // Una linea por falla y no por respuesta: una que se repite cada minuto no puede
  // esconder a otra que paso una sola vez.
  const cual = (f) => huella(f.status_code, f.timed_out, sinLoQueCambia(f.error_msg), sinLoQueCambia(f.cuerpo));
  const porFalla = Map.groupBy(fallos, cual);
  const deLaSemana = Map.groupBy(leidas, cual);
  const empezaron = [...porFalla.keys()].flatMap((falla) => {
    const inicio = empezo(deLaSemana.get(falla), total.se_mira_desde);
    return inicio ? [`${falla}@${inicio}`] : [];
  });
  const yaPasaron = [...porFalla].filter(([, veces]) => !veces.some(({ sigue }) => sigue)).map(([falla]) => falla);
  dejarHuellas(
    [
      ...[...porFalla].flatMap(([falla, veces]) => (esConstante(veces) ? [falla, constante(falla)] : [falla])),
      ...sinMirar.map(({ falla }) => falla),
    ],
    [...yaPasaron, ...sinMirar.filter(({ yaPaso }) => yaPaso).map(({ falla }) => falla)],
    empezaron,
  );

  if (fallos.length > 0) {
    console.error(`\n${cuantasSon(fallos)} respuesta(s) NO fueron un exito, ${porFalla.size} distinta(s):\n`);
    for (const veces of porFalla.values()) {
      const [f] = veces;
      const anteriores = cuantasSon(veces) - 1;
      const [primera] = veces.map((v) => v.primera).sort();
      console.error(
        `  status=${f.status_code ?? 'null'}  timeout=${f.timed_out}  ${f.ultima}` +
          (anteriores > 0 ? `  y ${anteriores} mas desde ${primera}` : ''),
      );
      if (f.error_msg) console.error(`     error: ${sinDecirDeQuien(f.error_msg)}`);
      if (f.cuerpo) console.error(`     cuerpo: ${sinDecirDeQuien(f.cuerpo)}`);
    }
    console.error(
      '\nRecuerda que pg_cron habra marcado estos trabajos como succeeded: solo mira\n' +
        'si consiguio encolar el POST, no lo que contesto el otro lado.\n' +
        'Si acabas de arreglar algo, mira la hora: lo de antes sigue saliendo 24 horas.',
    );
  }
  process.exit(1);
};

main().catch((e) => {
  process.stderr.write(e.message + '\n');
  process.exit(1);
});
