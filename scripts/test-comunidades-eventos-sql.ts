/**
 * Migracion de organizadores, seccion 3 (20261214120000): crear eventos, asistir y el aviso "nuevo", con las
 * funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). PGlite tiene una sola
 * conexion: "dos personas toman el ultimo lugar a la vez" se prueba en secuencia, y se exige que asistir tome la
 * fila del evento con FOR UPDATE despues de la llave de membresia (design.md D3). Lo que ve cada quien (las
 * lecturas, la privada, el bloqueo con el dueno, salir y asistentes_de_evento) y los permisos:
 * test-comunidades-eventos-lecturas-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-eventos-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface Creado { event_id: string; post_id: string }
interface Asistencia { asistire: boolean; asistentes_count: number }
/** Argumentos de crear_evento_comunidad; `inicia` y `termina` son intervalos desde now(). */
interface OpcionesEvento {
  titulo?: string; inicia?: string | null; lugar?: string; descripcion?: string; termina?: string | null;
  direccion?: string | null; lat?: number | null; lng?: number | null; foto?: string | null; cupo?: number | null;
}
interface OpcionesDirecto { cancelado?: boolean; oculto?: boolean; creado?: string }
interface Aviso { user_id: string; tipo: string; titulo: string; mensaje: string; data: unknown; leida: boolean }

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const TITULO = /^El titulo debe tener entre 3 y 120 caracteres\.$/;
const DESCRIPCION = /^La descripcion no puede pasar de 2000 caracteres\.$/;
const FUTURO = /^El evento debe empezar en el futuro\.$/;
const UN_ANO = /^El evento no puede ser dentro de mas de un ano\.$/;
const FIN = /^El fin debe ser despues del inicio y a lo mas 14 dias despues\.$/;
const LUGAR = /^El lugar debe tener entre 3 y 120 caracteres\.$/;
const DIRECCION = /^La direccion no puede pasar de 200 caracteres\.$/;
const UBICACION = /^Ubicacion invalida\.$/;
const FOTO = /^Foto invalida\.$/;
const CUPO = /^El cupo va de 1 a 100000\.$/;
const TOPE_DIA = /^Esta comunidad ya creo 5 eventos hoy\. Intentalo manana\.$/;
const TOPE_PROXIMOS = /^Ya hay 30 eventos proximos en esta comunidad\.$/;
const EVENTO_NO_DISPONIBLE = /^Ese evento no esta disponible\.$/;
const YA_PASO = /^Ese evento ya paso\.$/;
const CANCELADO = /^Ese evento esta cancelado\.$/;
const UNETE = /^Unete a la comunidad para asistir\.$/;
const SIN_LUGARES = /^Ya no hay lugares para este evento\.$/;

const CREAR_FIRMA = "public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, "
  + "double precision, double precision, text, integer)";
const ASISTIR_FIRMA = "public.alternar_asistencia_evento(uuid, boolean)";
const VARIOS_FIRMA = "public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)";

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}

/** `n` perfiles nuevos, creados uno tras otro. */
async function perfiles<N extends number>(n: N): Promise<Ids<N>> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await nuevoPerfil(db));
  return ids as Ids<N>;
}

/** Una consulta como esa persona: authenticated, o el rol que se pida. */
const como = <T>(userId: string | null, sql: string, params: unknown[], rol?: Parameters<typeof comoUsuario>[3]) =>
  comoUsuario(db, userId, () => db.query<T>(sql, params), rol);

/** Una RPC de un solo valor como esa persona: `select public.<fn>($1, ...) as r`. */
function rpc<T>(userId: string | null, fn: string, args: unknown[]) {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  return como<{ r: T }>(userId, `select public.${fn}(${marcas}) as r`, args);
}
/** El valor `r` de una RPC que salio bien. */
const valor = async <T>(p: Promise<{ rows: { r: T }[] }>): Promise<T> => sola((await p).rows).r;
/** La unica fila, o el numero `n`, de una consulta como postgres (sin RLS). */
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);
const numero = async (sql: string, params: unknown[]): Promise<number> => (await fila<{ n: number }>(sql, params)).n;
/** El texto de una funcion como lo guarda Postgres. */
const definicion = async (firma: string): Promise<string> =>
  (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).d;

