/**
 * Los recordatorios de los eventos de comunidades (20261229000200), en PGlite: sin red, cuentas ni llaves reales.
 *
 * A quien marcó «Asistiré» se le avisa la víspera y dos horas antes: cuándo, una vez por fecha, con qué texto, y a
 * quién no. Corre sobre las migraciones reales de comunidades (scripts/lib/pglite-comunidades.ts) y sobre el
 * disparador real del teléfono. Vault y pg_net son de mentira: lo que saldría hacia send-push se queda en net.llamadas.
 *
 * El reloj de la tarea lo pone la prueba. PGlite tiene una sola conexión, así que aquí no se pueden correr dos tareas a
 * la vez: de eso solo se mira que la tarea tome sus filas con candado y se salte las que ya tiene otra.
 *
 *   pnpm exec tsx scripts/test-recordatorios-de-eventos-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { diaAnterior, diaSiguiente, formatoHoraPuebla, partesEnPuebla } from "../apps/web/lib/comunidades/eventos/hora-puebla";
import { getNotificationHref } from "../apps/web/lib/notificaciones/destino";
import { recordatoriosPorEnviar } from "../supabase/functions/send-appointment-reminders/recordatorios.ts";
import { textoDelAviso } from "../supabase/functions/send-push/textos.ts";
import { bloquear, comoUsuario, crearBaseConOrganizadores, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import { foto, sinDejarHuella, sola } from "./lib/probar-migracion";

const RAIZ = fileURLToPath(new URL("../", import.meta.url));
const leer = (ruta: string): Promise<string> => readFile(path.join(RAIZ, ruta), "utf8");

const MIGRACION = "supabase/migrations/20261229000200_recordatorios_de_eventos.sql";
const REVERSION = "docs/rollback/20261229000200_recordatorios_de_eventos_rollback.sql";
const AVISOS_AL_TELEFONO = "supabase/migrations/20261222224103_avisos_de_la_campana_al_telefono.sql";
const TAREA = "public.recordar_eventos_de_comunidad()";
const TIPO = "comunidad_evento_recordatorio";

/** Las horas de estas pruebas son de Puebla. El evento de casi todas es el sábado 26 a las 6 de la tarde. */
const SABADO = "2026-12-26 18:00";
const VISPERA = "2026-12-25 17:15";
const DOS_HORAS_ANTES = "2026-12-26 16:00";

/** Lo que Supabase trae puesto y el arnés de comunidades no. */
const ENTORNO = `
  CREATE SCHEMA prueba; CREATE SCHEMA cron; CREATE SCHEMA vault; CREATE SCHEMA net; CREATE SCHEMA supabase_migrations;
  CREATE FUNCTION prueba.ahora() RETURNS timestamptz LANGUAGE sql STABLE AS
    $$ SELECT current_setting('prueba.ahora')::timestamptz $$;
  CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text NOT NULL, command text NOT NULL);
  CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO cron.job VALUES ($1, $2, $3) ON CONFLICT (jobname) DO UPDATE SET schedule = $2, command = $3;
    SELECT 1::bigint $$;
  CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
    DELETE FROM cron.job WHERE jobname = $1; SELECT true $$;
  CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
  INSERT INTO vault.decrypted_secrets VALUES ('service_role_key', 'de-mentira');
  CREATE TABLE net.llamadas (n serial, body jsonb);
  CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS bigint
    LANGUAGE sql AS $$ INSERT INTO net.llamadas (body) VALUES ($3); SELECT 1::bigint $$;
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);`;

let db: PGlite;
/** La migración como está escrita, y con el reloj de la prueba en lugar del de la base. */
let escrita = "";
let migracion = "";
/** La reversión sin su BEGIN ni su COMMIT, para poder deshacerla. */
let regreso = "";
let funcionesDeAntes: string[] = [];

before(async () => {
  escrita = await leer(MIGRACION);
  assert.equal(escrita.split("now()").length - 1, 1, "la migración mira el reloj una sola vez");
  migracion = escrita.replace("now()", "prueba.ahora()");
  regreso = (await leer(REVERSION)).replace(/^(BEGIN|COMMIT);\s*$/gm, "");
  db = await crearBaseConOrganizadores();
  await db.exec(ENTORNO);
  await db.exec(await leer(AVISOS_AL_TELEFONO));
  funcionesDeAntes = await foto(db);
  await db.exec(`BEGIN; ${migracion} COMMIT;`);
});
after(async () => { await db?.close(); });

// --- Ayudantes ---------------------------------------------------------------------------------

const filas = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query<T>(sql, params)).rows;
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola(await filas<T>(sql, params));
/** Cada prueba deja la base como la encontró. */
const probar = (nombre: string, fn: () => Promise<void>): void => { test(nombre, () => sinDejarHuella(db, fn)); };
/** Corre `fn` y deshace solo lo que hizo, dentro de una prueba. */
async function deshacer(fn: () => Promise<void>): Promise<void> {
  await db.exec("SAVEPOINT aqui");
  await fn();
  await db.exec("ROLLBACK TO SAVEPOINT aqui; RELEASE SAVEPOINT aqui");
}

const aLas = (momento: string) => db.query("SELECT set_config('prueba.ahora', $1, false)", [`${momento}-06`]);
/** Corre la tarea a esa hora de Puebla. Cuántos eventos recordó. */
async function avisar(momento: string): Promise<number> {
  await aLas(momento);
  return (await fila<{ n: number }>(`SELECT ${TAREA} AS n`)).n;
}

/** Una comunidad con su dueña y alguien que ya es miembro. */
async function unaComunidad({ privada = false }: { privada?: boolean } = {}) {
  const [duena, vecina] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, duena, { privada });
  await nuevoMiembro(db, comunidad, vecina);
  return { duena, vecina, comunidad };
}

