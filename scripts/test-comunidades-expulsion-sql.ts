/**
 * Migracion de organizadores, seccion "Miembros" (20261214120000): sacar y vetar miembros, quitar el veto, la lista
 * de vetados y los numeros del mando, con las funciones REALES de comunidades cargadas en PGlite
 * (scripts/lib/pglite-comunidades.ts). El veto lo garantizan los triggers de la seccion 1 (sus pruebas, en
 * test-comunidades-base-sql.ts); aqui se prueba puerta por puerta despues de una expulsion. PGlite tiene una sola
 * conexion: el orden de llaves y filas (cabecera de la migracion) se fija en la definicion de cada RPC.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-expulsion-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface Expulsion { expulsado: boolean; vetado: boolean }
interface VetoQuitado { veto_quitado: boolean }
interface Vetado { user_id: string; nombre: string; foto: string | null; vetado_at: Date }
/** Una fila de una pagina de vetados, con su vetado_at como texto (al microsegundo) para el cursor. */
interface VetadoEnPagina { user_id: string; desde: string }
interface UltimoEvento { event_id: string; titulo: string; inicia_at: string; asistentes_count: number }
interface Numeros {
  miembros_activos: number; altas_7d: number; altas_30d: number; altas_por_enlace: number;
  eventos_proximos: number; ultimos_eventos: UltimoEvento[];
}
interface Membresia { soy_miembro: boolean; miembros_count: number; archivada: boolean }
interface Solicitud { id: string; status: string; repetida: boolean }
interface Invitacion { invite_id: string; token: string }
interface Canje { community_id: string; resultado: string }
interface FilaSolicitud { status: string; resolved_by: string | null; resuelta: boolean }

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const NO_UNIRTE = /^No puedes unirte a esa comunidad\.$/;
const A_TI_MISMO = /^No puedes sacar tu propia cuenta\.$/;
const SOLO_MIEMBROS = /^Un moderador solo puede sacar a miembros\.$/;
const NO_ES_MIEMBRO = /^Esa persona no es miembro de la comunidad\.$/;
const PRIVADA = /^Esta comunidad es privada: solicita unirte y espera a que te acepten\.$/;
const EVENTO_NO_DISPONIBLE = /^Ese evento no esta disponible\.$/;
const REVOCADO = /^Este enlace ya no esta activo\. Pide uno nuevo a quien te lo compartio\.$/;

const SACAR_FIRMA = "public.expulsar_miembro_comunidad(uuid, uuid, boolean)";
const QUITAR_FIRMA = "public.quitar_veto_comunidad(uuid, uuid)";
const VETADOS_FIRMA = "public.vetados_de_comunidad(uuid, integer, timestamptz, uuid)";
const NUMEROS_FIRMA = "public.numeros_de_mi_comunidad(uuid)";
const CORRECCIONES = "supabase/migrations/20260912240000_comunidades_correcciones.sql";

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

/** Una consulta como esa persona (authenticated, o el rol que se pida); `null` = sin sesion. */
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
const numero = async (sql: string, params: unknown[] = []): Promise<number> =>
  (await fila<{ n: number }>(sql, params)).n;
/** El texto de una funcion como lo guarda Postgres. */
const definicion = async (firma: string): Promise<string> =>
  (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).d;

// Las RPC de esta seccion.
const pedirSacar = (u: string | null, comunidad: string | null, persona: string | null, vetar: boolean | null = true) =>
  rpc<Expulsion>(u, "expulsar_miembro_comunidad", [comunidad, persona, vetar]);
const sacar = (u: string, comunidad: string, persona: string, vetar = true) =>
  valor(pedirSacar(u, comunidad, persona, vetar));
const pedirQuitar = (u: string | null, comunidad: string | null, persona: string | null) =>
  rpc<VetoQuitado>(u, "quitar_veto_comunidad", [comunidad, persona]);
const vetados = async (u: string | null, comunidad: string): Promise<Vetado[]> =>
  (await como<Vetado>(u, "select * from public.vetados_de_comunidad($1)", [comunidad])).rows;
/** Una pagina de vetados; el cursor es el par (desde, desdeUser), los de la ultima fila de la pagina anterior. */
const pedirVetados = (u: string | null, comunidad: string, limite: number | null = 50, desde: string | null = null,
  desdeUser: string | null = null) =>
  como<VetadoEnPagina>(u, `select user_id, vetado_at::text as desde
                             from public.vetados_de_comunidad($1, $2, $3::timestamptz, $4::uuid)`,
  [comunidad, limite, desde, desdeUser]);
const paginaDeVetados = async (u: string | null, comunidad: string, limite: number | null = 50,
  ultima: VetadoEnPagina | null = null): Promise<VetadoEnPagina[]> =>
  (await pedirVetados(u, comunidad, limite, ultima?.desde ?? null, ultima?.user_id ?? null)).rows;
const numeros = async (u: string | null, comunidad: string): Promise<Numeros> =>
  sola((await como<Numeros>(u, "select * from public.numeros_de_mi_comunidad($1)", [comunidad])).rows);

// Las puertas de siempre.
const alternar = (u: string, comunidad: string) => rpc<Membresia>(u, "alternar_membresia_comunidad", [comunidad]);
const solicitar = (u: string, comunidad: string) => rpc<Solicitud>(u, "solicitar_union_comunidad", [comunidad, null]);
const resolver = (u: string, solicitud: string, aceptar: boolean) =>
  rpc<unknown>(u, "resolver_solicitud_union", [solicitud, aceptar]);
const crearEnlace = (u: string, comunidad: string, entraDirecto = true) =>
  valor(rpc<Invitacion>(u, "crear_invitacion_comunidad", [comunidad, 30, null, entraDirecto]));
const canjear = (u: string, token: string) => rpc<Canje>(u, "canjear_invitacion_comunidad", [token]);
const asistir = (u: string, evento: string) => rpc<unknown>(u, "alternar_asistencia_evento", [evento, true]);

// Estado guardado (se lee como postgres).
const estado = (comunidad: string, persona: string) =>
  fila<{ role: string; activa: boolean }>(
    "select role, left_at is null as activa from public.community_members where community_id = $1 and user_id = $2",
    [comunidad, persona]);
const vetos = (comunidad: string, persona: string) =>
  numero("select count(*)::int as n from public.community_bans where community_id = $1 and user_id = $2",
    [comunidad, persona]);