/** La fecha de un aviso en hora de Puebla (UTC-6 todo el ano), como `24/12/2026, 7:30 p.m.`. */
function fechaDeAviso(instante: Date): string {
  const p = new Date(instante.getTime() - 6 * 3_600_000);
  const dos = (n: number) => String(n).padStart(2, "0");
  const h = p.getUTCHours();
  return `${dos(p.getUTCDate())}/${dos(p.getUTCMonth() + 1)}/${p.getUTCFullYear()}, `
    + `${h % 12 === 0 ? 12 : h % 12}:${dos(p.getUTCMinutes())} ${h < 12 ? "a.m." : "p.m."}`;
}

const CREAR = `select public.crear_evento_comunidad($1, $2, now() + $3::interval, $4, $5, now() + $6::interval,
  $7, $8, $9, $10, $11) as r`;
/** crear_evento_comunidad como esa persona; sin opciones, un evento valido dentro de 3 dias. */
function pedirEvento(userId: string | null, comunidad: string, o: OpcionesEvento = {}) {
  return como<{ r: Creado }>(userId, CREAR, [comunidad, o.titulo ?? "Limpieza del parque",
    o.inicia === undefined ? "3 days" : o.inicia, o.lugar ?? "Parque del barrio", o.descripcion ?? "",
    o.termina ?? null, o.direccion ?? null, o.lat ?? null, o.lng ?? null, o.foto ?? null, o.cupo ?? null]);
}
const crearEvento = (u: string, comunidad: string, o?: OpcionesEvento) => valor(pedirEvento(u, comunidad, o));
const pedirAsistir = (u: string | null, evento: string, si: boolean | null) =>
  rpc<Asistencia>(u, "alternar_asistencia_evento", [evento, si]);
const asistir = (u: string, evento: string, si: boolean) => valor(pedirAsistir(u, evento, si));

/** Evento insertado directo, para fechas o estados que la RPC no deja crear; `inicia` y `creado` son intervalos. */
const eventoDirecto = async (comunidad: string, inicia: string, o: OpcionesDirecto = {}) =>
  (await fila<{ id: string }>(
    `insert into public.community_events
       (community_id, titulo, inicia_at, lugar_nombre, cancelado_at, oculto_por_moderacion, created_at)
     values ($1, 'Evento directo', now() + $2::interval, 'Parque del barrio', case when $3::boolean then now() end,
             $4, now() - $5::interval)
     returning id`,
    [comunidad, inicia, o.cancelado ?? false, o.oculto ?? false, o.creado ?? "0 seconds"],
  )).id;
const marcar = (evento: string, cambio: string) =>
  db.query(`update public.community_events set ${cambio} where id = $1`, [evento]);
const suspender = (u: string) => db.query("update public.profiles set is_hidden = true where id = $1", [u]);

const contador = (evento: string) =>
  numero("select asistentes_count as n from public.community_events where id = $1", [evento]);
const asistentes = async (evento: string): Promise<string[]> =>
  (await db.query<{ user_id: string }>(
    "select user_id from public.community_event_rsvps where event_id = $1 order by created_at", [evento],
  )).rows.map((f) => f.user_id);
/** Lo escrito en una comunidad: eventos, publicaciones y avisos que la nombran. */
const escrito = (comunidad: string) =>
  fila<{ eventos: number; publicaciones: number; avisos: number }>(
    `select (select count(*)::int from public.community_events where community_id = $1::uuid) as eventos,
            (select count(*)::int from public.community_posts where community_id = $1::uuid) as publicaciones,
            (select count(*)::int from public.notifications where data->>'community_id' = $1::uuid::text) as avisos`,
    [comunidad],
  );