const nuevoEvento = async (
  comunidad: string,
  inicia = SABADO,
  { titulo = "Limpieza del parque", lugar = "Parque del barrio" }: { titulo?: string; lugar?: string } = {},
): Promise<string> => (await fila<{ id: string }>(
  `INSERT INTO public.community_events (community_id, titulo, inicia_at, lugar_nombre, lugar_direccion, lugar_lat, lugar_lng)
   VALUES ($1, $2, $3, $4, 'Calle Inventada 123', 19.0414, -98.2063) RETURNING id`,
  [comunidad, titulo, `${inicia}-06`, lugar])).id;

const van = async (evento: string, ...personas: string[]): Promise<void> => {
  await db.query("INSERT INTO public.community_event_rsvps (event_id, user_id) SELECT $1, unnest($2::uuid[])", [evento, personas]);
};
/** Una comunidad con un evento al que va la vecina. */
async function unEvento(inicia = SABADO) {
  const base = await unaComunidad();
  const evento = await nuevoEvento(base.comunidad, inicia);
  await van(evento, base.vecina);
  return { ...base, evento };
}

interface Aviso { user_id: string; tipo: string; titulo: string; mensaje: string; data: Record<string, unknown> }
const avisos = (evento: string): Promise<Aviso[]> => filas<Aviso>(
  `SELECT user_id, tipo, titulo, mensaje, data FROM public.notifications
    WHERE tipo = $1 AND data ->> 'event_id' = $2 ORDER BY data ->> 'accion', user_id`, [TIPO, evento]);
/** Qué recordatorios se escribieron de ese evento: "1d" es el de la víspera y "2h", el de dos horas antes. */
const cuales = async (evento: string): Promise<string[]> => (await avisos(evento)).map(({ data }) => String(data.accion).slice(-2));
const quienes = async (evento: string): Promise<string[]> => (await avisos(evento)).map(({ user_id }) => user_id).sort();
/** Para qué inicio se recordó ya, como fecha y hora de Puebla. */
const marcas = (evento: string) => fila<{ vispera: string | null; dos_horas: string | null }>(
  `SELECT to_char(recordatorio_1d_de AT TIME ZONE INTERVAL '-06:00', 'YYYY-MM-DD HH24:MI') AS vispera,
          to_char(recordatorio_2h_de AT TIME ZONE INTERVAL '-06:00', 'YYYY-MM-DD HH24:MI') AS dos_horas
     FROM public.community_events WHERE id = $1`, [evento]);

const MINUTO = 60_000;
const instante = (momento: string): Date => new Date(`${momento.replace(" ", "T")}:00-06:00`);
const enPuebla = (ms: number): string => {
  const { fecha, hora } = partesEnPuebla(new Date(ms).toISOString());
  return `${fecha} ${hora}`;
};
const masMinutos = (momento: string, minutos: number): string => enPuebla(instante(momento).getTime() + minutos * MINUTO);
/** Cada tantos minutos, de un momento a otro sin contar el último. */
const cada = (minutos: number, desde: string, hasta: string): string[] => {
  const [a, b] = [instante(desde).getTime(), instante(hasta).getTime()];
  return Array.from({ length: Math.ceil((b - a) / (minutos * MINUTO)) }, (_, i) => enPuebla(a + i * minutos * MINUTO));
};

/** El día y la hora como se leen, "sábado 26" y "a las 6:00 p.m.", con el calendario y el reloj de la web. */
function diaYHora(momento: string): { dia: string; hora: string } {
  const nombre = new Intl.DateTimeFormat("es-MX", { weekday: "long", timeZone: "UTC" }).format(new Date(`${momento.slice(0, 10)}T00:00:00Z`));
  const hora = formatoHoraPuebla(instante(momento).toISOString());
  return { dia: `${nombre} ${Number(momento.slice(8, 10))}`, hora: `${hora.startsWith("1:") ? "a la" : "a las"} ${hora}` };
}

// --- Qué dice y cuándo ---------------------------------------------------------------------------

probar("la víspera y dos horas antes, una vez cada uno: qué evento, qué día, a qué hora y dónde", async () => {
  const { comunidad, vecina, evento } = await unEvento();
  assert.deepEqual([await avisar(VISPERA), await avisar("2026-12-25 17:30")], [1, 0]);
  assert.deepEqual([await avisar(DOS_HORAS_ANTES), await avisar("2026-12-26 16:15")], [1, 0]);

  const escritos = await avisos(evento);
  const aviso = (accion: string, mensaje: string): Aviso => ({
    user_id: vecina, tipo: TIPO, titulo: "Recordatorio: Limpieza del parque", mensaje,
    data: { community_id: comunidad, event_id: evento, accion },
  });
  assert.deepEqual(escritos, [
    aviso("recordatorio_1d", "Mañana, sábado 26, a las 6:00 p.m. en Parque del barrio"),
    aviso("recordatorio_2h", "Sábado 26 a las 6:00 p.m. en Parque del barrio"),
  ]);
  for (const { tipo, data } of escritos) assert.equal(getNotificationHref(tipo, data), `/comunidades/${comunidad}/eventos/${evento}`);
  // El evento tiene calle y punto en el mapa: esos se ven al abrirlo.
  assert.doesNotMatch(JSON.stringify(escritos), /Inventada|19\.04|98\.20/);
});