const solicitudes = async (comunidad: string, persona: string): Promise<FilaSolicitud[]> =>
  (await db.query<FilaSolicitud>(
    `select status, resolved_by, resolved_at is not null as resuelta from public.community_join_requests
      where community_id = $1 and user_id = $2 order by created_at, status`, [comunidad, persona])).rows;
const pendienteDe = async (comunidad: string, persona: string): Promise<string> =>
  (await fila<{ id: string }>(
    `select id from public.community_join_requests
      where community_id = $1 and user_id = $2 and status = 'pendiente'`, [comunidad, persona])).id;
/** El pase de una privada: la ultima solicitud resuelta de la persona es una aceptada. */
const pase = async (comunidad: string, persona: string): Promise<boolean> =>
  (await fila<{ p: boolean }>("select public.solicitud_aceptada_vigente($1, $2) as p", [comunidad, persona])).p;
const usos = (invite: string) => numero("select usos as n from public.community_invites where id = $1", [invite]);
/** revocada_at de un enlace como texto (al microsegundo), o null si sigue activo. */
const revocadaDe = async (invite: string): Promise<string | null> =>
  (await fila<{ r: string | null }>("select revocada_at::text as r from public.community_invites where id = $1",
    [invite])).r;
const totalAvisos = () => numero("select count(*)::int as n from public.notifications");
const suspender = (u: string, si = true) =>
  db.query("update public.profiles set is_hidden = $2 where id = $1", [u, si]);
const fecharAlta = (comunidad: string, persona: string, hace: string) =>
  db.query(
    "update public.community_members set joined_at = now() - $3::interval where community_id = $1 and user_id = $2",
    [comunidad, persona, hace]);
/** Una solicitud pendiente escrita directo en la tabla, sin las RPC (que no se la dejan a un miembro activo). */
const pendienteDirecta = (comunidad: string, persona: string) =>
  db.query("insert into public.community_join_requests (community_id, user_id) values ($1, $2)", [comunidad, persona]);

/** Todo lo que una expulsion rechazada no debe tocar. */
async function fotoDe(comunidad: string): Promise<unknown> {
  const filas = async (sql: string) => (await db.query(sql, [comunidad])).rows;
  return {
    miembros: await filas(
      "select user_id, role, left_at from public.community_members where community_id = $1 order by user_id"),
    vetos: await filas("select user_id from public.community_bans where community_id = $1 order by user_id"),
    solicitudes: await filas(
      "select user_id, status from public.community_join_requests where community_id = $1 order by user_id, status"),
    cuenta: await filas("select miembros_count from public.communities where id = $1"),
    avisos: await totalAvisos(),
  };
}

/** Evento directo en la tabla; `inicia` y `termina` son intervalos desde now(). */
const evento = async (comunidad: string, inicia: string,
  o: { titulo?: string; termina?: string; cancelado?: boolean; oculto?: boolean } = {}) =>
  (await fila<{ id: string }>(
    `insert into public.community_events
       (community_id, titulo, inicia_at, termina_at, lugar_nombre, cancelado_at, oculto_por_moderacion)
     values ($1, $2, now() + $3::interval, now() + $4::interval, 'Parque del barrio',
             case when $5::boolean then now() end, $6)
     returning id`,
    [comunidad, o.titulo ?? "Evento directo", inicia, o.termina ?? null, o.cancelado ?? false, o.oculto ?? false],
  )).id;
/** Asistencia directa (la RPC no deja marcar un evento que ya termino). */
const asistenciaDirecta = (eventoId: string, persona: string) =>
  db.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [eventoId, persona]);
/** El contador del evento y sus filas reales. */
const conteo = (eventoId: string) =>
  fila<{ contador: number; filas: number }>(
    `select e.asistentes_count as contador,
            (select count(*)::int from public.community_event_rsvps r where r.event_id = e.id) as filas
       from public.community_events e where e.id = $1`, [eventoId]);
const miembrosReales = (comunidad: string) =>
  fila<{ contador: number; filas: number }>(
    `select c.miembros_count as contador,
            (select count(*)::int from public.community_members m
              where m.community_id = c.id and m.left_at is null) as filas
       from public.communities c where c.id = $1`, [comunidad]);

/** Cada inicia_at del arreglo es el del evento, al microsegundo (se compara en SQL). */
async function iniciosCuadran(ultimos: UltimoEvento[]): Promise<void> {
  assert.ok(ultimos.length > 0);
  const { rows } = await db.query<{ ok: boolean; n: number }>(
    `select bool_and(e.inicia_at = (x ->> 'inicia_at')::timestamptz) as ok, count(e.id)::int as n
       from jsonb_array_elements($1::jsonb) x
       left join public.community_events e on e.id = (x ->> 'event_id')::uuid`, [JSON.stringify(ultimos)]);
  assert.deepEqual(sola(rows), { ok: true, n: ultimos.length });
}

// --- Pruebas del plan (Tarea 8, paso 1) ---------------------------------------

test("vetado no vuelve a entrar por ninguna puerta", async () => {
  // Publica: con un toque y con un enlace valido.
  const [owner, vecino] = await perfiles(2);
  const publica = await nuevaComunidad(db, owner);
  await valor(alternar(vecino, publica));
  const enlace = await crearEnlace(owner, publica);
  // p_vetar es true por omision.
  const porOmision = como<{ r: Expulsion }>(owner, "select public.expulsar_miembro_comunidad($1, $2) as r",
    [publica, vecino]);
  assert.deepEqual(await valor(porOmision), { expulsado: true, vetado: true });
  assert.deepEqual(await estado(publica, vecino), { role: "member", activa: false });
  assert.deepEqual(
    await fila("select vetado_por from public.community_bans where community_id = $1 and user_id = $2",
      [publica, vecino]),
    { vetado_por: owner });
  // En una publica no hay pase que quitar: no queda ninguna solicitud.
  assert.deepEqual(await solicitudes(publica, vecino), []);

  await esperaError(alternar(vecino, publica), NO_UNIRTE, "42501");
  await esperaError(canjear(vecino, enlace.token), NO_UNIRTE, "42501");
  assert.equal(await usos(enlace.invite_id), 0, "el canje del vetado no gasta un uso");
  assert.deepEqual(await estado(publica, vecino), { role: "member", activa: false });

  // Privada: pedir entrar, un enlace que entra directo y la escritura directa en las tablas.
  const [duena, vecina] = await perfiles(2);
  const privada = await nuevaComunidad(db, duena, { privada: true });
  await nuevoMiembro(db, privada, vecina);
  const directo = await crearEnlace(duena, privada, true);
  await sacar(duena, privada, vecina);

  await esperaError(solicitar(vecina, privada), NO_UNIRTE, "42501");
  await esperaError(canjear(vecina, directo.token), NO_UNIRTE, "42501");
  assert.equal(await usos(directo.invite_id), 0);
  await esperaError(db.query(
    `insert into public.community_members (community_id, user_id, role) values ($1, $2, 'member')
     on conflict (user_id, community_id) do update set left_at = null`, [privada, vecina]), NO_UNIRTE, "42501");
  await esperaError(db.query(
    "update public.community_members set left_at = null where community_id = $1 and user_id = $2", [privada, vecina]),
    NO_UNIRTE, "42501");
  await esperaError(pendienteDirecta(privada, vecina), NO_UNIRTE, "42501");
  assert.deepEqual(await estado(privada, vecina), { role: "member", activa: false });
});