/** `n` miembros nuevos de una comunidad en una sola sentencia. */
const MIEMBROS_EN_BLOQUE = `
  with u as (insert into auth.users (id) select gen_random_uuid() from generate_series(1, $2::int) returning id),
       p as (insert into public.profiles (id, nombre, username)
             select id, 'Vecino', 'u_' || left(replace(id::text, '-', ''), 24) from u returning id)
  insert into public.community_members (community_id, user_id, role) select $1, id, 'member' from p`;

// --- Pruebas del plan (Tarea 4, paso 1) ---------------------------------------

test("el mando crea un evento y los miembros se enteran", async () => {
  const [owner, moderador, a, b, oculto, bloqueador] = await perfiles(6);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  for (const m of [a, b, oculto, bloqueador]) await nuevoMiembro(db, comunidad, m);
  await suspender(oculto);
  await bloquear(db, bloqueador, moderador);
  const cuota = await numero("select count(*)::int as n from public.community_post_quota", []);

  const { event_id, post_id } = await crearEvento(moderador, comunidad,
    { titulo: "  Limpieza del parque  ", lugar: " Parque del barrio  ", inicia: "10 days" });

  // El evento guarda el texto ya recortado; su hilo es una publicacion de quien lo creo, con el titulo.
  const evento = await fila<{ inicia_at: Date }>(
    `select community_id, creado_por, post_id, titulo, lugar_nombre, asistentes_count, cancelado_at,
            oculto_por_moderacion, inicia_at
       from public.community_events where id = $1`, [event_id]);
  const { inicia_at, ...resto } = evento;
  assert.deepEqual(resto, { community_id: comunidad, creado_por: moderador, post_id, titulo: "Limpieza del parque",
    lugar_nombre: "Parque del barrio", asistentes_count: 0, cancelado_at: null, oculto_por_moderacion: false });
  const hilo = await fila(
    "select community_id, author_id, parent_post_id, cuerpo, imagenes from public.community_posts where id = $1",
    [post_id]);
  assert.deepEqual(hilo, { community_id: comunidad, author_id: moderador, parent_post_id: null,
    cuerpo: "Limpieza del parque", imagenes: [] });
  // El hilo no gasta la cuota de publicaciones: los eventos tienen su tope (D3, D9).
  assert.equal(await numero("select count(*)::int as n from public.community_post_quota", []), cuota);

  // Aviso "nuevo" al owner y a los dos miembros; no a quien lo creo, al oculto ni a quien bloqueo al moderador.
  const { nombre } = await fila<{ nombre: string }>("select nombre from public.communities where id = $1", [comunidad]);
  const { rows } = await db.query<Aviso>(
    `select user_id, tipo, titulo, mensaje, data, leida from public.notifications
      where tipo = 'comunidad_evento' and data->>'event_id' = $1::uuid::text`, [event_id]);
  assert.deepEqual(rows.map((r) => r.user_id).sort(), [owner, a, b].sort());
  for (const aviso of rows) {
    assert.deepEqual(aviso, { user_id: aviso.user_id, tipo: "comunidad_evento", titulo: `Evento nuevo en ${nombre}`,
      mensaje: `Limpieza del parque: ${fechaDeAviso(inicia_at)} en Parque del barrio`,
      data: { community_id: comunidad, event_id, accion: "nuevo" }, leida: false });
  }
  // La fecha del aviso es la del plan: 01:30 UTC del 25 es 7:30 p.m. del 24 en Puebla.
  assert.equal(fechaDeAviso(new Date("2026-12-25T01:30:00Z")), "24/12/2026, 7:30 p.m.");
});

test("solo el mando crea eventos", async () => {
  const [owner, miembro, ajeno] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);

  for (const u of [miembro, ajeno]) await esperaError(pedirEvento(u, comunidad), SOLO_MANDO, "42501");
  await esperaError(pedirEvento(null, comunidad), SIN_SESION, "42501");
  assert.deepEqual(await escrito(comunidad), { eventos: 0, publicaciones: 0, avisos: 0 });

  // El owner si: un evento, su hilo y el aviso al miembro.
  await crearEvento(owner, comunidad);
  assert.deepEqual(await escrito(comunidad), { eventos: 1, publicaciones: 1, avisos: 1 });
});