/** Si a esa hora le toca el aviso de un día antes a una cita que empieza entonces: la regla de send-appointment-reminders. */
function leTocaAUnaCita(inicia: string, ahora: string): boolean {
  const [appointment_date = "", appointment_start = ""] = inicia.split(" ");
  const cita = { id: "c", buyer_id: "a", seller_id: "b", appointment_date, appointment_start, products_services: null };
  return recordatoriosPorEnviar({ para1d: [cita], para1h: [] }, instante(ahora)).length === 1;
}

probar("el de la víspera sale a las mismas horas que el de una cita, empiece a la hora que empiece", async () => {
  const { comunidad, vecina } = await unaComunidad();
  const inicios = new Map<string, string>();
  for (const inicia of cada(30, "2026-12-26 00:00", "2026-12-27 00:00")) {
    const evento = await nuevoEvento(comunidad, inicia);
    await van(evento, vecina);
    inicios.set(evento, inicia);
  }
  const horas = new Set<string>();
  for (const ahora of [...cada(60, "2026-12-24 12:00", "2026-12-25 00:00"), ...cada(15, "2026-12-25 00:00", "2026-12-26 12:00")]) {
    await deshacer(async () => {
      await avisar(ahora);
      const salieron = await filas<{ evento: string }>(
        "SELECT data ->> 'event_id' AS evento FROM public.notifications WHERE data ->> 'accion' = 'recordatorio_1d'");
      const esperados = [...inicios.values()].filter((inicia) => leTocaAUnaCita(inicia, ahora));
      assert.deepEqual(salieron.map(({ evento }) => inicios.get(evento)).sort(), esperados.sort(), ahora);
      if (salieron.length > 0) horas.add(ahora.slice(11));
    });
  }
  const enOrden = [...horas].sort();
  assert.deepEqual([enOrden[0], enOrden.at(-1)], ["08:15", "21:45"], "suena entre las 8:00 y las 22:00");
});

probar("cada 15 minutos hasta que empieza: primero uno, después el otro, y nada más", async () => {
  const { comunidad, vecina } = await unaComunidad();
  // El de madrugada recuerda su víspera por la mañana, y sus dos horas antes caen todavía en la víspera.
  const esperados: Record<string, string[]> = {
    "2026-12-26 00:00": ["2026-12-25 08:15 1d", "2026-12-25 22:00 2h"],
    "2026-12-26 00:30": ["2026-12-25 08:15 1d", "2026-12-25 22:30 2h"],
    "2026-12-26 07:00": ["2026-12-25 08:15 1d", "2026-12-26 05:00 2h"],
    "2026-12-26 13:00": ["2026-12-25 12:15 1d", "2026-12-26 11:00 2h"],
    "2026-12-26 18:00": ["2026-12-25 17:15 1d", "2026-12-26 16:00 2h"],
    "2026-12-26 23:45": ["2026-12-25 20:15 1d", "2026-12-26 21:45 2h"],
  };
  const inicios = new Map<string, string>();
  for (const inicia of Object.keys(esperados)) {
    const evento = await nuevoEvento(comunidad, inicia);
    await van(evento, vecina);
    inicios.set(evento, inicia);
  }
  const llegaron: Record<string, string[]> = Object.fromEntries(Object.keys(esperados).map((inicia) => [inicia, []]));
  for (const ahora of cada(15, "2026-12-24 00:00", "2026-12-27 00:00")) {
    if (await avisar(ahora) === 0) continue;
    for (const [evento, inicia] of inicios) for (const cual of await cuales(evento)) llegaron[inicia]!.push(`${ahora} ${cual}`);
    await db.exec("DELETE FROM public.notifications");
  }
  assert.deepEqual(llegaron, esperados);
});

probar("el de dos horas antes sale a la hora que toque, mientras falte más de media hora", async () => {
  for (const [inicia, casos] of [
    [SABADO, { "2026-12-26 15:45": 0, "2026-12-26 16:00": 1, "2026-12-26 17:15": 1, "2026-12-26 17:30": 0, "2026-12-26 18:00": 0, "2026-12-26 18:15": 0 }],
    ["2026-12-26 05:00", { "2026-12-26 02:45": 0, "2026-12-26 03:00": 1, "2026-12-26 04:15": 1, "2026-12-26 04:30": 0 }],
  ] as const) {
    await deshacer(async () => {
      const { evento } = await unEvento(inicia);
      for (const [ahora, salen] of Object.entries(casos)) {
        await deshacer(async () => {
          assert.equal(await avisar(ahora), salen, ahora);
          assert.deepEqual(await cuales(evento), salen === 1 ? ["2h"] : [], ahora);
        });
      }
    });
  }
});

probar("si la tarea estuvo parada, lo que ya no sirve no se manda, ni un «mañana» el mismo día", async () => {
  const { evento } = await unEvento();
  // Se perdió la víspera completa.
  for (const ahora of ["2026-12-25 19:15", "2026-12-25 21:45", "2026-12-26 08:15", "2026-12-26 15:45"]) assert.equal(await avisar(ahora), 0, ahora);
  await deshacer(async () => {
    // Y también las dos horas antes, hasta que faltan 20 minutos.
    assert.equal(await avisar("2026-12-26 17:40"), 0);
  });
  assert.equal(await avisar("2026-12-26 17:00"), 1);
  assert.deepEqual((await avisos(evento)).map((a) => a.mensaje), ["Sábado 26 a las 6:00 p.m. en Parque del barrio"]);
});