test("un moderador no saca a otro moderador ni al dueno", async () => {
  const [owner, mod1, mod2, vecino] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod1, "moderator");
  await nuevoMiembro(db, comunidad, mod2, "moderator");
  await nuevoMiembro(db, comunidad, vecino);

  const antes = await fotoDe(comunidad);
  for (const vetar of [true, false]) {
    await esperaError(pedirSacar(mod1, comunidad, mod2, vetar), SOLO_MIEMBROS, "42501");
    await esperaError(pedirSacar(mod1, comunidad, owner, vetar), SOLO_MIEMBROS, "42501");
  }
  assert.deepEqual(await fotoDe(comunidad), antes, "una expulsion rechazada no cambia nada");

  // A un member si lo saca.
  assert.deepEqual(await sacar(mod1, comunidad, vecino), { expulsado: true, vetado: true });
  assert.deepEqual(await estado(comunidad, vecino), { role: "member", activa: false });
});

test("sacar sin vetar en una privada quita el pase", async () => {
  const [owner, vecina] = await perfiles(2);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await valor(resolver(owner, (await valor(solicitar(vecina, privada))).id, true));
  // Con el pase, salir y volver es un toque: eso es lo que sacar le quita.
  assert.equal((await valor(alternar(vecina, privada))).soy_miembro, false);
  assert.equal((await valor(alternar(vecina, privada))).soy_miembro, true);

  assert.deepEqual(await sacar(owner, privada, vecina, false), { expulsado: true, vetado: false });
  assert.equal(await vetos(privada, vecina), 0);
  assert.deepEqual(await solicitudes(privada, vecina), [
    { status: "aceptada", resolved_by: owner, resuelta: true },
    { status: "rechazada", resolved_by: owner, resuelta: true },
  ]);

  await esperaError(alternar(vecina, privada), PRIVADA, "42501");
  const otra = await valor(solicitar(vecina, privada));
  assert.equal(otra.status, "pendiente");
  assert.equal(otra.repetida, false);
  // Hasta que el mando la acepte otra vez.
  await valor(resolver(owner, otra.id, true));
  assert.deepEqual(await estado(privada, vecina), { role: "member", activa: true });
});

test("quitar el veto", async () => {
  const [owner, mod, vecino] = await perfiles(3);
  const publica = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, publica, mod, "moderator");
  await valor(alternar(vecino, publica));
  await sacar(owner, publica, vecino);
  await esperaError(alternar(vecino, publica), NO_UNIRTE, "42501");

  // Un moderador quita el veto que puso el dueno; la segunda vez ya no habia.
  assert.deepEqual(await valor(pedirQuitar(mod, publica, vecino)), { veto_quitado: true });
  assert.deepEqual(await valor(pedirQuitar(mod, publica, vecino)), { veto_quitado: false });
  assert.equal(await vetos(publica, vecino), 0);
  // Quien nunca tuvo veto tampoco falla.
  assert.deepEqual(await valor(pedirQuitar(owner, publica, randomUUID())), { veto_quitado: false });

  assert.equal((await valor(alternar(vecino, publica))).soy_miembro, true);
  assert.deepEqual(await estado(publica, vecino), { role: "member", activa: true });
});

test("sacar suelta asistencias futuras y cancela pendientes", async () => {
  const [owner, vecina, otro] = await perfiles(3);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, vecina);
  await nuevoMiembro(db, privada, otro);
  const manana = await evento(privada, "1 day");
  const semana = await evento(privada, "7 days");
  const enCurso = await evento(privada, "-1 hour"); // empezo y no ha terminado: se suelta
  const pasado = await evento(privada, "-3 days"); // ya termino: es historia y se queda
  for (const e of [manana, semana, enCurso]) await valor(asistir(vecina, e));
  await valor(asistir(otro, manana));
  await asistenciaDirecta(pasado, vecina);
  // Una pendiente suelta de alguien que ya es miembro.
  await pendienteDirecta(privada, vecina);

  await sacar(owner, privada, vecina);

  const { rows } = await db.query<{ event_id: string }>(
    "select event_id from public.community_event_rsvps where user_id = $1", [vecina]);
  assert.deepEqual(rows.map((r) => r.event_id), [pasado]);
  for (const [e, esperado] of [[manana, 1], [semana, 0], [enCurso, 0], [pasado, 1]] as const) {
    assert.deepEqual(await conteo(e), { contador: esperado, filas: esperado }, "asistentes_count = filas reales");
  }
  // La pendiente queda cancelada por quien saco, y la rechazada quita el pase.
  assert.deepEqual(await solicitudes(privada, vecina), [
    { status: "cancelada", resolved_by: owner, resuelta: true },
    { status: "rechazada", resolved_by: owner, resuelta: true },
  ]);
  const cuenta = await miembrosReales(privada);
  assert.equal(cuenta.contador, cuenta.filas);
  assert.equal(cuenta.filas, 2);
  // En una privada, quien ya no es miembro ni ve el evento.
  await esperaError(asistir(vecina, semana), EVENTO_NO_DISPONIBLE, "P0002");
});

