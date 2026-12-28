/**
 * Las respuestas que fallaron, guardadas hora por hora (20261231001200), en PGlite: sin red, cuentas ni llaves reales.
 *
 * pg_net y pg_cron son de mentira, y el reloj lo pone la prueba. La alarma que lee lo guardado es la de verdad
 * (scripts/check-fallos-silenciosos.mjs): corre aparte, y sus consultas llegan aquí por un servidor local.
 *
 *   pnpm exec tsx scripts/test-respuestas-que-fallaron-sql.ts
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite, types } from "@electric-sql/pglite";
import { sinComentarios, sinDejarHuella, sola } from "./lib/probar-migracion";

const RAIZ = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string): Promise<string> => (await readFile(path.join(RAIZ, ruta), "utf8")).replace(/\r\n/g, "\n");
const md5 = (texto: string): string => createHash("md5").update(texto).digest("hex");

const VERSION = "20261231001200";
const MIGRACION = `supabase/migrations/${VERSION}_respuestas_que_fallaron.sql`;
const REVERSION = `docs/rollback/${VERSION}_respuestas_que_fallaron_rollback.sql`;
const TABLA = "vigilancia_privada.respuestas_por_hora";
const FUNCION = "vigilancia_privada.guardar_respuestas_que_fallaron()";
const HORA = 60 * 60 * 1000;

/** Lo que Supabase trae puesto. Lo nuevo nace abierto para todos: cada REVOKE de la migración tiene que hacer falta. */
const ENTORNO = `
  SET TIME ZONE 'UTC';
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  ALTER DEFAULT PRIVILEGES GRANT ALL ON SCHEMAS TO PUBLIC, anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO PUBLIC, anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES GRANT ALL ON FUNCTIONS TO PUBLIC, anon, authenticated, service_role;
  CREATE SCHEMA prueba; CREATE SCHEMA cron; CREATE SCHEMA net; CREATE SCHEMA supabase_migrations;
  CREATE FUNCTION prueba.ahora() RETURNS timestamptz LANGUAGE sql STABLE AS
    $$ SELECT current_setting('prueba.ahora')::timestamptz $$;
  CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text NOT NULL, command text NOT NULL);
  CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO cron.job VALUES ($1, $2, $3) ON CONFLICT (jobname) DO UPDATE SET schedule = $2, command = $3;
    SELECT 1::bigint $$;
  CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
    DELETE FROM cron.job WHERE jobname = $1; SELECT true $$;
  CREATE TABLE net._http_response (id bigint GENERATED ALWAYS AS IDENTITY, status_code integer, content_type text,
    headers jsonb, content text, timed_out boolean, error_msg text, created timestamptz NOT NULL DEFAULT now());
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);`;

const db = new PGlite();
/** La migración como está escrita, y con el reloj de la prueba en lugar del de la base. */
let escrita = "";
let migracion = "";
/** La reversión sin su BEGIN ni su COMMIT, para poder deshacerla. */
let regreso = "";
let carpeta = "";
/** Lo que la alarma le preguntó a la base. */
const preguntas: string[] = [];

/** Contesta como la API de Supabase, que manda las horas tal como las escribe Postgres. */
const servidor = createServer(async (peticion, respuesta) => {
  let cuerpo = "";
  for await (const trozo of peticion) cuerpo += trozo;
  const { query } = JSON.parse(cuerpo) as { query: string };
  preguntas.push(query);
  try {
    const { rows } = await db.query(query.replaceAll("now()", "prueba.ahora()"), [], { parsers: { [types.TIMESTAMPTZ]: (hora) => hora } });
    respuesta.writeHead(201, { connection: "close" }).end(JSON.stringify(rows));
  } catch (error) {
    respuesta.writeHead(400, { connection: "close" }).end(String(error));
  }
});