probar("al aplicarla, lo que ya está cerca recibe el aviso que le toca y no los dos", async () => {
  await db.exec(`${regreso} ALTER TABLE public.community_events DROP COLUMN recordatorio_1d_de, DROP COLUMN recordatorio_2h_de,
    DROP COLUMN recordatorio_repetido_at;`);
  const { comunidad, vecina } = await unaComunidad();
  const esperados: Array<[inicia: string, cuales: string[]]> = [
    [SABADO, ["1d"]],
    ["2026-12-25 19:00", ["2h"]],
    ["2026-12-25 17:00", []], // ya empezó
    ["2026-12-26 15:00", []], // la hora de su víspera ya pasó
    ["2026-12-27 18:00", []],
  ];
  const eventos = await Promise.all(esperados.map(([inicia]) => nuevoEvento(comunidad, inicia)));
  for (const evento of eventos) await van(evento, vecina);
  await db.exec(migracion);
  assert.deepEqual([await avisar(VISPERA), await avisar("2026-12-25 17:30")], [2, 0]);
  assert.deepEqual(await Promise.all(eventos.map(cuales)), esperados.map(([, cual]) => cual));
});

/** A mitad de la ventana de su víspera: a la hora del evento, entre las 9:00 y las 21:00. */
function enSuVispera(inicia: string): string {
  const [fecha = "", hora = ""] = inicia.split(" ");
  return `${diaAnterior(fecha)} ${hora < "09:00" ? "09:00" : hora > "21:00" ? "21:00" : hora}`;
}

probar("los siete días y todas las horas se leen como en el calendario de la web", async () => {
  const { comunidad, vecina } = await unaComunidad();
  // Cada uno, un día y media hora después del anterior: 48 días seguidos.
  const inicios = Array.from({ length: 48 }, (_, i) => masMinutos("2026-12-20 00:05", i * (24 * 60 + 30)));
  assert.equal(new Set(inicios.map((inicia) => inicia.slice(11, 13))).size, 24);
  for (const inicia of inicios) {
    const { dia, hora } = diaYHora(inicia);
    for (const [ahora, mensaje] of [
      [enSuVispera(inicia), `Mañana, ${dia}, ${hora} en La placita`],
      [masMinutos(inicia, -120), `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${hora} en La placita`],
    ] as const) {
      await deshacer(async () => {
        const evento = await nuevoEvento(comunidad, inicia, { lugar: "La placita" });
        await van(evento, vecina);
        assert.equal(await avisar(ahora), 1, inicia);
        assert.deepEqual((await avisos(evento)).map((a) => a.mensaje), [mensaje]);
      });
    }
  }
});

// --- A quién -----------------------------------------------------------------------------------------

probar("le llega a quien marcó «Asistiré» y todavía puede abrir el evento, y a nadie más", async () => {
  for (const privada of [false, true]) {
    await deshacer(async () => {
      const { duena, vecina, comunidad } = await unaComunidad({ privada });
      const persona = async (miembro: boolean): Promise<string> => {
        const id = await nuevoPerfil(db);
        if (miembro) await nuevoMiembro(db, comunidad, id);
        return id;
      };
      const [sinMarcar, suspendida, salio, bloqueo, bloqueada, miembroBloqueada] = [
        await persona(true), await persona(true), await persona(true), await persona(false), await persona(false), await persona(true),
      ];
      await db.query("UPDATE public.community_members SET left_at = '2026-12-20' WHERE community_id = $1 AND user_id = $2", [comunidad, salio]);
      const evento = await nuevoEvento(comunidad);
      const marcaron = [duena, vecina, suspendida, salio, bloqueo, bloqueada, miembroBloqueada];
      await van(evento, ...marcaron);
      await db.query("UPDATE public.profiles SET is_hidden = true WHERE id = $1", [suspendida]);
      await bloquear(db, bloqueo, duena);
      await bloquear(db, duena, bloqueada);
      await bloquear(db, duena, miembroBloqueada);

      assert.equal(await avisar(VISPERA), 1);
      const esperadas = privada ? [duena, vecina, miembroBloqueada] : [duena, vecina, miembroBloqueada, salio];
      assert.deepEqual(await quienes(evento), esperadas.sort());

      // Es la regla de la pantalla del evento, la que decide si se abre. La cuenta suspendida va aparte: puede leer,
      // pero no recibe avisos.
      for (const quien of [...marcaron, sinMarcar].filter((id) => id !== suspendida)) {
        const loAbre = await comoUsuario(db, quien, async () => (await filas("SELECT id FROM public.detalle_evento($1)", [evento])).length === 1);
        assert.equal(esperadas.includes(quien), loAbre && marcaron.includes(quien));
      }
    });
  }
});

probar("en una comunidad pública sin dueña, un bloqueo con otra persona no quita el aviso", async () => {
  const { duena, vecina, comunidad } = await unaComunidad();
  const deFuera = await nuevoPerfil(db);
  await bloquear(db, deFuera, vecina);
  const evento = await nuevoEvento(comunidad);
  await van(evento, deFuera);
  await deshacer(async () => { assert.equal(await avisar(VISPERA), 1); });
  await bloquear(db, duena, deFuera);
  await deshacer(async () => { assert.equal(await avisar(VISPERA), 0); });
  await db.query("UPDATE public.communities SET owner_id = NULL WHERE id = $1", [comunidad]);
  assert.equal(await avisar(VISPERA), 1);
});