test("a quien sacan no le llega aviso", async () => {
  const [owner, mod, vecino, vecina] = await perfiles(4);
  const publica = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, publica, mod, "moderator");
  await nuevoMiembro(db, publica, vecino);
  await valor(resolver(owner, (await valor(solicitar(vecina, privada))).id, true));
  await pendienteDirecta(privada, vecina);

  const avisos = await totalAvisos();
  await sacar(mod, publica, vecino);
  await sacar(owner, privada, vecina, false);
  assert.equal(await totalAvisos(), avisos, "ni a quien sacan ni a nadie");
  assert.doesNotMatch(await definicion(SACAR_FIRMA), /comunidad_notifica|notifications/);
});

test("numeros solo para el mando y sin nada por persona", async () => {
  const [owner, ana, beto, lalo, fuera, admin] = await perfiles(6);
  await darRol(db, admin, "admin");
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, ana);
  await nuevoMiembro(db, comunidad, beto);
  await fecharAlta(comunidad, owner, "60 days");
  await fecharAlta(comunidad, ana, "2 days");
  await fecharAlta(comunidad, beto, "20 days");
  await valor(alternar(beto, comunidad)); // salio, pero su alta sigue contando
  const enlace = await crearEnlace(owner, comunidad);
  assert.equal((await valor(canjear(lalo, enlace.token))).resultado, "miembro");

  await evento(comunidad, "2 days");
  await evento(comunidad, "-1 hour"); // en curso: todavia es proximo
  await evento(comunidad, "3 days", { cancelado: true });
  await evento(comunidad, "4 days", { oculto: true });
  const posada = await evento(comunidad, "-5 days", { titulo: "Posada vecinal" });
  await asistenciaDirecta(posada, ana);
  await asistenciaDirecta(posada, lalo);
  await evento(comunidad, "-6 days", { cancelado: true });
  await evento(comunidad, "-7 days", { oculto: true, titulo: "Titulo que la moderacion bajo" });

  for (const u of [ana, fuera, admin]) await esperaError(numeros(u, comunidad), SOLO_MANDO, "42501");
  await esperaError(numeros(null, comunidad), SIN_SESION, "42501");

  const n = await numeros(owner, comunidad);
  const { ultimos_eventos: ultimos, ...conteos } = n;
  assert.deepEqual(conteos,
    { miembros_activos: 3, altas_7d: 2, altas_30d: 3, altas_por_enlace: 1, eventos_proximos: 2 });
  assert.equal(ultimos.length, 1);
  assert.deepEqual(Object.keys(sola(ultimos)).sort(), ["asistentes_count", "event_id", "inicia_at", "titulo"]);
  const { inicia_at: _inicia, ...posadaVista } = sola(ultimos);
  assert.deepEqual(posadaVista, { event_id: posada, titulo: "Posada vecinal", asistentes_count: 2 });
  await iniciosCuadran(ultimos);
  assert.doesNotMatch(JSON.stringify(n), /moderacion bajo/);
});

test("vetados solo para el mando", async () => {
  const [owner, mod, dora, fuera] = await perfiles(4);
  const ana = await nuevoPerfil(db, { nombre: "Ana del Barrio" });
  const beto = await nuevoPerfil(db, { nombre: "Beto Particular" });
  const carla = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const otra = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod, "moderator");
  for (const p of [ana, beto, carla, dora]) await nuevoMiembro(db, comunidad, p);
  await nuevoMiembro(db, otra, dora);
  await db.query(`update public.profiles
                     set es_vendedor = true, seller_type = 'business', nombre_negocio = 'Tienda del Barrio',
                         foto = 'perfiles/beto.jpg'
                   where id = $1`, [beto]);
  await sacar(owner, comunidad, ana);
  await sacar(mod, comunidad, beto);
  await sacar(owner, comunidad, carla);
  await sacar(owner, otra, dora); // el veto de otra comunidad no sale aqui
  await db.query("update public.community_bans set created_at = now() - interval '3 hours' where user_id = $1", [ana]);
  await db.query("update public.community_bans set created_at = now() - interval '1 hour' where user_id = $1", [beto]);
  await suspender(carla); // perfil oculto: su veto sigue, pero no aparece en la lista

  for (const u of [dora, fuera]) await esperaError(vetados(u, comunidad), SOLO_MANDO, "42501");
  await esperaError(vetados(null, comunidad), SIN_SESION, "42501");

  const lista = await vetados(owner, comunidad);
  assert.deepEqual(lista.map((v) => v.user_id), [beto, ana], "del veto mas nuevo al mas viejo");
  assert.deepEqual(Object.keys(sola(lista.slice(0, 1))).sort(), ["foto", "nombre", "user_id", "vetado_at"]);
  assert.deepEqual(lista.map((v) => [v.nombre, v.foto]),
    [["Tienda del Barrio", "perfiles/beto.jpg"], ["Ana del Barrio", null]]);
  const fechas = await db.query<{ user_id: string; created_at: Date }>(
    "select user_id, created_at from public.community_bans where community_id = $1 and user_id = any($2::uuid[])",
    [comunidad, [ana, beto]]);
  for (const v of lista) {
    const guardada = fechas.rows.find((f) => f.user_id === v.user_id);
    assert.equal(v.vetado_at.getTime(), guardada?.created_at.getTime());
  }
  assert.equal(await vetos(comunidad, carla), 1);
  assert.deepEqual(await vetados(mod, comunidad), lista, "un moderador ve lo mismo");
});