before(async () => {
  escrita = await leer(MIGRACION);
  const cuerpo = /AS \$fn\$([\s\S]*?)\$fn\$;/.exec(escrita)?.[1] ?? "";
  assert.deepEqual([escrita, cuerpo].map((sql) => sql.split("now()").length - 1), [2, 2], "solo la función mira el reloj, y dos veces");
  assert.equal(escrita.split(`'${md5(cuerpo)}'`).length - 1, 2, "el freno y la verificación llevan la huella de este cuerpo");
  const conReloj = cuerpo.replaceAll("now()", "prueba.ahora()");
  migracion = escrita.replace(cuerpo, () => conReloj).replaceAll(md5(cuerpo), md5(conReloj));
  regreso = (await leer(REVERSION)).replace(/^(BEGIN|COMMIT);$/gm, "");
  await db.exec(ENTORNO);
  await aLas("00:13");
  await db.exec(`BEGIN; ${migracion} COMMIT; DELETE FROM ${TABLA};`);
  carpeta = await mkdtemp(path.join(tmpdir(), "respuestas-"));
  servidor.listen(0, "127.0.0.1");
  await once(servidor, "listening");
});
after(async () => {
  servidor.close();
  await db.close();
  if (carpeta) await rm(carpeta, { recursive: true, force: true });
});

// --- Ayudantes ---------------------------------------------------------------------------------

const filas = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query<T>(sql, params)).rows;
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola(await filas<T>(sql, params));
/** Cada prueba deja la base como la encontró, sin ninguna hora guardada. */
const probar = (nombre: string, fn: () => Promise<void>): void => { test(nombre, () => sinDejarHuella(db, fn)); };

/** «13:13» es de hoy, 27 de diciembre; de otro día va la fecha completa. Todo en UTC. */
const momento = (hora: string): string => `${hora.includes(" ") ? hora : `2026-12-27 ${hora}`}+00`;
const ms = (hora: string): number => Date.parse(momento(hora).replace(" ", "T").replace("+00", "Z"));
/** Pone el reloj a esa hora. pg_net ya quitó lo que cumplió 6 horas. */
async function aLas(hora: string): Promise<void> {
  await db.query("SELECT set_config('prueba.ahora', $1, false)", [momento(hora)]);
  await db.exec("DELETE FROM net._http_response WHERE created < prueba.ahora() - interval '6 hours'");
}

interface Respuesta { estado: number | null; cuerpo: string | null; agotada: boolean | null; error: string | null }
const BIEN: Respuesta = { estado: 200, cuerpo: '{"ok":true}', agotada: false, error: null };
const MAL: Respuesta = { ...BIEN, estado: 500, cuerpo: '{"error":"no salio"}' };
const AGOTADA: Respuesta = { estado: null, cuerpo: null, agotada: true, error: "Timeout of 30000 ms reached. Total time: 30001.5 ms" };
/** Deja una respuesta en pg_net. En headers viaja la autorización, como en las de verdad. */
const llega = (hora: string, { estado, cuerpo, agotada, error }: Respuesta) => db.query(
  `INSERT INTO net._http_response (status_code, headers, content, timed_out, error_msg, created)
   VALUES ($1, '{"authorization": "Bearer de-mentira"}', $2, $3, $4, $5)`, [estado, cuerpo, agotada, error, momento(hora)]);

/** Corre la tarea a esa hora. */
async function guardar(hora: string): Promise<void> {
  await aLas(hora);
  await db.exec(`SELECT ${FUNCION}`);
}
/** Cada tantas horas, de un momento a otro. */
const cada = (horas: number, desde: string, hasta: string): string[] =>
  Array.from({ length: Math.floor((ms(hasta) - ms(desde)) / (horas * HORA)) + 1 }, (_, i) =>
    new Date(ms(desde) + i * horas * HORA).toISOString().slice(0, 16).replace("T", " "));
async function guardarCada(horas: number, desde: string, hasta: string): Promise<void> {
  for (const hora of cada(horas, desde, hasta)) await guardar(hora);
}