probar("cancelado, oculto por moderación, o con la comunidad oculta o archivada, no avisa; si vuelve a tiempo, sí", async () => {
  const { comunidad, evento } = await unEvento();
  const casos: Array<[apagar: string, encender: string]> = [
    ["community_events SET cancelado_at = '2026-12-20'", "community_events SET cancelado_at = NULL"],
    ["community_events SET oculto_por_moderacion = true", "community_events SET oculto_por_moderacion = false"],
    ["communities SET is_hidden = true", "communities SET is_hidden = false"],
    ["communities SET archived_at = '2026-12-20'", "communities SET archived_at = NULL"],
  ];
  const cambiar = (que: string) => db.query(`UPDATE public.${que} WHERE id = $1`, [que.startsWith("communities") ? comunidad : evento]);
  for (const [apagar, encender] of casos) {
    await deshacer(async () => {
      await cambiar(apagar);
      assert.deepEqual([await avisar(VISPERA), await avisar(DOS_HORAS_ANTES)], [0, 0], apagar);
      assert.deepEqual([await cuales(evento), await marcas(evento)], [[], { vispera: null, dos_horas: null }], apagar);
      await cambiar(encender);
      assert.deepEqual([await avisar("2026-12-25 17:30"), await cuales(evento)], [1, ["1d"]], encender);
    });
  }
});

probar("quien se apunta después de un recordatorio recibe el siguiente; sin nadie apuntado, espera", async () => {
  const { duena, vecina, comunidad } = await unaComunidad();
  const evento = await nuevoEvento(comunidad);
  assert.equal(await avisar(VISPERA), 0);
  assert.deepEqual(await marcas(evento), { vispera: null, dos_horas: null });
  await van(evento, vecina);
  assert.equal(await avisar("2026-12-25 17:30"), 1);
  await van(evento, duena);
  assert.equal(await avisar("2026-12-25 17:45"), 0);
  assert.equal(await avisar(DOS_HORAS_ANTES), 1);
  assert.deepEqual((await avisos(evento)).map(({ user_id, data }) => [user_id === vecina ? "vecina" : "duena", data.accion]).sort(), [
    ["duena", "recordatorio_2h"], ["vecina", "recordatorio_1d"], ["vecina", "recordatorio_2h"],
  ]);
});

// --- Con lo que hace la app: crear, apuntarse, salir, cambiar la fecha y cancelar ------------------------

/** Un mes después de hoy: la app no deja crear un evento en el pasado, y estas pruebas la usan con el reloj de verdad. */
const EN_UN_MES = partesEnPuebla(new Date(Date.now() + 30 * 24 * 60 * MINUTO).toISOString()).fecha;
const como = <T>(quien: string, sql: string, params: unknown[]): Promise<T[]> => comoUsuario(db, quien, () => filas<T>(sql, params));

async function eventoDeLaApp() {
  const { duena, vecina, comunidad } = await unaComunidad();
  const { evento } = sola(await como<{ evento: string }>(duena,
    "SELECT public.crear_evento_comunidad($1, 'Bazar', $2, 'La placita') ->> 'event_id' AS evento", [comunidad, `${EN_UN_MES} 18:00-06`]));
  await como(vecina, "SELECT public.alternar_asistencia_evento($1, true)", [evento]);
  // El aviso de «evento nuevo», aparte.
  await db.exec("DELETE FROM public.notifications");
  return { duena, vecina, comunidad, evento };
}

/** Los datos del formulario de editar, como estaban al abrirlo. */
const abrirFormulario = async (evento: string): Promise<Record<string, unknown>> => (await fila<{ d: Record<string, unknown> }>(
  `SELECT to_jsonb(x) AS d FROM (SELECT titulo, descripcion, inicia_at, termina_at, lugar_nombre, lugar_direccion, lugar_lat, lugar_lng,
     foto_path, cupo FROM public.community_events WHERE id = $1) x`, [evento])).d;
/** Guarda el evento con otra fecha desde el formulario. Falla con PT409 si alguien lo cambió desde que se abrió. */
const moverA = (quien: string, evento: string, inicia: string, abierto: Record<string, unknown>) => como(quien,
  `SELECT public.editar_evento_comunidad_v2(p_event_id => $1, p_titulo => 'Bazar', p_descripcion => '', p_inicia_at => $2,
     p_lugar_nombre => 'La placita', p_abierto => $3::jsonb)`, [evento, `${inicia}-06`, JSON.stringify(abierto)]);

probar("si la fecha cambia antes de avisar, solo se recuerda la nueva", async () => {
  const { duena, evento } = await eventoDeLaApp();
  const nueva = `${diaSiguiente(diaSiguiente(EN_UN_MES))} 13:00`;
  await moverA(duena, evento, nueva, await abrirFormulario(evento));
  assert.deepEqual([await avisar(`${diaAnterior(EN_UN_MES)} 18:00`), await avisar(`${EN_UN_MES} 16:00`)], [0, 0]);
  assert.equal(await avisar(`${diaSiguiente(EN_UN_MES)} 13:00`), 1);
  const { dia } = diaYHora(nueva);
  assert.deepEqual((await avisos(evento)).map((a) => a.mensaje), [`Mañana, ${dia}, a la 1:00 p.m. en La placita`]);
});

probar("si cambia después de avisar, vuelve a sonar para la fecha nueva; si regresa a la misma, no", async () => {
  const { duena, evento } = await eventoDeLaApp();
  const abierto = await abrirFormulario(evento);
  assert.equal(await avisar(`${diaAnterior(EN_UN_MES)} 17:15`), 1);

  // Recordar no es cambiar el evento: a quien tenía el formulario abierto se le guarda.
  const nueva = `${diaSiguiente(EN_UN_MES)} 20:00`;
  await moverA(duena, evento, nueva, abierto);
  await deshacer(async () => {
    await moverA(duena, evento, `${EN_UN_MES} 18:00`, await abrirFormulario(evento));
    assert.equal(await avisar(`${diaAnterior(EN_UN_MES)} 17:30`), 0, "de esa fecha ya se avisó");
    assert.equal(await avisar(`${EN_UN_MES} 16:00`), 1);
  });
  assert.equal(await avisar(`${EN_UN_MES} 16:00`), 0, "a las dos horas antes de la fecha vieja, nada");
  assert.equal(await avisar(`${EN_UN_MES} 19:15`), 1);
  assert.equal(await avisar(`${diaSiguiente(EN_UN_MES)} 18:00`), 1);
  assert.deepEqual(await cuales(evento), ["1d", "1d", "2h"]);
  assert.deepEqual(await marcas(evento), { vispera: nueva, dos_horas: nueva });

  // Y si se recorre una hora cuando ya se avisó de las dos, avisa otra vez.
  await moverA(duena, evento, `${diaSiguiente(EN_UN_MES)} 21:00`, await abrirFormulario(evento));
  assert.equal(await avisar(`${diaSiguiente(EN_UN_MES)} 19:00`), 1);
});