test("crear exige cuenta no suspendida y comunidad viva", async () => {
  const [owner, moderador] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await esperaError(pedirEvento(owner, null as unknown as string), FALTAN_DATOS, "22023");

  await suspender(moderador);
  await esperaError(pedirEvento(moderador, comunidad), SUSPENDIDA, "42501");
  for (const cambio of ["archived_at = now()", "archived_at = null, is_hidden = true"]) {
    await db.query(`update public.communities set ${cambio} where id = $1`, [comunidad]);
    await esperaError(pedirEvento(owner, comunidad), NO_DISPONIBLE, "P0002");
  }
  assert.deepEqual(await escrito(comunidad), { eventos: 0, publicaciones: 0, avisos: 0 });
});

/**
 * Corre `fn` con la comprobacion de la foto cambiada por una que ademas hace `cambio` en la comunidad. Va entre la
 * primera lectura de la comunidad y la llave: crear ve lo mismo que cuando otra persona la elimina en ese momento.
 */
async function siMientrasTanto(cambio: string, fn: () => Promise<void>): Promise<void> {
  const REAL = "public.community_post_imagenes_validas(text[], uuid, uuid)";
  await db.exec(`
    alter function ${REAL} rename to imagenes_validas_real;
    create function public.community_post_imagenes_validas(p_imagenes text[], p_author_id uuid, p_community_id uuid)
      returns boolean language sql volatile
      as 'update public.communities set ${cambio} where id = p_community_id returning true';`);
  try {
    await fn();
  } finally {
    await db.exec(`
      drop function ${REAL};
      alter function public.imagenes_validas_real(text[], uuid, uuid) rename to community_post_imagenes_validas;`);
  }
}

test("si la comunidad se elimina u oculta mientras se crea, no queda evento, hilo ni aviso", async () => {
  const [owner, miembro] = await perfiles(2);
  for (const cambio of ["archived_at = now()", "is_hidden = true"]) {
    const comunidad = await nuevaComunidad(db, owner);
    await nuevoMiembro(db, comunidad, miembro);
    const conFoto = { foto: `${comunidad}/${owner}/cartel.webp` };
    await siMientrasTanto(cambio, () => esperaError(pedirEvento(owner, comunidad, conFoto), NO_DISPONIBLE, "P0002"));
    assert.deepEqual(await escrito(comunidad), { eventos: 0, publicaciones: 0, avisos: 0 });
  }
});

test("validaciones del evento", async () => {
  const [owner, otro] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const casos: [OpcionesEvento, RegExp][] = [
    [{ titulo: "ab" }, TITULO],
    // Se recorta antes de validar: gana el mensaje y no el CHECK de la tabla (23514).
    [{ titulo: "   ab   " }, TITULO],
    [{ titulo: "x".repeat(121) }, TITULO],
    [{ descripcion: "x".repeat(2001) }, DESCRIPCION],
    [{ inicia: null }, FALTAN_DATOS],
    [{ inicia: "-1 minute" }, FUTURO],
    [{ inicia: "366 days" }, UN_ANO],
    [{ inicia: "2 days", termina: "1 day" }, FIN],
    [{ inicia: "2 days", termina: "2 days" }, FIN],
    [{ inicia: "2 days", termina: "17 days" }, FIN],
    [{ lugar: "  ab " }, LUGAR],
    [{ direccion: "x".repeat(201) }, DIRECCION],
    [{ lat: 19.04 }, UBICACION],
    [{ lng: -98.2 }, UBICACION],
    [{ lat: 91, lng: -98.2 }, UBICACION],
    [{ lat: 19.04, lng: 181 }, UBICACION],
    [{ cupo: 0 }, CUPO],
    [{ cupo: 100001 }, CUPO],
    [{ foto: `${comunidad}/${otro}/foto.webp` }, FOTO],
    [{ foto: `${randomUUID()}/${owner}/foto.webp` }, FOTO],
    [{ foto: `${comunidad}/${owner}/../${otro}/foto.webp` }, FOTO],
  ];
  for (const [o, mensaje] of casos) await esperaError(pedirEvento(owner, comunidad, o), mensaje, "22023");
  assert.deepEqual(await escrito(comunidad), { eventos: 0, publicaciones: 0, avisos: 0 });

  // En el borde todo pasa, y lo que se guarda va recortado.
  const foto = `${comunidad}/${owner}/foto.webp`;
  const { event_id } = await crearEvento(owner, comunidad, { titulo: "x".repeat(120), inicia: "365 days",
    termina: "379 days", descripcion: ` ${"d".repeat(2000)} `, direccion: "  Calle 5 de Mayo 10  ", lat: -90,
    lng: 180, foto, cupo: 100000 });
  assert.deepEqual(
    await fila(`select char_length(descripcion) as descripcion, lugar_direccion, lugar_lat, lugar_lng, foto_path, cupo,
                       termina_at - inicia_at = interval '14 days' as catorce
                  from public.community_events where id = $1`, [event_id]),
    { descripcion: 2000, lugar_direccion: "Calle 5 de Mayo 10", lugar_lat: -90, lugar_lng: 180, foto_path: foto,
      cupo: 100000, catorce: true });
  // Una direccion en blanco no se guarda.
  const enBlanco = await crearEvento(owner, comunidad, { direccion: "   " });
  assert.equal((await fila<{ d: string | null }>(
    "select lugar_direccion as d from public.community_events where id = $1", [enBlanco.event_id])).d, null);
});