test("vetados de 50 en 50: con el cursor (vetado_at, user_id) cada persona sale una vez", async () => {
  const [owner, mod] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod, "moderator");
  const personas: string[] = [];
  for (let i = 0; i < 51; i++) personas.push(await nuevoPerfil(db));
  // Del 1 (el veto mas nuevo) al 49, un segundo entre cada uno; el 50 y el 51, a la misma hora y al final.
  await db.query(
    `insert into public.community_bans (community_id, user_id, vetado_por, created_at)
     select $1, t.u, $2, '2026-12-14 10:00:00.000001+00'::timestamptz - make_interval(secs => least(t.i, 50))
       from unnest($3::uuid[]) with ordinality t(u, i)`, [comunidad, owner, personas]);
  // Del mas nuevo al mas viejo; en el empate, por user_id tambien descendente (el texto de un uuid ordena como el
  // uuid).
  const [x, y] = [personas[49] ?? "", personas[50] ?? ""].sort().reverse();
  const esperado = [...personas.slice(0, 49), x, y];

  const primera = await paginaDeVetados(owner, comunidad);
  assert.equal(primera.length, 50);
  assert.deepEqual(primera.map((v) => v.user_id), esperado.slice(0, 50));
  const segunda = await paginaDeVetados(owner, comunidad, 50, primera[49]);
  assert.deepEqual(segunda.map((v) => v.user_id), [y], "del empate, uno en cada pagina");
  assert.equal(new Set([...primera, ...segunda].map((v) => v.user_id)).size, 51, "sin repetir a nadie");
  assert.deepEqual(await paginaDeVetados(owner, comunidad, 50, segunda[0]), []);
  // De 1 en 1 por el empate.
  const delEmpate = await paginaDeVetados(owner, comunidad, 1, primera[48]);
  assert.deepEqual(delEmpate.map((v) => v.user_id), [x]);
  assert.deepEqual((await paginaDeVetados(owner, comunidad, 1, delEmpate[0])).map((v) => v.user_id), [y]);
  // El limite va de 1 a 50, y sin limite son 50.
  assert.equal((await paginaDeVetados(owner, comunidad, 0)).length, 1);
  assert.equal((await paginaDeVetados(owner, comunidad, 51)).length, 50);
  assert.equal((await paginaDeVetados(owner, comunidad, null)).length, 50);
  assert.equal((await vetados(owner, comunidad)).length, 50, "solo con la comunidad, la primera pagina de 50");
  // Un moderador pagina igual.
  assert.deepEqual(await paginaDeVetados(mod, comunidad, 50, primera[49]), segunda);
});

test("vetados: el cursor va completo o no va, y la lista es solo del mando", async () => {
  const [owner, miembro, fuera, vetado] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);
  await nuevoMiembro(db, comunidad, vetado);
  await sacar(owner, comunidad, vetado);
  const ultima = sola(await paginaDeVetados(owner, comunidad));
  assert.equal(ultima.user_id, vetado);

  // Uno solo de los dos: faltan datos (22023), con mando o sin el; sin sesion, 42501 primero.
  for (const u of [owner, miembro, fuera]) {
    await esperaError(pedirVetados(u, comunidad, 50, ultima.desde, null), FALTAN_DATOS, "22023");
    await esperaError(pedirVetados(u, comunidad, 50, null, ultima.user_id), FALTAN_DATOS, "22023");
  }
  await esperaError(pedirVetados(null, comunidad, 50, ultima.desde, null), SIN_SESION, "42501");
  // Con el cursor completo, o sin el, solo pagina el mando.
  for (const u of [miembro, fuera, vetado]) {
    await esperaError(paginaDeVetados(u, comunidad, 50, ultima), SOLO_MANDO, "42501");
    await esperaError(paginaDeVetados(u, comunidad), SOLO_MANDO, "42501");
  }
  await esperaError(paginaDeVetados(null, comunidad, 50, ultima), SIN_SESION, "42501");
  assert.deepEqual(await paginaDeVetados(owner, comunidad, 50, ultima), []);
});

test("sacar sella la rechazada un microsegundo despues de la ultima resuelta de la persona", async () => {
  const [owner, vecina] = await perfiles(2);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, vecina);
  // Su ultima resuelta es una aceptada con hora posterior a la de la transaccion que saca: un minuto, de sobra para
  // que lo siga siendo en una maquina lenta.
  await db.query(
    `insert into public.community_join_requests (community_id, user_id, status, resolved_at, resolved_by)
     values ($1, $2, 'aceptada', now() + interval '1 minute', $3)`, [privada, vecina, owner]);
  assert.equal(await pase(privada, vecina), true);

  assert.deepEqual(await sacar(owner, privada, vecina, false), { expulsado: true, vetado: false });

  // La rechazada es la ultima resuelta y quita el pase.
  const { rows } = await db.query<{ status: string; despues: string | null }>(
    `select status, (resolved_at - lag(resolved_at) over (order by resolved_at, id))::text as despues
       from public.community_join_requests
      where community_id = $1 and user_id = $2
      order by resolved_at, id`, [privada, vecina]);
  assert.deepEqual(rows, [{ status: "aceptada", despues: null }, { status: "rechazada", despues: "00:00:00.000001" }]);
  assert.equal(await pase(privada, vecina), false);
  await esperaError(alternar(vecina, privada), PRIVADA, "42501");
});

test("sacar sella la rechazada con la hora de la salida si la persona no tiene una resuelta posterior", async () => {
  const [owner, sinSolicitud, aceptada, vecina] = await perfiles(4);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  const otra = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, sinSolicitud);
  await valor(resolver(owner, (await valor(solicitar(aceptada, privada))).id, true));
  // Solo cuentan las suyas en esa comunidad: ni la de una vecina ahi mismo, ni las de las dos en otra comunidad.
  await db.query(
    `insert into public.community_join_requests (community_id, user_id, status, resolved_at, resolved_by)
     select t.c, t.u, 'aceptada', now() + interval '1 minute', $1 from unnest($2::uuid[], $3::uuid[]) t(c, u)`,
    [owner, [privada, otra, otra], [vecina, sinSolicitud, aceptada]]);
  for (const persona of [sinSolicitud, aceptada]) {
    await sacar(owner, privada, persona, false);
    assert.deepEqual(await fila(
      `select r.resolved_at = m.left_at as misma
         from public.community_join_requests r
         join public.community_members m on m.community_id = r.community_id and m.user_id = r.user_id
        where r.community_id = $1 and r.user_id = $2 and r.status = 'rechazada'`, [privada, persona]), { misma: true });
    assert.equal(await pase(privada, persona), false);
  }
});

// --- Pruebas de esta tarea, ademas de las del plan ---------------------------------