probar("aunque la recorran en cada vuelta, el recordatorio se repite a lo más una vez por hora", async () => {
  const { duena, evento } = await eventoDeLaApp();
  const sonaron: string[] = [];
  for (const [i, ahora] of cada(15, `${EN_UN_MES} 16:00`, `${EN_UN_MES} 19:00`).entries()) {
    await moverA(duena, evento, masMinutos(ahora, 90), await abrirFormulario(evento));
    // pg_cron no arranca en el segundo exacto: aquí, de una hora a la siguiente faltan unos segundos para la hora.
    if (await avisar(`${ahora}:${String(50 - 4 * i).padStart(2, "0")}`) === 1) sonaron.push(ahora.slice(11));
  }
  // El primero, la primera corrección, y de ahí uno por hora.
  assert.deepEqual(sonaron, ["16:00", "16:15", "17:15", "18:15"]);
  // Ya sin moverla, suena una vez más, con la hora que quedó.
  assert.deepEqual([await avisar(`${EN_UN_MES} 19:15`), await avisar(`${EN_UN_MES} 19:30`)], [1, 0]);
  assert.deepEqual(await marcas(evento), { vispera: null, dos_horas: `${EN_UN_MES} 20:15` });
});

probar("ni la primera corrección ni el primer aviso de cada tipo esperan esa hora, que ya sería tarde", async () => {
  const [ayer, hoy, manana] = [diaAnterior(EN_UN_MES), EN_UN_MES, diaSiguiente(EN_UN_MES)];
  type Vuelta = [ahora: string, sale: "1d" | "2h", seMovioA?: string];
  const historias: Vuelta[][] = [
    // Se adelanta, o pasa a mañana, cuando acaba de salir el de dos horas antes.
    [[`${ayer} 17:15`, "1d"], [`${hoy} 16:00`, "2h"], [`${hoy} 16:15`, "2h", `${hoy} 17:00`]],
    [[`${ayer} 17:15`, "1d"], [`${hoy} 16:00`, "2h"], [`${hoy} 16:15`, "1d", `${manana} 15:30`]],
    // La víspera se corrige la hora, y enseguida pasa a ser ese mismo día.
    [[`${ayer} 17:15`, "1d"], [`${ayer} 17:30`, "1d", `${hoy} 18:15`], [`${ayer} 17:45`, "2h", `${ayer} 19:00`]],
  ];
  for (const historia of historias) {
    await deshacer(async () => {
      const { duena, evento } = await eventoDeLaApp();
      for (const [ahora, , seMovioA] of historia) {
        if (seMovioA) await moverA(duena, evento, seMovioA, await abrirFormulario(evento));
        assert.equal(await avisar(ahora), 1, `${ahora}, para ${seMovioA ?? "la fecha de siempre"}`);
      }
      assert.deepEqual(await cuales(evento), historia.map(([, sale]) => sale).sort());
    });
  }
});

probar("quien se arrepiente o sale de la comunidad deja de recibirlos, y cancelar los calla", async () => {
  const { duena, vecina, comunidad, evento } = await eventoDeLaApp();
  const vispera = `${diaAnterior(EN_UN_MES)} 17:15`;
  const callan: Array<[que: string, quien: string, sql: string, id: string]> = [
    ["ya no voy", vecina, "SELECT public.alternar_asistencia_evento($1, false)", evento],
    ["salir", vecina, "SELECT public.alternar_membresia_comunidad($1)", comunidad],
    ["cancelar", duena, "SELECT public.cancelar_evento_comunidad($1)", evento],
    ["eliminar la comunidad", duena, "SELECT public.archivar_comunidad($1)", comunidad],
  ];
  for (const [que, quien, sql, id] of callan) {
    await deshacer(async () => {
      await como(quien, sql, [id]);
      assert.equal(await avisar(vispera), 0, que);
    });
  }
  assert.equal(await avisar(vispera), 1);
});

// --- La marca ------------------------------------------------------------------------------------------

probar("recordar solo escribe su marca: nada más del evento se mueve, ni cuándo se editó", async () => {
  const { evento } = await unEvento();
  await db.query("UPDATE public.community_events SET updated_at = '2026-12-01', ultimo_aviso_cambio_at = '2026-12-02' WHERE id = $1", [evento]);
  const sinMarcas = () => fila("SELECT to_jsonb(e) - 'recordatorio_1d_de' - 'recordatorio_2h_de' AS e FROM public.community_events e WHERE id = $1", [evento]);
  const antes = await sinMarcas();
  assert.equal(await avisar(VISPERA), 1);
  assert.deepEqual([await sinMarcas(), await marcas(evento)], [antes, { vispera: SABADO, dos_horas: null }]);
  assert.equal(await avisar(DOS_HORAS_ANTES), 1);
  assert.deepEqual([await sinMarcas(), await marcas(evento)], [antes, { vispera: SABADO, dos_horas: SABADO }]);
  // Hoy ningún disparador corre al cambiar un evento. Si llega a haber uno, hay que ver qué hace con la marca.
  assert.deepEqual(await filas("SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.community_events'::regclass AND NOT tgisinternal"), []);
});