test("topes: 5 por dia y 30 proximos", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const primero = (await crearEvento(owner, comunidad)).event_id;
  for (let i = 1; i < 5; i++) await crearEvento(owner, comunidad);
  // Cancelar no devuelve el cupo del dia.
  await marcar(primero, "cancelado_at = now()");
  await esperaError(pedirEvento(owner, comunidad), TOPE_DIA, "23514");
  // Un dia despues ya no cuentan para el tope diario.
  await db.query("update public.community_events set created_at = now() - interval '25 hours' where community_id = $1",
    [comunidad]);

  // 4 proximos (el cancelado no cuenta) + 25 creados hace dias + 1 oculto por moderacion = 30.
  await db.query(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre, created_at)
     select $1, 'Evento ' || g, now() + make_interval(days => g), 'Parque del barrio', now() - interval '2 days'
       from generate_series(1, 25) g`, [comunidad]);
  const oculto = await eventoDirecto(comunidad, "1 hour", { oculto: true, creado: "2 days" });
  // Ni el que ya termino ni el cancelado cuentan.
  await eventoDirecto(comunidad, "-5 hours", { creado: "2 days" });
  await eventoDirecto(comunidad, "4 days", { cancelado: true, creado: "2 days" });
  await esperaError(pedirEvento(owner, comunidad), TOPE_PROXIMOS, "23514");

  // El oculto cuenta hasta que termina (sin hora de fin, 4 h despues de empezar).
  await marcar(oculto, "inicia_at = now() - interval '5 hours'");
  await crearEvento(owner, comunidad);

  // Dos creaciones a la vez en la misma comunidad las ordena una sola llave, tomada antes de contar.
  const crear = await definicion(CREAR_FIRMA);
  assert.equal(crear.match(/pg_advisory_xact_lock/g)?.length, 1);
  const llave = crear.search(/hashtextextended\(\s*'comunidad:eventos:'/);
  assert.ok(llave >= 0, "crear toma la llave comunidad:eventos");
  assert.ok(crear.search(/comunidades_limite\('eventos_24h'\)/) > llave, "los topes se cuentan con la llave tomada");
  assert.doesNotMatch(crear, /FOR (NO KEY )?UPDATE/);
});

test("asistir respeta el cupo", async () => {
  const [owner, a, b] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [a, b]) await nuevoMiembro(db, comunidad, m);
  const { event_id } = await crearEvento(owner, comunidad, { cupo: 1 });

  assert.deepEqual(await asistir(a, event_id, true), { asistire: true, asistentes_count: 1 });
  await esperaError(pedirAsistir(b, event_id, true), SIN_LUGARES, "23514");
  assert.deepEqual(await asistentes(event_id), [a]);
  // Quien ya va no choca con el cupo lleno; si deja su lugar, el otro entra.
  assert.deepEqual(await asistir(a, event_id, true), { asistire: true, asistentes_count: 1 });
  assert.deepEqual(await asistir(a, event_id, false), { asistire: false, asistentes_count: 0 });
  assert.deepEqual(await asistir(b, event_id, true), { asistire: true, asistentes_count: 1 });
  assert.deepEqual(await asistentes(event_id), [b]);

  // PGlite tiene una sola conexion: la carrera real la ordena la fila del evento FOR UPDATE, tomada despues
  // de la llave de membresia (el orden de salir de la comunidad) y sin la llave de mando.
  const def = await definicion(ASISTIR_FIRMA);
  assert.match(def, /FOR UPDATE/);
  const llave = def.search(/hashtextextended\(\s*'comunidad:membresia:'/);
  assert.ok(llave >= 0, "asistir toma la llave comunidad:membresia");
  assert.ok(def.search(/FOR UPDATE/) > llave, "la fila del evento va despues de la llave de membresia");
  assert.doesNotMatch(def, /comunidad:mando:/);
  assert.doesNotMatch(def, /UPDATE\s+(public\.)?communities/i);
});

test("doble toque en Asistire", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, vecino);
  const { event_id } = await crearEvento(owner, comunidad);

  const voy = { asistire: true, asistentes_count: 1 };
  const noVoy = { asistire: false, asistentes_count: 0 };
  assert.deepEqual([await asistir(vecino, event_id, true), await asistir(vecino, event_id, true)], [voy, voy]);
  assert.deepEqual(await asistentes(event_id), [vecino]);
  assert.deepEqual([await asistir(vecino, event_id, false), await asistir(vecino, event_id, false)], [noVoy, noVoy]);
  assert.deepEqual(await asistentes(event_id), []);
  await esperaError(pedirAsistir(vecino, event_id, null), FALTAN_DATOS, "22023");
});

test("no miembro, cancelado o pasado no asisten", async () => {
  const [owner, miembro, ajeno] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);
  const { event_id } = await crearEvento(owner, comunidad);

  // En una publica quien no es miembro ve el evento, pero para ir tiene que unirse.
  await esperaError(pedirAsistir(ajeno, event_id, true), UNETE, "42501");
  await esperaError(pedirAsistir(null, event_id, true), SIN_SESION, "42501");
  // Sin hora de fin, uno que empezo hace una hora sigue abierto; uno que empezo hace 5 h ya paso.
  const enCurso = await eventoDirecto(comunidad, "-1 hour");
  assert.deepEqual(await asistir(miembro, enCurso, true), { asistire: true, asistentes_count: 1 });
  await esperaError(pedirAsistir(miembro, await eventoDirecto(comunidad, "-5 hours"), true), YA_PASO, "22023");
  // Cancelado: no se marca, aunque ya fuera.
  await asistir(miembro, event_id, true);
  await marcar(event_id, "cancelado_at = now()");
  await esperaError(pedirAsistir(miembro, event_id, true), CANCELADO, "22023");
  // Dejar de ir siempre se puede: en el cancelado y en uno que ya termino.
  assert.deepEqual(await asistir(miembro, event_id, false), { asistire: false, asistentes_count: 0 });
  await marcar(enCurso, "inicia_at = now() - interval '5 hours'");
  assert.deepEqual(await asistir(miembro, enCurso, false), { asistire: false, asistentes_count: 0 });

  // Oculto por moderacion, igual que uno que no existe: el mismo error para ir y para dejar de ir.
  const oculto = (await crearEvento(owner, comunidad)).event_id;
  await asistir(miembro, oculto, true);
  await marcar(oculto, "oculto_por_moderacion = true");
  for (const si of [true, false]) {
    await esperaError(pedirAsistir(miembro, oculto, si), EVENTO_NO_DISPONIBLE, "P0002");
    await esperaError(pedirAsistir(miembro, randomUUID(), si), EVENTO_NO_DISPONIBLE, "P0002");
  }
  assert.deepEqual([await contador(oculto), await asistentes(oculto)], [1, [miembro]]);

  // Con la cuenta suspendida no se marca; dejar de ir si.
  const abierto = (await crearEvento(owner, comunidad)).event_id;
  await asistir(miembro, abierto, true);
  await suspender(miembro);
  await esperaError(pedirAsistir(miembro, abierto, true), SUSPENDIDA, "42501");
  assert.deepEqual(await asistir(miembro, abierto, false), { asistire: false, asistentes_count: 0 });
});

test("aviso nuevo a 200 miembros en una sola llamada", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await db.query(MIEMBROS_EN_BLOQUE, [comunidad, 200]);

  const { event_id } = await crearEvento(owner, comunidad);
  assert.equal(await numero(
    "select count(*)::int as n from public.notifications where data->>'event_id' = $1::uuid::text", [event_id]), 200);

  // Un solo INSERT ... SELECT para todos, sin una subtransaccion por miembro.
  const crear = await definicion(CREAR_FIRMA);
  assert.equal(crear.match(/comunidad_notifica_varios\(/g)?.length, 1);
  assert.doesNotMatch(crear, /comunidad_notifica\(/);
  const varios = await definicion(VARIOS_FIRMA);
  assert.equal(varios.match(/INSERT INTO/gi)?.length, 1);
  assert.doesNotMatch(varios, /\b(LOOP|FOREACH)\b/i);
});

test("comunidad_notifica_varios: sin nulos, ocultos ni repetidos; un error da 0", async () => {
  const [a, b, oculto] = await perfiles(3);
  await suspender(oculto);
  const sql = "select public.comunidad_notifica_varios($1::uuid[], $2, 'Titulo', 'Mensaje', $3::jsonb) as n";

  const { n } = await fila<{ n: number }>(sql, [[a, null, b, a, oculto, randomUUID()], "prueba_varios", { x: 1 }]);
  assert.equal(n, 2);
  const { rows } = await db.query<{ user_id: string; data: unknown }>(
    "select user_id, data from public.notifications where tipo = 'prueba_varios'");
  assert.deepEqual(rows.map((r) => r.user_id).sort(), [a, b].sort());
  assert.ok(rows.every((r) => JSON.stringify(r.data) === JSON.stringify({ x: 1 })));

  // Un error (tipo nulo: NOT NULL) no rompe a quien la llama: WARNING y 0, sin filas.
  assert.equal((await fila<{ n: number }>(sql, [[a], null, null])).n, 0);
  assert.equal(await numero("select count(*)::int as n from public.notifications where user_id = $1", [a]), 1);
  assert.equal((await fila<{ n: number }>(sql, [null, "prueba_varios", null])).n, 0);

  // Sin data queda '{}', como en comunidad_notifica; un arreglo vacio no escribe nada.
  const [c] = await perfiles(1);
  assert.equal((await fila<{ n: number }>(sql, [[c], "prueba_varios", null])).n, 1);
  assert.deepEqual(await fila("select data from public.notifications where user_id = $1", [c]), { data: {} });
  assert.equal((await fila<{ n: number }>(sql, [[], "prueba_varios", null])).n, 0);
});

test("comunidad_notifica_varios salta el perfil que otra sesion tiene bloqueado", async () => {
  // PGlite tiene una sola conexion: la carrera con un borrado no corre aqui (va en T21). Se fija en
  // la definicion: el unico INSERT toma los perfiles con FOR KEY SHARE SKIP LOCKED en la misma
  // sentencia, asi el perfil bloqueado FOR UPDATE en ese instante se salta en vez de esperarlo.
  const varios = await definicion(VARIOS_FIRMA);
  assert.match(varios, /INSERT INTO[^;]*\bFOR\s+KEY\s+SHARE\s+OF\s+pf\s+SKIP\s+LOCKED\s*;/i);
  assert.equal(varios.match(/SKIP\s+LOCKED/gi)?.length, 1);
});