test("sacar pide sesion, datos, cuenta activa, mando y un miembro activo", async () => {
  const [owner, mod, vecino, fuera, admin] = await perfiles(5);
  await darRol(db, admin, "admin");
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod, "moderator");
  await nuevoMiembro(db, comunidad, vecino);
  const antes = await fotoDe(comunidad);

  await esperaError(pedirSacar(null, comunidad, vecino), SIN_SESION, "42501");
  await esperaError(pedirSacar(owner, null, vecino), FALTAN_DATOS, "22023");
  await esperaError(pedirSacar(owner, comunidad, null), FALTAN_DATOS, "22023");
  await esperaError(pedirSacar(owner, comunidad, vecino, null), FALTAN_DATOS, "22023");
  await esperaError(pedirSacar(owner, comunidad, owner), A_TI_MISMO, "22023");
  await esperaError(pedirSacar(mod, comunidad, mod), A_TI_MISMO, "22023");
  await esperaError(pedirSacar(owner, randomUUID(), vecino), NO_DISPONIBLE, "P0002");
  // Ni un miembro, ni alguien de fuera, ni un admin de VICINO que no tiene el mando.
  for (const u of [vecino, fuera, admin]) await esperaError(pedirSacar(u, comunidad, mod), SOLO_MANDO, "42501");
  await esperaError(pedirSacar(owner, comunidad, fuera), NO_ES_MIEMBRO, "P0002");
  await suspender(mod);
  await esperaError(pedirSacar(mod, comunidad, vecino), SUSPENDIDA, "42501");
  await suspender(mod, false);
  assert.deepEqual(await fotoDe(comunidad), antes);

  // Sacar dos veces: la segunda ya no encuentra a un miembro.
  await sacar(owner, comunidad, vecino, false);
  await esperaError(pedirSacar(owner, comunidad, vecino), NO_ES_MIEMBRO, "P0002");

  // Funciona con la comunidad en cualquier estado, como quitar_moderador_comunidad.
  const [otro, otra] = await perfiles(2);
  await nuevoMiembro(db, comunidad, otro);
  await nuevoMiembro(db, comunidad, otra);
  await db.query("update public.communities set is_hidden = true where id = $1", [comunidad]);
  assert.deepEqual(await sacar(owner, comunidad, otro), { expulsado: true, vetado: true });
  await db.query("update public.communities set is_hidden = false, archived_at = now() where id = $1", [comunidad]);
  assert.deepEqual(await sacar(mod, comunidad, otra), { expulsado: true, vetado: true });
});

test("el dueno saca a un moderador y el rol vuelve a member", async () => {
  const [owner, mod] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod, "moderator");
  assert.deepEqual(await sacar(owner, comunidad, mod, false), { expulsado: true, vetado: false });
  assert.deepEqual(await estado(comunidad, mod), { role: "member", activa: false });
  // Sin veto, en una publica vuelve con un toque, pero ya sin mando.
  assert.equal((await valor(alternar(mod, comunidad))).soy_miembro, true);
  assert.deepEqual(await estado(comunidad, mod), { role: "member", activa: true });
  await esperaError(numeros(mod, comunidad), SOLO_MANDO, "42501");
});

test("sacar sin vetar quita el pase aunque en ese momento la comunidad sea publica", async () => {
  // La app cambia la visibilidad con editar_visibilidad_comunidad (el arnes no la trae).
  await db.exec(extraerFuncion(await readFile(CORRECCIONES, "utf8"), "public.editar_visibilidad_comunidad") ?? "");
  const [owner, vecina, vecino] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const visibilidad = (privada: boolean) =>
    valor(rpc<unknown>(owner, "editar_visibilidad_comunidad", [comunidad, privada]));
  // 1. La privada acepta a las dos personas: entran con el pase.
  for (const p of [vecina, vecino]) await valor(resolver(owner, (await valor(solicitar(p, comunidad))).id, true));
  // 2. Se abre. 3. El mando las saca sin vetar.
  await visibilidad(false);
  for (const p of [vecina, vecino]) {
    assert.deepEqual(await sacar(owner, comunidad, p, false), { expulsado: true, vetado: false });
  }
  // Contraparte: no hay veto, asi que mientras sea publica se vuelve directo.
  assert.equal((await valor(alternar(vecino, comunidad))).soy_miembro, true);
  // 4. Se cierra otra vez. 5. El pase de cuando era privada no revive.
  await visibilidad(true);
  await esperaError(alternar(vecina, comunidad), PRIVADA, "42501");
  assert.deepEqual(await estado(comunidad, vecina), { role: "member", activa: false });
  assert.deepEqual(await solicitudes(comunidad, vecina), [
    { status: "aceptada", resolved_by: owner, resuelta: true },
    { status: "rechazada", resolved_by: owner, resuelta: true },
  ]);
  // Quien volvio mientras era publica sigue dentro.
  assert.deepEqual(await estado(comunidad, vecino), { role: "member", activa: true });
});

test("sacar revoca los enlaces activos que la persona creo en esa comunidad", async () => {
  const [owner, mod1, mod2, vecino] = await perfiles(4);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, mod1, "moderator");
  await nuevoMiembro(db, privada, mod2, "moderator");
  // Con veto y sin veto: sus dos enlaces (uno entra directo, el otro pide entrar) quedan revocados.
  for (const [mod, vetar] of [[mod1, true], [mod2, false]] as const) {
    const enlaces = [await crearEnlace(mod, privada, true), await crearEnlace(mod, privada, false)];
    assert.deepEqual(await sacar(owner, privada, mod, vetar), { expulsado: true, vetado: vetar });
    // En la misma transaccion que la salida: revocada_at es el left_at de quien salio.
    assert.deepEqual(await fila(
      `select count(*)::int as n, bool_and(i.revocada_at = m.left_at) as misma
         from public.community_invites i
         join public.community_members m on m.community_id = i.community_id and m.user_id = i.creada_por
        where i.id = any($1::uuid[])`, [enlaces.map((e) => e.invite_id)]), { n: 2, misma: true });
    for (const enlace of enlaces) {
      await esperaError(canjear(vecino, enlace.token), REVOCADO, "P0002");
      assert.equal(await usos(enlace.invite_id), 0);
    }
  }
});

test("sacar no toca los enlaces de otros, los de otra comunidad ni los ya revocados", async () => {
  const [owner, mod, otroMod, vecino, vecina, duenaOtra] = await perfiles(6);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, mod, "moderator");
  await nuevoMiembro(db, privada, otroMod, "moderator");
  const otra = await nuevaComunidad(db, duenaOtra);
  await nuevoMiembro(db, otra, mod, "moderator");
  const delDueno = await crearEnlace(owner, privada, true);
  const delOtroMod = await crearEnlace(otroMod, privada, true);
  const deOtraComunidad = await crearEnlace(mod, otra);
  const yaRevocado = await crearEnlace(mod, privada, true);
  await valor(rpc<unknown>(owner, "revocar_invitacion_comunidad", [yaRevocado.invite_id]));
  // Una fecha vieja, para que cualquier reescritura se note.
  await db.query("update public.community_invites set revocada_at = now() - interval '2 days' where id = $1",
    [yaRevocado.invite_id]);
  const revocadaAntes = await revocadaDe(yaRevocado.invite_id);
  assert.ok(revocadaAntes);

  await sacar(owner, privada, mod);

  for (const enlace of [delDueno, delOtroMod, deOtraComunidad]) {
    assert.equal(await revocadaDe(enlace.invite_id), null, "sigue activo");
  }
  assert.equal(await revocadaDe(yaRevocado.invite_id), revocadaAntes, "conserva su revocada_at");
  // Y siguen sirviendo.
  assert.equal((await valor(canjear(vecino, delDueno.token))).resultado, "miembro");
  assert.equal((await valor(canjear(vecina, delOtroMod.token))).resultado, "miembro");
});