/** Hace fallar lo que se escriba en esa tabla cuando se cumpla la condición. */
const fallarEn = (tabla: string, cuando: string, condicion: string) => db.exec(`
  CREATE FUNCTION prueba.falla() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'falla de prueba'; END $f$;
  CREATE TRIGGER falla BEFORE ${cuando} ON public.${tabla} FOR EACH ROW WHEN (${condicion}) EXECUTE FUNCTION prueba.falla();`);

probar("un evento que falla no calla a los demás, no queda a medias y se reintenta en la vuelta siguiente", async () => {
  // El que falla empieza antes, y por eso va primero.
  const { comunidad, vecina, evento: falla } = await unEvento("2026-12-26 17:45");
  const bueno = await nuevoEvento(comunidad);
  await van(bueno, vecina);
  for (const [tabla, cuando, condicion] of [
    // No se pudo escribir el aviso: comunidad_notifica_varios no lanza, contesta que no avisó a nadie.
    ["notifications", "INSERT", `NEW.data ->> 'event_id' = '${falla}'`],
    // O no se pudo poner la marca, con los avisos ya escritos.
    ["community_events", "UPDATE", `NEW.id = '${falla}'`],
  ] as const) {
    await deshacer(async () => {
      await fallarEn(tabla, cuando, condicion);
      assert.deepEqual([await avisar(DOS_HORAS_ANTES), await avisar("2026-12-26 16:15")], [1, 0], tabla);
      assert.deepEqual([await cuales(falla), (await marcas(falla)).dos_horas, await cuales(bueno)], [[], null, ["2h"]], tabla);
      await db.exec(`DROP TRIGGER falla ON public.${tabla}`);
      assert.equal(await avisar("2026-12-26 16:30"), 1, tabla);
      assert.deepEqual([await cuales(falla), await cuales(bueno)], [["2h"], ["2h"]], tabla);
    });
  }
});

probar("en una vuelta caben 200 eventos, primero los más próximos; los que no tienen a quién avisar no ocupan lugar", async () => {
  const { comunidad, vecina } = await unaComunidad();
  // El 1 es el último en empezar. A los del 204 en adelante, que empiezan antes que todos, no va nadie.
  await db.query(`
    WITH nuevos AS (
      INSERT INTO public.community_events (community_id, titulo, inicia_at, lugar_nombre)
      SELECT $1, 'Evento ' || n, '2026-12-26 18:00-06'::timestamptz - n * interval '1 second', 'La placita' FROM generate_series(1, 210) n
      RETURNING id, titulo)
    INSERT INTO public.community_event_rsvps (event_id, user_id)
    SELECT id, $2 FROM nuevos WHERE substr(titulo, 8)::int <= 203`, [comunidad, vecina]);
  assert.equal(await avisar(DOS_HORAS_ANTES), 200);
  const faltan = await filas<{ titulo: string }>(
    "SELECT titulo FROM public.community_events WHERE recordatorio_2h_de IS NULL AND asistentes_count > 0 ORDER BY titulo");
  assert.deepEqual(faltan.map(({ titulo }) => titulo), ["Evento 1", "Evento 2", "Evento 3"]);
  assert.deepEqual([await avisar("2026-12-26 16:15"), await avisar("2026-12-26 16:30")], [3, 0]);
});

// --- El teléfono -----------------------------------------------------------------------------------------

probar("cada recordatorio llega a send-push una vez por persona, con todo su texto; los demás avisos de eventos no", async () => {
  const { duena, vecina, comunidad } = await unaComunidad();
  const evento = await nuevoEvento(comunidad, "2026-12-23 12:30", { titulo: "x".repeat(120), lugar: "y".repeat(120) });
  await van(evento, duena, vecina);
  const salieron = async () => {
    const llamadas = await filas<{ body: { type: string; table: string; record: Aviso } }>("SELECT body FROM net.llamadas ORDER BY n");
    await db.exec("DELETE FROM net.llamadas");
    return llamadas.map(({ body }) => body);
  };
  // La víspera de un miércoles es el texto más largo que hay.
  assert.equal(await avisar("2026-12-22 12:30"), 1);
  const suenan = await salieron();
  assert.deepEqual(suenan.map(({ type, table, record }) => [type, table, record.tipo, record.user_id]).sort(),
    [duena, vecina].sort().map((id) => ["INSERT", "notifications", TIPO, id]));
  const sinLeerNada = { from: (tabla: string) => assert.fail(`no hace falta leer ${tabla}`) };
  for (const { record } of suenan) {
    const { titulo, cuerpo } = await textoDelAviso(sinLeerNada, "notifications", { ...record });
    assert.equal(cuerpo, `Mañana, miércoles 23, a las 12:30 p.m. en ${"y".repeat(120)}`);
    assert.match(titulo, /^Recordatorio: x+…$/);
  }

  await db.query("SELECT public.comunidad_notifica_varios($1, 'comunidad_evento', 'Evento nuevo', 'Bazar', '{}')", [[duena, vecina]]);
  assert.deepEqual(await salieron(), []);
});

// --- Permisos, repetición y regreso ----------------------------------------------------------------------------