/** Lo guardado, en orden: de qué hora a qué hora, cuántas respuestas y cuántas fallaron. */
const horas = async (): Promise<string[]> => (await filas<{ h: string }>(
  `SELECT to_char(desde, 'HH24:MI') || '-' || to_char(hasta, 'HH24:MI') || ' ' || coalesce(respuestas::text, tropiezo) || '/'
          || (SELECT coalesce(sum((f ->> 'cuantas')::integer), 0) FROM jsonb_array_elements(fallas) f) AS h
     FROM ${TABLA} ORDER BY hasta`)).map(({ h }) => h);
const guardado = () => filas<{ fallas: Array<Record<string, unknown>> }>(`SELECT * FROM ${TABLA} ORDER BY hasta DESC`);

/** Corre la alarma a esa hora: con qué salió, qué dijo y qué le deja al último paso. */
async function alarma(hora: string) {
  await aLas(hora);
  const { port } = servidor.address() as AddressInfo;
  const puente = `const pedir = globalThis.fetch; globalThis.fetch = (_url, opciones) => pedir("http://127.0.0.1:${port}", opciones);`;
  const deja = path.join(carpeta, "output");
  await writeFile(deja, "");
  const hijo = spawn(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(puente)}`, path.join(RAIZ, "scripts/check-fallos-silenciosos.mjs")],
    { env: { ...process.env, VICINO_SUPABASE_PAT: "", SUPABASE_ACCESS_TOKEN: "falso", GITHUB_OUTPUT: deja }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let salida = "";
  for (const flujo of [hijo.stdout, hijo.stderr]) flujo.setEncoding("utf8").on("data", (trozo: string) => { salida += trozo; });
  const [codigo] = (await once(hijo, "close")) as [number | null];
  const texto = await readFile(deja, "utf8");
  const lista = (nombre: string): string[] => (new RegExp(`^${nombre}=(.*)$`, "m").exec(texto)?.[1] ?? "").split(",").filter(Boolean);
  return { codigo, salida, huellas: lista("huellas"), yaPasaron: lista("ya_pasaron"), empezaron: lista("empezaron") };
}

// --- Qué guarda ----------------------------------------------------------------------------------

probar("la primera vez guarda las últimas 6 horas, y después solo la hora que falta", async () => {
  await llega("07:20", MAL);
  await llega("08:30", BIEN);
  await llega("12:59:59.9", BIEN);
  await llega("13:05", MAL); // Esa hora todavía no acaba.
  await guardar("13:13");
  assert.deepEqual(await horas(), [
    "07:13-08:00 1/1", "08:00-09:00 1/0", "09:00-10:00 0/0", "10:00-11:00 0/0", "11:00-12:00 0/0", "12:00-13:00 1/0",
  ]);
  await guardar("14:13");
  assert.deepEqual((await horas()).slice(5), ["12:00-13:00 1/0", "13:00-14:00 1/1"]);
});

probar("si se salta horas no se pierde nada, y correrla de más no cambia nada", async () => {
  await guardar("10:13");
  for (const hora of ["10:30", "11:30", "13:00", "13:59:59.9"]) await llega(hora, MAL);
  await llega("12:30", BIEN);
  await guardar("14:13");
  assert.deepEqual((await horas()).slice(-4), ["10:00-11:00 1/1", "11:00-12:00 1/1", "12:00-13:00 1/0", "13:00-14:00 2/2"]);
  const antes = await guardado();
  await guardar("14:40");
  assert.deepEqual(await guardado(), antes);
});

probar("espera 5 minutos a las que aparecen después de la hora que llevan", async () => {
  await guardar("13:13");
  await guardar("14:04");
  assert.equal((await horas()).at(-1), "12:00-13:00 0/0");
  await llega("13:59:50", MAL);
  await guardar("14:05");
  assert.equal((await horas()).at(-1), "13:00-14:00 1/1");
});

probar("de cada falla guarda qué fue, cuántas y cuándo, y nunca la autorización", async () => {
  await llega("12:10", { ...MAL, cuerpo: '{"error":"no salio","id":"a1-b2"}' });
  await llega("12:20", { ...MAL, cuerpo: '{"error":"no salio","id":"c3-d4"}' });
  await llega("12:30", AGOTADA);
  await llega("12:40", { ...MAL, cuerpo: "x".repeat(161) });
  await guardar("13:13");
  const aLasDoce = (minuto: number) => `2026-12-27T12:${minuto}:00+00:00`;
  assert.deepEqual((await guardado())[0]?.fallas, [
    { status_code: 500, timed_out: false, error_msg: null, cuerpo: "x".repeat(160), cuantas: 1, primera: aLasDoce(40), ultima: aLasDoce(40) },
    { status_code: null, timed_out: true, error_msg: AGOTADA.error, cuerpo: "", cuantas: 1, primera: aLasDoce(30), ultima: aLasDoce(30) },
    { status_code: 500, timed_out: false, error_msg: null, cuerpo: '{"error":"no salio","id":"c3-d4"}', cuantas: 2, primera: aLasDoce(10), ultima: aLasDoce(20) },
  ]);
  assert.doesNotMatch(JSON.stringify(await guardado()), /bearer|authorization/i);
});

probar("no crece: a los 168 renglones escribe encima, y de una hora guarda hasta 100 fallas distintas", async () => {
  await guardarCada(5, "2026-12-01 00:13", "2026-12-13 12:13");
  assert.deepEqual(await fila(
    `SELECT count(*)::integer AS renglones, to_char(min(desde), 'DD HH24:MI') AS desde, to_char(max(hasta), 'DD HH24:MI') AS hasta,
            count(*) FILTER (WHERE desde <> anterior)::integer AS huecos
       FROM (SELECT desde, hasta, lag(hasta) OVER (ORDER BY hasta) AS anterior FROM ${TABLA}) h`,
  ), { renglones: 168, desde: "06 12:00", hasta: "13 12:00", huecos: 0 });

  // De 150 distintas, las 100 más cortas fallan dos veces.
  await db.exec(`INSERT INTO net._http_response (status_code, content, created)
    SELECT 500, repeat('a', n), '2026-12-13 12:30+00' FROM generate_series(1, 150) n, generate_series(1, 2) vez WHERE vez = 1 OR n <= 100`);
  await guardar("2026-12-13 13:13");
  const fallas = (await guardado())[0]?.fallas ?? [];
  assert.deepEqual([fallas.length, new Set(fallas.map(({ cuantas }) => cuantas))], [100, new Set([2])]);
});

probar("si pg_net no se deja leer, la tarea lo anota sin tronar y la siguiente vez retoma esa hora", async () => {
  await guardar("13:13");
  await llega("13:30", MAL);
  await db.exec("ALTER TABLE net._http_response RENAME TO se_fue; CREATE VIEW net._http_response AS SELECT created FROM net.se_fue");
  await guardar("14:13");
  await guardar("15:13");
  assert.match((await horas()).at(-1) ?? "", /^13:00-14:00 42703 column \S+ does not exist\/0$/);
  await db.exec("DROP VIEW net._http_response; ALTER TABLE net.se_fue RENAME TO _http_response");
  await guardar("16:13");
  assert.deepEqual((await horas()).slice(-4), ["12:00-13:00 0/0", "13:00-14:00 1/1", "14:00-15:00 0/0", "15:00-16:00 0/0"]);
});

// --- Qué dice la alarma ----------------------------------------------------------------------------

/** Con y sin lo que la regla deja pasar: mayúsculas, espacios, ids, horas, acentos y cortes a los 160 caracteres. */
const TEXTOS = [
  null, "", "no salio", "NO SALIO", " no  salio\n", "no salió", "NO SALIÓ", "no-salio", "no.salio", "1", "a1", "ñ1", "ñ 1", "1ñ1",
  '{"error":"no salio","id":"a1"}', '{"error":"no salio","id":"B2-c3:d4.e5_f6"}', '{"error":"no salio","id":"abc"}', '{"error":"otra cosa","id":"a1"}',
  "2026-12-27T12:00:00.000Z fuera de tiempo", "7 fuera de tiempo", "fuera de tiempo", "fuera de tiempo 7", "v1.2.3-beta+4 (5)", "a@1.b", "a@b.1",
  "x".repeat(170), `${"x".repeat(155)} 1234567`, `${"x".repeat(155)} 7654321`, `${"x".repeat(155)}   abc`,
];

probar("de lo mismo dice lo mismo antes y después de guardarlo", async () => {
  await guardar("12:13");
  const respuestas: Respuesta[] = [
    ...TEXTOS.flatMap((texto) => [{ ...MAL, cuerpo: texto }, { ...MAL, estado: 401, cuerpo: texto }, { ...AGOTADA, error: texto }]),
    ...[199, 204, 299, 300, null].map((estado) => ({ ...BIEN, estado })),
    { ...BIEN, agotada: true }, { ...BIEN, agotada: null }, { ...BIEN, error: "se corto" }, { ...MAL, agotada: null },
  ];
  for (const [i, respuesta] of respuestas.entries()) await llega(`12:${20 + Math.floor(i / 60)}:${String(i % 60).padStart(2, "0")}`, respuesta);
  const queFallo = ({ salida }: { salida: string }) => salida.slice(salida.search(/^\d+ respuesta\(s\) NO fueron un exito/m));

  const viva = await alarma("13:04");
  await guardar("13:13");
  await db.exec("DELETE FROM net._http_response");
  const guardada = await alarma("13:14");
  assert.deepEqual([viva.codigo, viva.huellas.length > 20, viva.yaPasaron], [1, true, []], viva.salida);
  assert.deepEqual([queFallo(guardada), guardada.huellas, guardada.codigo], [queFallo(viva), viva.huellas, 1]);
  // Salieron bien la 204, la 299 y la que no dice si se agotó.
  assert.match(guardada.salida, new RegExp(`24 horas: ${respuestas.length}$`, "m"));
  assert.ok(queFallo(guardada).startsWith(`${respuestas.length - 3} respuesta(s)`), guardada.salida);
});

probar("lee 24 horas, lo guardado y lo que llegó después, y no cuenta nada dos veces", async () => {
  await llega("2026-12-26 14:35", { ...MAL, estado: 503 }); // Hace un día y 5 minutos.
  for (const hora of ["2026-12-26 14:50", "03:20", "03:21", "13:59:59", "14:05", "14:39"]) await llega(hora, MAL);
  await llega("02:10", AGOTADA);
  for (const hora of ["08:00", "14:00"]) await llega(hora, BIEN);
  await guardarCada(1, "2026-12-26 13:13", "14:13");

  const { codigo, salida, huellas, yaPasaron, empezaron } = await alarma("14:40");
  assert.equal(codigo, 1, salida);
  assert.match(salida, /24 horas: 10$/m);
  assert.match(salida, /^7 respuesta\(s\) NO fueron un exito, 2 distinta\(s\):$/m);
  assert.match(salida, /^ {2}status=500 {2}timeout=false {2}2026-12-27 14:39:00\+00 {2}y 5 mas desde 2026-12-26 14:50:00\+00$/m);
  assert.match(salida, /^ {2}status=null {2}timeout=true {2}2026-12-27 02:10:00\+00$/m);
  // La primera falló a cuatro horas distintas, pero solo a dos de las últimas: no es constante. La otra ya pasó.
  const [una, otra] = huellas;
  assert.deepEqual([huellas.length, yaPasaron], [2, [otra]]);
  assert.deepEqual(empezaron, [`${una}@${ms("13:59:59")}`, `${otra}@${ms("02:10")}`]);
});

probar("dice desde cuándo falla lo que volvió, y no si pudo venir de antes", async () => {
  const fallaCadaHora = async (desde: string, hasta: string, guarda = true) => {
    for (const hora of cada(1, desde, hasta)) {
      await llega(hora, MAL);
      if (guarda) await guardar(hora.replace(/05$/, "13"));
    }
  };
  // Recién puesta la tabla: lo más viejo que se ve ya fallaba. Y así sigue más de un día.
  await fallaCadaHora("2026-12-24 07:05", "2026-12-24 12:05", false);
  await guardar("2026-12-24 12:13");
  const recien = await alarma("2026-12-24 12:17");
  const [falla] = recien.huellas;
  assert.deepEqual([recien.huellas, recien.empezaron], [[falla, `${falla}+`], []], recien.salida);
  await fallaCadaHora("2026-12-24 13:05", "2026-12-25 15:05");
  assert.deepEqual((await alarma("2026-12-25 15:17")).empezaron, []);
  // La base deja de guardar: solo se ven las 6 horas de pg_net. Cuando vuelve, quedan horas que nadie miró.
  await fallaCadaHora("2026-12-25 16:05", "2026-12-26 06:05", false);
  assert.deepEqual((await alarma("2026-12-26 06:10")).empezaron, []);
  await guardar("2026-12-26 06:13");
  assert.deepEqual((await alarma("2026-12-26 06:17")).empezaron, []);
  // Se arregla, y a las siete horas vuelve.
  await guardarCada(1, "2026-12-26 07:13", "2026-12-26 13:13");
  await llega("2026-12-26 13:05:09.123456", MAL);
  await llega("2026-12-26 13:15", MAL);
  assert.deepEqual((await alarma("2026-12-26 13:17")).empezaron, [`${falla}@${ms("2026-12-26 13:05:09.123")}`]);
});

probar("no aprueba si la base lleva más de 3 horas sin guardar, ni si lo único que deja son tropiezos", async () => {
  await llega("10:30", BIEN);
  await guardar("11:13");
  await db.exec(`INSERT INTO ${TABLA} VALUES (0, '2026-12-27 11:00+00', '2026-12-27 12:00+00', NULL, '[]', 'no se pudo')`);
  await llega("13:30", BIEN);
  const aTiempo = await alarma("13:59");
  assert.deepEqual([aTiempo.codigo, aTiempo.huellas], [0, []], aTiempo.salida);
  assert.match(aTiempo.salida, /^Las 2 respuestas son 2xx/m);

  const tarde = await alarma("14:01");
  assert.deepEqual([tarde.codigo, tarde.huellas.length, tarde.yaPasaron], [1, 1, []], tarde.salida);
  assert.match(tarde.salida, /^La base lleva mas de 3 horas sin guardar lo que fallo: llega a 2026-12-27 11:00:00\+00\.$/m);
  await llega("2026-12-28 11:30", BIEN);
  const alOtroDia = await alarma("2026-12-28 12:00");
  assert.deepEqual([alOtroDia.codigo, alOtroDia.huellas], [1, tarde.huellas]);
  assert.match(alOtroDia.salida, /no hay nada en 24 horas/);
});

probar("no aprueba si ya nadie contesta, aunque la base siga guardando", async () => {
  for (const hora of ["07:30", "08:30"]) await llega(hora, BIEN);
  await guardarCada(1, "08:13", "11:13");
  const aTiempo = await alarma("11:59");
  assert.deepEqual([aTiempo.codigo, aTiempo.huellas], [0, []], aTiempo.salida);
  assert.match(aTiempo.salida, /^ {2}hasta 2026-12-27 09:00:00\+00$/m);

  const tarde = await alarma("12:01");
  assert.deepEqual([tarde.codigo, tarde.huellas.length, tarde.yaPasaron], [1, 1, []], tarde.salida);
  assert.match(tarde.salida, /^Nadie contesta desde 2026-12-27 09:00:00\+00, /m);
  assert.doesNotMatch(tarde.salida, /son 2xx/);
  await guardarCada(1, "12:13", "2026-12-28 12:13");
  const alOtroDia = await alarma("2026-12-28 12:17");
  assert.deepEqual([alOtroDia.codigo, alOtroDia.huellas], [1, tarde.huellas]);
  assert.match(alOtroDia.salida, /^No hay ninguna respuesta registrada, /m);
});

probar("si estuvo parada más de lo que pg_net conserva, dice qué horas no guardó, durante un día", async () => {
  await llega("07:30", BIEN);
  await guardarCada(1, "02:13", "08:13");
  await llega("10:00", MAL);
  for (const hora of ["17:30", "22:30"]) await llega(hora, BIEN);
  await guardar("23:13");
  assert.deepEqual((await horas()).slice(-7, -5), ["07:00-08:00 1/0", "17:13-18:00 1/0"]);

  const { codigo, salida, huellas, yaPasaron } = await alarma("23:20");
  assert.deepEqual([codigo, huellas.length, yaPasaron], [1, 1, huellas], salida);
  assert.match(salida, /^De 2026-12-27 08:00:00\+00 a 2026-12-27 17:13:00\+00 no se guardo nada:/m);
  // La consulta del README también las enseña.
  const consulta = /SELECT desde, hasta[^;]+respuestas_por_hora[^;]+;/.exec(await leer("supabase/README-cron.md"))?.[0] ?? "";
  const ensena = await filas<{ desde: Date; anterior: Date; respuestas: number }>(consulta);
  assert.deepEqual(ensena.filter((h) => h.respuestas > 0).map((h) => [h.anterior.getTime(), h.desde.getTime()]), [[ms("08:00"), ms("17:13")]]);

  await llega("2026-12-28 17:30", BIEN);
  await guardarCada(1, "2026-12-28 00:13", "2026-12-28 18:13");
  assert.equal((await alarma("2026-12-28 18:14")).codigo, 0);
});

probar("sin la tabla no aprueba, y mientras lee lo que pg_net conserva", async () => {
  await db.exec(regreso);
  await llega("12:20", BIEN);
  const vacia = await alarma("13:00");
  assert.deepEqual([vacia.codigo, vacia.huellas.length], [1, 1], vacia.salida);
  assert.match(vacia.salida, /^No existe vigilancia_privada\.respuestas_por_hora: falta aplicar la migracion 20261231001200\.$/m);
  await llega("12:30", MAL);
  const conFalla = await alarma("13:00");
  assert.match(conFalla.salida, /^1 respuesta\(s\) NO fueron un exito/m);
  assert.deepEqual([conFalla.huellas.slice(1), conFalla.empezaron], [vacia.huellas, []]);
});

// --- La migración --------------------------------------------------------------------------------------

/** Todo lo que deja la migración. */
const estado = () => fila<{ con_rls: boolean; tareas: unknown; fallas: number; de_otros: number }>(
  `SELECT pg_get_functiondef(p.oid) AS funcion, obj_description(p.oid, 'pg_proc') AS comentario, c.relrowsecurity AS con_rls,
          (SELECT jsonb_agg(j) FROM cron.job j) AS tareas, (SELECT jsonb_agg(g ORDER BY g.hasta) FROM ${TABLA} g) AS guardado,
          (SELECT sum(jsonb_array_length(g.fallas))::integer FROM ${TABLA} g) AS fallas,
          (SELECT count(*)::integer FROM (VALUES (n.nspacl), (c.relacl), (p.proacl)) x(acl), aclexplode(x.acl) a WHERE a.grantee <> p.proowner) AS de_otros
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_class c ON c.oid = '${TABLA}'::regclass
    WHERE p.oid = '${FUNCION}'::regprocedure`);

probar("se aplica como está escrita, guarda de una vez lo que hay, y repetirla no cambia nada", async () => {
  await db.exec(`${regreso} INSERT INTO net._http_response (status_code, created) VALUES (500, now() - interval '2 hours'); ${escrita}`);
  const primera = await estado();
  assert.deepEqual([primera.fallas, primera.de_otros, primera.con_rls], [1, 0, true]);
  assert.deepEqual(primera.tareas, [{ jobname: "vicino-guardar-respuestas-que-fallaron", schedule: "13 * * * *", command: `SELECT ${FUNCION}` }]);
  await db.exec(escrita);
  assert.deepEqual(await estado(), primera);
});

for (const [cuando, cambio, dice] of [
  ["hay otra función en su lugar", `CREATE SCHEMA vigilancia_privada; CREATE FUNCTION ${FUNCION} RETURNS void LANGUAGE sql AS 'SELECT'`, /FRENO: guardar_respuestas_que_fallaron no es la conocida/],
  ["falta pg_net", "DROP TABLE net._http_response", /FRENO: falta pg_net o pg_cron/],
  ["falta pg_cron", "DROP FUNCTION cron.schedule(text, text, text)", /FRENO: falta pg_net o pg_cron/],
  ["pg_net no se deja leer", "ALTER TABLE net._http_response DROP COLUMN timed_out", /net\._http_response no se dejó leer: 42703/],
] as const) {
  probar(`no se aplica si ${cuando}`, async () => {
    await db.exec(`${regreso} ${cambio}`);
    await assert.rejects(db.exec(migracion), dice);
  });
}

probar("solo entra el dueño: con el esquema abierto por error, tampoco se lee la tabla ni se corre la función", async () => {
  for (const rol of ["anon", "authenticated", "service_role"]) {
    for (const [antes, sql, dice] of [
      ["", `SELECT * FROM ${TABLA}`, /permission denied for schema vigilancia_privada/],
      [`GRANT USAGE ON SCHEMA vigilancia_privada TO ${rol};`, `SELECT * FROM ${TABLA}`, /permission denied for table respuestas_por_hora/],
      [`GRANT USAGE ON SCHEMA vigilancia_privada TO ${rol};`, `SELECT ${FUNCION}`, /permission denied for function guardar_respuestas_que_fallaron/],
    ] as const) {
      await db.exec(`SAVEPOINT aqui; ${antes} SET LOCAL ROLE ${rol}`);
      await assert.rejects(db.exec(sql), dice, rol);
      await db.exec("ROLLBACK TO SAVEPOINT aqui");
    }
  }
});

test("la migración no quita nada, y ni ella ni la alarma leen headers", () => {
  assert.doesNotMatch(escrita, /\b(delete|drop|truncate)\b/i);
  assert.ok(preguntas.length > 0);
  for (const sql of [sinComentarios(escrita), ...preguntas]) assert.doesNotMatch(sql, /headers/);
});

// Va al final: corre la reversión tal cual, con su propia transacción.
test("la reversión lo quita todo, se puede correr dos veces, y la migración vuelve a entrar", async () => {
  await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ($1), ('20261231001000')", [VERSION]);
  for (const vez of [1, 2]) {
    await db.exec(await leer(REVERSION));
    assert.deepEqual(await fila(
      `SELECT to_regnamespace('vigilancia_privada') AS esquema, (SELECT count(*)::integer FROM cron.job) AS tareas,
              (SELECT string_agg(version, ',') FROM supabase_migrations.schema_migrations) AS versiones`,
    ), { esquema: null, tareas: 0, versiones: "20261231001000" }, `vez ${vez}`);
  }
  await db.exec(`BEGIN; ${migracion} COMMIT;`);
  assert.equal((await estado()).de_otros, 0);
});