test("quitar el veto pide sesion, datos, cuenta activa y mando", async () => {
  const [owner, mod, vecino, fuera] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, mod, "moderator");
  await nuevoMiembro(db, comunidad, vecino);
  await sacar(owner, comunidad, vecino);

  await esperaError(pedirQuitar(null, comunidad, vecino), SIN_SESION, "42501");
  await esperaError(pedirQuitar(owner, null, vecino), FALTAN_DATOS, "22023");
  await esperaError(pedirQuitar(owner, comunidad, null), FALTAN_DATOS, "22023");
  await esperaError(pedirQuitar(owner, randomUUID(), vecino), NO_DISPONIBLE, "P0002");
  for (const u of [fuera, vecino]) await esperaError(pedirQuitar(u, comunidad, vecino), SOLO_MANDO, "42501");
  await suspender(mod);
  await esperaError(pedirQuitar(mod, comunidad, vecino), SUSPENDIDA, "42501");
  await suspender(mod, false);
  assert.equal(await vetos(comunidad, vecino), 1, "el veto sigue");
});

test("numeros: altas por enlace que acabaron en miembro y los 5 ultimos eventos terminados", async () => {
  const [owner, mod, p1, p2, p3, p4, p5, duenaOtra] = await perfiles(8);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, mod, "moderator");
  const conSolicitud = await crearEnlace(owner, privada, false);
  const directo = await crearEnlace(owner, privada, true);
  // p1 canjea y despues lo aceptan: cuenta aunque su canje se quede en 'solicitud'.
  assert.equal((await valor(canjear(p1, conSolicitud.token))).resultado, "solicitud");
  await valor(resolver(owner, await pendienteDe(privada, p1), true));
  // p2 canjea y su solicitud sigue pendiente: no cuenta.
  assert.equal((await valor(canjear(p2, conSolicitud.token))).resultado, "solicitud");
  // p3 canjea los dos enlaces: cuenta una vez.
  assert.equal((await valor(canjear(p3, conSolicitud.token))).resultado, "solicitud");
  assert.equal((await valor(canjear(p3, directo.token))).resultado, "miembro");
  // p4 ya tenia fila de antes y vuelve por un enlace: no es un alta nueva.
  await nuevoMiembro(db, privada, p4);
  await fecharAlta(privada, p4, "90 days");
  await valor(alternar(p4, privada));
  assert.equal((await valor(canjear(p4, directo.token))).resultado, "miembro");
  // p5 canjeo el enlace de otra comunidad y despues entro a esta: no cuenta aqui.
  const otra = await nuevaComunidad(db, duenaOtra);
  assert.equal((await valor(canjear(p5, (await crearEnlace(duenaOtra, otra)).token))).resultado, "miembro");
  await nuevoMiembro(db, privada, p5);

  // Siete terminados (uno cancelado y uno oculto), uno en curso y uno de otra comunidad.
  const ids = new Map<number, string>();
  for (const dias of [2, 3, 4, 5, 6, 7, 8]) {
    ids.set(dias, await evento(privada, `-${dias} days`, {
      titulo: `Hace ${dias} dias`, cancelado: dias === 3, oculto: dias === 4,
    }));
  }
  await evento(privada, "-1 hour", { titulo: "En curso" });
  await evento(otra, "-1 day", { titulo: "De otra comunidad" });
  await asistenciaDirecta(ids.get(2) ?? "", p1);

  const n = await numeros(owner, privada);
  assert.equal(n.altas_por_enlace, 2);
  assert.equal(n.eventos_proximos, 1);
  assert.deepEqual(n.ultimos_eventos.map((u) => u.titulo),
    ["Hace 2 dias", "Hace 5 dias", "Hace 6 dias", "Hace 7 dias", "Hace 8 dias"]);
  assert.deepEqual(n.ultimos_eventos.map((u) => u.asistentes_count), [1, 0, 0, 0, 0]);
  await iniciosCuadran(n.ultimos_eventos);
  assert.deepEqual(await numeros(mod, privada), n, "un moderador ve lo mismo");
  assert.equal((await numeros(duenaOtra, otra)).altas_por_enlace, 1);

  // Sin eventos terminados, un arreglo vacio y no NULL.
  const [solitaria] = await perfiles(1);
  const vacia = await nuevaComunidad(db, solitaria);
  assert.deepEqual(await numeros(solitaria, vacia), {
    miembros_activos: 1, altas_7d: 1, altas_30d: 1, altas_por_enlace: 0, eventos_proximos: 0, ultimos_eventos: [],
  });
});