probar("nadie la corre desde la app, ni lee o escribe las marcas", async () => {
  const { vecina } = await unEvento();
  for (const rol of ["anon", "authenticated", "service_role"]) {
    assert.equal((await fila<{ p: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS p", [rol, TAREA])).p, false, rol);
  }
  await aLas(VISPERA);
  for (const sql of [
    `SELECT ${TAREA}`,
    // Sin WHERE: el permiso que falta tiene que ser el de la marca, y no el de otra columna.
    ...["recordatorio_1d_de", "recordatorio_2h_de", "recordatorio_repetido_at"].flatMap((marca) => [
      `SELECT ${marca} FROM public.community_events`, `UPDATE public.community_events SET ${marca} = NULL`,
    ]),
  ]) {
    await deshacer(async () => {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [vecina]);
      await db.exec("SAVEPOINT intento; SET LOCAL ROLE authenticated;");
      await assert.rejects(db.query(sql), (error: { code?: string }) => error.code === "42501", sql);
      await db.exec("ROLLBACK TO SAVEPOINT intento");
    });
  }
  assert.equal(await avisar(VISPERA), 1);
});

probar("corre cada 15 minutos a todas horas, y no toma los eventos que ya tiene otra tarea", async () => {
  assert.deepEqual(await filas("SELECT * FROM cron.job"), [
    { jobname: "recordatorios-de-eventos", schedule: "*/15 * * * *", command: `SELECT ${TAREA}` },
  ]);
  const { prosrc, prosecdef, proconfig } = await fila<{ prosrc: string; prosecdef: boolean; proconfig: string[] }>(
    "SELECT prosrc, prosecdef, proconfig FROM pg_proc WHERE oid = $1::regprocedure", [TAREA]);
  assert.match(prosrc, /FOR UPDATE OF e SKIP LOCKED/);
  assert.deepEqual([prosecdef, proconfig], [false, ['search_path=""']]);
});

probar("agrega una función y no cambia ninguna; aplicarla otra vez no repite avisos ni calla los que faltan", async () => {
  const despues = await foto(db);
  assert.deepEqual(despues.filter((linea) => !linea.startsWith(TAREA.replace("public.", ""))), funcionesDeAntes);
  assert.equal(despues.length, funcionesDeAntes.length + 1);

  const { evento } = await unEvento();
  assert.equal(await avisar(VISPERA), 1);
  await db.exec(migracion);
  assert.deepEqual(await foto(db), despues);
  assert.equal((await filas("SELECT 1 FROM cron.job")).length, 1);
  assert.deepEqual([await avisar("2026-12-25 17:30"), await avisar(DOS_HORAS_ANTES)], [0, 1]);
  assert.deepEqual(await cuales(evento), ["1d", "2h"]);
});

probar("tal como está escrita, corre con el reloj de la base", async () => {
  await db.exec(escrita);
  const { comunidad, vecina } = await unaComunidad();
  const evento = await nuevoEvento(comunidad, enPuebla(Date.now() + 90 * MINUTO));
  await van(evento, vecina);
  assert.equal((await fila<{ n: number }>(`SELECT ${TAREA} AS n`)).n, 1);
  assert.deepEqual(await cuales(evento), ["2h"]);
});

probar("no borra nada: se puede aplicar sin confirmar en pantalla", async () => {
  assert.doesNotMatch(escrita, /\b(delete|drop|truncate)\b/i);
});

/** Aplicarla desde cero falla con ese motivo, y no deja la función. */
async function noSeAplica(sql: string, motivo: RegExp): Promise<void> {
  await db.exec("SAVEPOINT intento");
  await assert.rejects(db.exec(sql), motivo);
  await db.exec("ROLLBACK TO SAVEPOINT intento");
  assert.equal((await fila<{ f: string | null }>("SELECT to_regprocedure($1)::text AS f", [TAREA])).f, null);
}

probar("si los acentos llegan estropeados, se detiene sin dejar nada", async () => {
  await db.exec(regreso);
  await noSeAplica(migracion.replaceAll("á", "Ã¡"), /acentos/);
});

probar("si el teléfono ya suena por algo que su lista no trae, se detiene en vez de callarlo", async () => {
  await db.exec(regreso);
  await db.exec(`CREATE OR REPLACE TRIGGER push_on_notification_pgnet AFTER INSERT ON public.notifications FOR EACH ROW
    WHEN (NEW.tipo IN ('recordatorio_cita_1d', 'un_aviso_de_despues')) EXECUTE FUNCTION public.call_send_push_on_notification()`);
  await noSeAplica(migracion, /un_aviso_de_despues/);
});

probar("el regreso quita la tarea y deja los avisos, las marcas y el teléfono; al volver, nadie recibe lo mismo", async () => {
  await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227001100'), ('20261229000200')");
  const { vecina, evento } = await unEvento();
  assert.equal(await avisar(VISPERA), 1);
  await db.exec(regreso);
  assert.deepEqual(await foto(db), funcionesDeAntes);
  assert.deepEqual(await filas("SELECT * FROM cron.job"), []);
  assert.deepEqual(await filas("SELECT version FROM supabase_migrations.schema_migrations"), [{ version: "20261227001100" }]);
  assert.deepEqual([await cuales(evento), await marcas(evento)], [["1d"], { vispera: SABADO, dos_horas: null }]);
  // Las citas y las ofertas siguen sonando.
  await db.exec("DELETE FROM net.llamadas");
  await db.query("SELECT public.comunidad_notifica_varios($1, 'recordatorio_cita_1h', 'Cita en 1 hora', 'Corte', '{}')", [[vecina]]);
  assert.equal((await filas("SELECT 1 FROM net.llamadas")).length, 1);

  await db.exec(migracion);
  assert.deepEqual([await avisar("2026-12-25 17:30"), await avisar(DOS_HORAS_ANTES)], [0, 1]);
  assert.deepEqual(await cuales(evento), ["1d", "2h"]);
});