test("sacar y quitar el veto toman la llave de membresia de la persona y despues la de mando", async () => {
  const sacarDef = await definicion(SACAR_FIRMA);
  const quitarDef = await definicion(QUITAR_FIRMA);
  for (const [nombre, def] of [["sacar", sacarDef], ["quitar", quitarDef]] as const) {
    assert.equal(def.match(/pg_advisory_xact_lock/g)?.length, 2, `${nombre} toma dos llaves`);
    const membresia = def.search(/hashtextextended\(\s*'comunidad:membresia:'\s*\|\|\s*p_user_id::text/);
    const mando = def.search(/hashtextextended\(\s*'comunidad:mando:'\s*\|\|\s*p_community_id::text/);
    assert.ok(membresia >= 0, `${nombre}: la llave de membresia es la de la persona (p_user_id)`);
    assert.ok(mando > membresia, `${nombre}: la llave de mando va despues`);
    assert.ok(def.search(/es_moderador_de_comunidad\(/) > mando,
      `${nombre}: el mando se revisa con las llaves tomadas`);
    // La unica fila que se bloquea a mano son los enlaces de quien sale, y solo al sacar.
    assert.equal(def.match(/\bFOR (NO KEY )?UPDATE\b/g)?.length ?? 0, nombre === "sacar" ? 1 : 0);
  }
  // Sacar: entre las dos llaves, los enlaces activos que la persona creo en la comunidad, por id (el orden de
  // canjear: membresia, fila de enlace, mando); nunca una fila de enlace despues de la llave de mando.
  const membresia = sacarDef.search(/'comunidad:membresia:'/);
  const mando = sacarDef.search(/'comunidad:mando:'/);
  const enlaces = sacarDef.search(/\bFROM\s+public\.community_invites\b/i);
  const porId = sacarDef.search(/\bORDER\s+BY\s+i\.id\s+FOR\s+UPDATE\b/i);
  assert.equal(sacarDef.match(/\bFROM\s+public\.community_invites\b/gi)?.length, 1);
  assert.ok(membresia < enlaces && enlaces < porId && porId < mando,
    "los enlaces de la persona se bloquean por id entre las dos llaves");
  // Con las llaves: la fila del miembro (una sola escritura), sus enlaces (solo las filas ya bloqueadas), sus
  // solicitudes y al final el veto.
  const rolPersona = sacarDef.search(/SELECT\s+m\.role\b/i);
  const salida = sacarDef.search(/\bUPDATE\s+public\.community_members\b/i);
  const revocar = sacarDef.search(/\bUPDATE\s+public\.community_invites\b/i);
  const pendientes = sacarDef.search(/\bUPDATE\s+public\.community_join_requests\b/i);
  const rechazada = sacarDef.search(/\bINSERT\s+INTO\s+public\.community_join_requests\b/i);
  const veto = sacarDef.search(/\bINSERT\s+INTO\s+public\.community_bans\b/i);
  assert.equal(sacarDef.match(/\bUPDATE\s+public\.community_members\b/gi)?.length, 1);
  assert.equal(sacarDef.match(/\bUPDATE\s+public\.community_invites\b/gi)?.length, 1);
  assert.match(sacarDef, /\bWHERE\s+i\.id\s*=\s*ANY\s*\(\s*v_enlaces\s*\)/i, "revoca solo las filas que bloqueo");
  assert.ok(mando < rolPersona, "el rol de la persona se lee con las llaves tomadas");
  assert.ok(rolPersona < salida && salida < revocar && revocar < pendientes && pendientes < rechazada
    && rechazada < veto, "miembro, enlaces, solicitudes y veto, en ese orden");
  assert.doesNotMatch(sacarDef, /UPDATE\s+public\.communities\b/i);
  // Quitar el veto solo borra su fila, con las llaves tomadas.
  assert.ok(quitarDef.search(/\bDELETE\s+FROM\s+public\.community_bans\b/i) > quitarDef.search(/'comunidad:mando:'/));
  assert.doesNotMatch(quitarDef, /\b(UPDATE|INSERT\s+INTO)\s+public\./i);
});

test("permisos: authenticated ejecuta las cuatro, con search_path vacio y comentario", async () => {
  const puede = async (rol: string, funcion: string): Promise<boolean> =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of [SACAR_FIRMA, QUITAR_FIRMA, VETADOS_FIRMA, NUMEROS_FIRMA]) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `PUBLIC ejecuta ${funcion}`);
    assert.ok((await fila<{ c: string | null }>(
      "select obj_description($1::regprocedure, 'pg_proc') as c", [funcion])).c, `${funcion} sin comentario`);
  }
  // SECURITY DEFINER, search_path vacio y una sola firma de cada una.
  const { rows } = await db.query<{ f: string }>(
    `select p.proname || ' ' || l.lanname || ' ' || p.prosecdef::text || ' ' || p.provolatile::text
            || ' ' || array_to_string(p.proconfig, ',') as f
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = 'public'
        and p.proname in ('expulsar_miembro_comunidad', 'quitar_veto_comunidad', 'vetados_de_comunidad',
                          'numeros_de_mi_comunidad')
      order by p.proname`,
  );
  assert.deepEqual(rows.map((r) => r.f), [
    'expulsar_miembro_comunidad plpgsql true v search_path=""',
    'numeros_de_mi_comunidad plpgsql true s search_path=""',
    'quitar_veto_comunidad plpgsql true v search_path=""',
    'vetados_de_comunidad plpgsql true s search_path=""',
  ]);
  // Las firmas de la interfaz, tal cual.
  const firma = async (funcion: string) =>
    fila<{ args: string; res: string }>(
      "select pg_get_function_arguments($1::regprocedure) as args, pg_get_function_result($1::regprocedure) as res",
      [funcion]);
  assert.deepEqual(await firma(SACAR_FIRMA),
    { args: "p_community_id uuid, p_user_id uuid, p_vetar boolean DEFAULT true", res: "jsonb" });
  assert.deepEqual(await firma(QUITAR_FIRMA), { args: "p_community_id uuid, p_user_id uuid", res: "jsonb" });
  assert.deepEqual(await firma(VETADOS_FIRMA), {
    args: "p_community_id uuid, p_limite integer DEFAULT 50, p_desde timestamp with time zone DEFAULT "
      + "NULL::timestamp with time zone, p_desde_user uuid DEFAULT NULL::uuid",
    res: "TABLE(user_id uuid, nombre text, foto text, vetado_at timestamp with time zone)",
  });
  assert.deepEqual(await firma(NUMEROS_FIRMA), {
    args: "p_community_id uuid",
    res: "TABLE(miembros_activos integer, altas_7d integer, altas_30d integer, altas_por_enlace integer, "
      + "eventos_proximos integer, ultimos_eventos jsonb)",
  });

  // anon no llega a ninguna.
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, vecino);
  for (const sql of [
    "select public.expulsar_miembro_comunidad($1, $2)",
    "select public.quitar_veto_comunidad($1, $2)",
  ]) {
    await esperaError(como(null, sql, [comunidad, vecino], "anon"), /permission denied/, "42501");
  }
  for (const sql of [
    "select * from public.vetados_de_comunidad($1)",
    "select * from public.numeros_de_mi_comunidad($1)",
  ]) {
    await esperaError(como(null, sql, [comunidad], "anon"), /permission denied/, "42501");
  }
  assert.deepEqual(await estado(comunidad, vecino), { role: "member", activa: true });
});
