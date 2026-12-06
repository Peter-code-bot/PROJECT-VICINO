/**
 * Migracion de organizadores, seccion 2 (20261206180000): crear, revocar, listar y canjear enlaces de
 * invitacion, y su vista previa, con las funciones REALES de comunidades cargadas en PGlite
 * (scripts/lib/pglite-comunidades.ts). PGlite tiene una sola conexion: "dos personas canjean el ultimo
 * uso a la vez" se prueba en secuencia, y se exige que canjear tome la fila del enlace con FOR UPDATE
 * despues de la llave de membresia (design.md D12). Los eventos y la verificacion del organizador se
 * escriben directo en las tablas: sus RPC llegan en las Tareas 4 y 7.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-invitaciones-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, extraerFuncion, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

type Resultado = "miembro" | "solicitud" | "ya_eras_miembro" | "ya_habias_solicitado";
/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface EnlaceCreado { invite_id: string; token: string; expira_at: string }
interface Canje { community_id: string; resultado: Resultado }
interface Solicitud { status: string; resolved_by: string | null; resuelta: boolean }
interface OpcionesEnlace { dias?: number | null; maxUsos?: number | null; entraDirecto?: boolean | null }
interface OpcionesEvento { cancelado?: boolean; postId?: string }
/** Una fila de invitaciones_de_comunidad. */
interface FilaInvitacion {
  invite_id: string; token: string; created_at: Date; expira_at: Date;
  max_usos: number | null; usos: number; entra_directo: boolean; revocada_at: Date | null;
}
/** Una fila de vista_invitacion_comunidad. */
interface FilaVista {
  estado: string; nombre: string | null; foto_path: string | null; categoria_id: string | null;
  es_privada: boolean | null; miembros_count: number | null; organizador_id: string | null;
  organizador_nombre: string | null; evento_titulo: string | null; evento_inicia_at: Date | null;
  evento_lugar: string | null;
}

/** Lo que la vista previa dice, ademas del estado, solo de un enlace vigente. */
const DETALLE = ["nombre", "foto_path", "categoria_id", "es_privada", "miembros_count", "organizador_id",
  "organizador_nombre", "evento_titulo", "evento_inicia_at", "evento_lugar"] as const;
const SIN_DETALLE = Object.fromEntries(DETALLE.map((campo) => [campo, null]));
const TOKEN = /^[0-9a-f]{64}$/;

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const NO_PUEDES = /^No puedes unirte a esa comunidad\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const NO_EXISTE = /^Este enlace no existe o ya no esta disponible\.$/;
const CADUCO = /^Este enlace ya caduco\. Pide uno nuevo a quien te lo compartio\.$/;
const REVOCADO = /^Este enlace ya no esta activo\. Pide uno nuevo a quien te lo compartio\.$/;
const AGOTADO = /^Este enlace ya se uso todas las veces permitidas\. Pide uno nuevo a quien te lo compartio\.$/;
const CADUCIDAD = /^Caducidad invalida: elige 7, 30, 90 o 365 dias\.$/;
const TOPE_USOS = /^El tope de usos va de 1 a 5000\.$/;
const TOPE_VIGENTES = /^Ya hay 10 enlaces activos\. Revoca alguno para crear otro\.$/;
const TOPE_DIA = /^Ya se crearon 20 enlaces hoy en esta comunidad\. Intentalo manana\.$/;
// Los de las puertas de siempre (alternar_membresia_comunidad).
const LLENO = /^Ya perteneces a 20 comunidades\. Sal de alguna para unirte a esta\.$/;
const MUCHAS_ALTAS = /^Te uniste a demasiadas comunidades hoy\. Intentalo manana\.$/;

/** Las cuatro RPC de sesion y la vista previa, con su firma. */
const RPC_DE_SESION = [
  "public.crear_invitacion_comunidad(uuid, integer, integer, boolean)", "public.revocar_invitacion_comunidad(uuid)",
  "public.invitaciones_de_comunidad(uuid)", "public.canjear_invitacion_comunidad(text)",
] as const;
const VISTA = "public.vista_invitacion_comunidad(text)";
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

/** Saca el primero de la lista; falla si esta vacia. */
function sacar<T>(lista: T[]): T {
  const primero = lista.shift();
  assert.ok(primero !== undefined, "la lista no debia estar vacia");
  return primero;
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

/** true si `instante` cae a menos de 2 minutos de now() + `desdeAhora`. */
async function cerca(instante: string | Date, desdeAhora: string): Promise<boolean> {
  const sql = "select abs(extract(epoch from ($1::timestamptz - (now() + $2::interval)))) < 120 as ok";
  return (await fila<{ ok: boolean }>(sql, [instante, desdeAhora])).ok;
}

/** crear_invitacion_comunidad; sin opciones, con los valores por omision de la base. */
function pedirEnlace(userId: string | null, comunidad: string, o?: OpcionesEnlace) {
  if (o === undefined) return rpc<EnlaceCreado>(userId, "crear_invitacion_comunidad", [comunidad]);
  const dias = o.dias === undefined ? 30 : o.dias;
  const entraDirecto = o.entraDirecto === undefined ? true : o.entraDirecto;
  return rpc<EnlaceCreado>(userId, "crear_invitacion_comunidad", [comunidad, dias, o.maxUsos ?? null, entraDirecto]);
}
const crearEnlace = (u: string, comunidad: string, o?: OpcionesEnlace) => valor(pedirEnlace(u, comunidad, o));
const pedirCanje = (u: string | null, token: string | null) => rpc<Canje>(u, "canjear_invitacion_comunidad", [token]);
const canjear = (u: string, token: string) => valor(pedirCanje(u, token));
const pedirRevocar = (u: string | null, inviteId: string) =>
  rpc<{ revocada: boolean }>(u, "revocar_invitacion_comunidad", [inviteId]);
const revocar = (u: string, inviteId: string) => valor(pedirRevocar(u, inviteId));
const pedirLista = (u: string | null, comunidad: string) =>
  como<FilaInvitacion>(u, "select * from public.invitaciones_de_comunidad($1)", [comunidad]);
const listar = async (u: string, comunidad: string) => (await pedirLista(u, comunidad)).rows;
/** alternar_membresia_comunidad como esa persona; devuelve soy_miembro. */
const alternar = async (u: string, comunidad: string): Promise<boolean> =>
  (await valor(rpc<{ soy_miembro: boolean }>(u, "alternar_membresia_comunidad", [comunidad]))).soy_miembro;

/** La vista previa como la pide el servidor: service_role, sin sesion. */
const vista = async (token: string | null): Promise<FilaVista[]> =>
  (await como<FilaVista>(null, "select * from public.vista_invitacion_comunidad($1)", [token], "service_role")).rows;

/** El estado de la vista previa; sin vigente, comprueba que no diga nada mas. */
async function estadoDeVista(token: string): Promise<string> {
  const { estado, ...resto } = sola(await vista(token));
  if (estado !== "vigente") assert.deepEqual(resto, SIN_DETALLE, `la vista ${estado} no debe decir mas`);
  return estado;
}

// Lecturas como postgres.
const USO = `select i.usos, (select count(*)::int from public.community_invite_redemptions r where r.invite_id = i.id)
  as canjes from public.community_invites i where i.id = $1`;
const RESULTADO = `select resultado as r from public.community_invite_redemptions
  where invite_id = $1 and user_id = $2`;
const ACTIVO = `select count(*)::int as n from public.community_members
  where community_id = $1 and user_id = $2 and left_at is null`;
const SOLICITUDES = `select status, resolved_by, resolved_at is not null as resuelta from public.community_join_requests
  where community_id = $1 and user_id = $2 order by created_at, id`;
/** Usos del enlace y sus filas de canje. */
const usoDe = (inviteId: string) => fila<{ usos: number; canjes: number }>(USO, [inviteId]);
const resultadoGuardado = async (inviteId: string, u: string) =>
  (await fila<{ r: string }>(RESULTADO, [inviteId, u])).r;
const esMiembroActivo = async (comunidad: string, u: string) => (await numero(ACTIVO, [comunidad, u])) === 1;
/** Las solicitudes de esa persona en esa comunidad, de la mas vieja a la mas nueva. */
const solicitudesDe = async (comunidad: string, u: string) =>
  (await db.query<Solicitud>(SOLICITUDES, [comunidad, u])).rows;
const enlacesDe = (comunidad: string) =>
  numero("select count(*)::int as n from public.community_invites where community_id = $1", [comunidad]);
const miembrosCount = (comunidad: string) =>
  numero("select miembros_count as n from public.communities where id = $1", [comunidad]);

// Cambios directos en las tablas, como postgres.
const VETO = "insert into public.community_bans (community_id, user_id, vetado_por) values ($1, $2, $3)";
/** Veto directo, como lo dejara expulsar_miembro_comunidad (Tarea 8). */
const vetar = (comunidad: string, u: string, por: string) => db.query(VETO, [comunidad, u, por]);
/** El enlace caduca sin esperar: su expira_at queda en el pasado. */
const caducar = (inviteId: string) =>
  db.query("update public.community_invites set expira_at = now() - interval '1 minute' where id = $1", [inviteId]);
/** El enlace queda agotado sin canjes: tope 1 y un uso. */
const agotar = (inviteId: string) =>
  db.query("update public.community_invites set max_usos = 1, usos = 1 where id = $1", [inviteId]);

/** Publicacion de muro insertada directo, para ser el hilo de un evento. */
const PUBLICACION = `insert into public.community_posts (community_id, author_id, cuerpo)
  values ($1, $2, 'Hilo del evento') returning id`;
const nuevaPublicacion = async (comunidad: string, autor: string) =>
  (await fila<{ id: string }>(PUBLICACION, [comunidad, autor])).id;

/** Evento insertado directo. `inicia` es un intervalo desde now(); sin hora de fin. */
const nuevoEvento = (comunidad: string, titulo: string, inicia: string, o: OpcionesEvento = {}) =>
  db.query(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre, post_id, cancelado_at)
     values ($1, $2, now() + $3::interval, 'Parque del barrio', $4, case when $5::boolean then now() end)`,
    [comunidad, titulo, inicia, o.postId ?? null, o.cancelado ?? false],
  );

/** Lo que un canje fallido no puede mover: miembros, solicitudes, canjes y usos. */
const huella = (comunidades: string[], enlaces: string[]) =>
  fila<Record<string, number>>(
    `select
      (select count(*)::int from public.community_members
        where community_id = any($1::uuid[]) and left_at is null) as miembros,
      (select coalesce(sum(miembros_count), 0)::int from public.communities where id = any($1::uuid[])) as contador,
      (select count(*)::int from public.community_join_requests where community_id = any($1::uuid[])) as solicitudes,
      (select count(*)::int from public.community_invite_redemptions where invite_id = any($2::uuid[])) as canjes,
      (select coalesce(sum(usos), 0)::int from public.community_invites where id = any($2::uuid[])) as usos`,
    [comunidades, enlaces],
  );

// --- Pruebas del plan (Tarea 3, paso 1) ---------------------------------------

test("el mando crea un enlace y lo vuelve a ver", async () => {
  const [owner, moderador, miembro, ajeno] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, miembro);

  // Con los valores por omision, en una privada: 30 dias, sin tope y entra directo.
  const enlace = await crearEnlace(owner, comunidad);
  assert.match(enlace.token, TOKEN);
  assert.ok(await cerca(enlace.expira_at, "30 days"), "expira_at debe ser ~ now() + 30 dias");
  const guardado = await fila(
    `select community_id, creada_por, max_usos, usos, entra_directo, revocada_at
       from public.community_invites where id = $1 and token = $2`,
    [enlace.invite_id, enlace.token],
  );
  const esperado = { max_usos: null, usos: 0, entra_directo: true, revocada_at: null };
  assert.deepEqual(guardado, { community_id: comunidad, creada_por: owner, ...esperado });

  // El owner y un moderador ven el mismo token.
  for (const quien of [owner, moderador]) {
    const f = sola(await listar(quien, comunidad));
    const visto = [f.invite_id, f.token, f.max_usos, f.usos, f.entra_directo, f.revocada_at];
    assert.deepEqual(visto, [enlace.invite_id, enlace.token, null, 0, true, null]);
  }

  // Un moderador tambien crea; la lista va de la mas nueva a la mas vieja.
  const atrasar = "update public.community_invites set created_at = now() - interval '1 minute' where id = $1";
  await db.query(atrasar, [enlace.invite_id]);
  const otro = await crearEnlace(moderador, comunidad, { dias: 7 });
  assert.deepEqual((await listar(owner, comunidad)).map((f) => f.token), [otro.token, enlace.token]);

  // Un miembro, o alguien de fuera, al crear o listar -> 42501; sin sesion, tampoco.
  for (const quien of [miembro, ajeno]) {
    await esperaError(pedirEnlace(quien, comunidad), SOLO_MANDO, "42501");
    await esperaError(pedirLista(quien, comunidad), SOLO_MANDO, "42501");
  }
  await esperaError(pedirEnlace(null, comunidad), SIN_SESION, "42501");
  await esperaError(pedirLista(null, comunidad), SIN_SESION, "42501");
  assert.equal(await enlacesDe(comunidad), 2);

  // La lista da las 50 mas nuevas: de 55, las 5 mas viejas no salen.
  const grande = await nuevaComunidad(db, owner);
  await db.query(
    `insert into public.community_invites (community_id, token, creada_por, created_at, expira_at)
     select $1, lpad(to_hex(g), 64, '0'), $2, now() - make_interval(mins => g), now() + interval '30 days'
       from generate_series(1, 55) as g`,
    [grande, owner],
  );
  const esperadas = Array.from({ length: 50 }, (_, i) => (i + 1).toString(16).padStart(64, "0"));
  assert.deepEqual((await listar(owner, grande)).map((f) => f.token), esperadas);
});

test("caducidad 7/30/90/365 y tope 1-5000", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const pedir = (o: OpcionesEnlace) => pedirEnlace(owner, comunidad, o);
  const guardado = async (e: EnlaceCreado): Promise<FilaInvitacion | undefined> =>
    (await listar(owner, comunidad)).find((f) => f.invite_id === e.invite_id);

  for (const dias of [7, 30, 90, 365]) {
    const enlace = await crearEnlace(owner, comunidad, { dias });
    assert.ok(await cerca(enlace.expira_at, `${dias} days`), `expira_at debe ser ~ now() + ${dias} dias`);
  }
  for (const dias of [10, 0, -7, 366, null]) await esperaError(pedir({ dias }), CADUCIDAD, "22023");
  for (const maxUsos of [0, 5001, -1]) await esperaError(pedir({ maxUsos }), TOPE_USOS, "22023");
  for (const maxUsos of [1, 5000]) {
    assert.equal((await guardado(await crearEnlace(owner, comunidad, { maxUsos })))?.max_usos, maxUsos);
  }

  // En una privada entra_directo se guarda tal cual; sin valor no se adivina (true la abriria).
  const cerrado = await crearEnlace(owner, comunidad, { entraDirecto: false });
  assert.equal((await guardado(cerrado))?.entra_directo, false);
  await esperaError(pedir({ entraDirecto: null }), FALTAN_DATOS, "22023");

  // Los invalidos no escribieron nada: 4 caducidades, 2 topes y el cerrado.
  assert.equal(await enlacesDe(comunidad), 7);
});

test("tope de 10 vigentes y de 20 por dia", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const vigentes: EnlaceCreado[] = [];
  for (let i = 0; i < 10; i++) vigentes.push(await crearEnlace(owner, comunidad));

  // La 11 vigente no.
  await esperaError(pedirEnlace(owner, comunidad), TOPE_VIGENTES, "23514");
  assert.equal(await enlacesDe(comunidad), 10);

  // Revocada, caducada o agotada ya no es vigente: cada una deja lugar a otra.
  await revocar(owner, sacar(vigentes).invite_id);
  vigentes.push(await crearEnlace(owner, comunidad));
  await caducar(sacar(vigentes).invite_id);
  vigentes.push(await crearEnlace(owner, comunidad));
  await agotar(sacar(vigentes).invite_id);
  vigentes.push(await crearEnlace(owner, comunidad));
  await esperaError(pedirEnlace(owner, comunidad), TOPE_VIGENTES, "23514");

  // Hasta 20 en el dia, revocando para no topar con las vigentes.
  for (let creadas = 13; creadas < 20; creadas++) {
    await revocar(owner, sacar(vigentes).invite_id);
    vigentes.push(await crearEnlace(owner, comunidad));
  }
  assert.equal(await enlacesDe(comunidad), 20);

  // Con lugar entre las vigentes, la 21 del dia topa por el dia (las revocadas cuentan).
  await revocar(owner, sacar(vigentes).invite_id);
  await esperaError(pedirEnlace(owner, comunidad), TOPE_DIA, "23514");
  assert.equal(await enlacesDe(comunidad), 20);

  // Una creada hace mas de 24 h ya no cuenta para el dia.
  const ayer = `update public.community_invites set created_at = now() - interval '25 hours'
    where id = (select id from public.community_invites where community_id = $1 order by created_at limit 1)`;
  await db.query(ayer, [comunidad]);
  await crearEnlace(owner, comunidad);
  assert.equal(await enlacesDe(comunidad), 21);
});

test("canjear en una publica", async () => {
  const [owner, vecino, otro] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);
  const antes = await miembrosCount(comunidad);

  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "miembro" });
  assert.equal(await esMiembroActivo(comunidad, vecino), true);
  assert.equal(await miembrosCount(comunidad), antes + 1);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
  assert.equal(await resultadoGuardado(enlace.invite_id, vecino), "miembro");

  // La segunda vez: ya_eras_miembro y usos sigue en 1.
  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "ya_eras_miembro" });
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
  assert.equal(await esMiembroActivo(comunidad, vecino), true);

  // En una publica siempre se entra, aunque el enlace no sea de entrada directa.
  const cerrado = await crearEnlace(owner, comunidad, { entraDirecto: false });
  assert.deepEqual(await canjear(otro, cerrado.token), { community_id: comunidad, resultado: "miembro" });
  assert.deepEqual(await solicitudesDe(comunidad, otro), []);
});

test("privada con entrada directa", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const enlace = await crearEnlace(owner, comunidad, { entraDirecto: true });

  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "miembro" });
  assert.equal(await esMiembroActivo(comunidad, vecino), true);
  // Sin pendiente: el enlace deja una solicitud ya aceptada por quien lo creo.
  const aceptada = { status: "aceptada", resolved_by: owner, resuelta: true };
  assert.deepEqual(await solicitudesDe(comunidad, vecino), [aceptada]);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });

  // Sale y vuelve con alternar_membresia_comunidad, como quien entro por solicitud.
  assert.equal(await alternar(vecino, comunidad), false);
  assert.equal(await alternar(vecino, comunidad), true);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
});

test("privada con solicitud", async () => {
  const [owner, moderador, vecino, otra] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  const enlace = await crearEnlace(owner, comunidad, { entraDirecto: false });
  const sqlAvisos = "select count(*)::int as n from public.notifications where user_id = $1 and tipo = $2";
  const avisos = (u: string) => numero(sqlAvisos, [u, "comunidad_solicitud"]);
  const yaHabia = { community_id: comunidad, resultado: "ya_habias_solicitado" };

  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "solicitud" });
  const pendiente = { status: "pendiente", resolved_by: null, resuelta: false };
  assert.deepEqual(await solicitudesDe(comunidad, vecino), [pendiente]);
  assert.equal(await esMiembroActivo(comunidad, vecino), false);
  assert.equal(await avisos(owner), 1);
  assert.equal(await avisos(moderador), 1);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
  assert.equal(await resultadoGuardado(enlace.invite_id, vecino), "solicitud");

  // Otra vez: ya_habias_solicitado, sin otra solicitud, otro aviso ni otro uso.
  assert.deepEqual(await canjear(vecino, enlace.token), yaHabia);
  assert.equal((await solicitudesDe(comunidad, vecino)).length, 1);
  assert.equal(await avisos(owner), 1);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });

  // Quien ya habia pedido entrar por la puerta de siempre tampoco gasta uso.
  await rpc(otra, "solicitar_union_comunidad", [comunidad, null]);
  assert.deepEqual(await canjear(otra, enlace.token), yaHabia);
  assert.equal((await solicitudesDe(comunidad, otra)).length, 1);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
});

test("quien ya tenia una pendiente y canjea un enlace directo queda aceptado", async () => {
  const [owner, moderador, vecino] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, comunidad, moderador, "moderator");

  // La pendiente, pedida por la puerta de siempre.
  const saludo = [comunidad, "Hola, soy del barrio"];
  const pendiente = await valor(rpc<{ id: string }>(vecino, "solicitar_union_comunidad", saludo));

  // El enlace lo crea el moderador: queda como quien resolvio.
  const enlace = await crearEnlace(moderador, comunidad);
  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "miembro" });

  // Cero pendientes: es la MISMA solicitud, ahora aceptada (no se inserto otra).
  const { rows } = await db.query(
    "select id, status, resolved_by from public.community_join_requests where community_id = $1 and user_id = $2",
    [comunidad, vecino],
  );
  assert.deepEqual(sola(rows), { id: pendiente.id, status: "aceptada", resolved_by: moderador });
  assert.equal(await esMiembroActivo(comunidad, vecino), true);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
});

test("enlaces que ya no sirven", async () => {
  const [owner, primero, vecino] = await perfiles(3);
  const publica = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });

  // En las dos, sin entrada directa: en la privada, canjear escribiria una solicitud.
  const enlaces: string[] = [];
  const casos: { token: string; mensaje: RegExp }[] = [];
  for (const comunidad of [publica, privada]) {
    const caducado = await crearEnlace(owner, comunidad, { entraDirecto: false });
    await caducar(caducado.invite_id);
    const revocado = await crearEnlace(owner, comunidad, { entraDirecto: false });
    await revocar(owner, revocado.invite_id);
    const agotado = await crearEnlace(owner, comunidad, { maxUsos: 1, entraDirecto: false });
    await canjear(primero, agotado.token); // gasta el unico uso
    enlaces.push(caducado.invite_id, revocado.invite_id, agotado.invite_id);
    casos.push({ token: caducado.token, mensaje: CADUCO }, { token: revocado.token, mensaje: REVOCADO });
    casos.push({ token: agotado.token, mensaje: AGOTADO });
  }

  const antes = await huella([publica, privada], enlaces);
  for (const { token, mensaje } of casos) await esperaError(pedirCanje(vecino, token), mensaje, "P0002");
  assert.deepEqual(await huella([publica, privada], enlaces), antes);
  assert.equal(await esMiembroActivo(publica, vecino), false);
  assert.deepEqual(await solicitudesDe(privada, vecino), []);

  // Quien ya es miembro entra con cualquiera de los tres, sin gastar uso.
  for (const { token } of casos.slice(0, 3)) {
    assert.deepEqual(await canjear(primero, token), { community_id: publica, resultado: "ya_eras_miembro" });
  }
  assert.deepEqual(await huella([publica, privada], enlaces), antes);

  // Con dos motivos, el orden de canjear: revocado, caducado, agotado.
  const revocadoYCaducado = await crearEnlace(owner, publica);
  await caducar(revocadoYCaducado.invite_id);
  await revocar(owner, revocadoYCaducado.invite_id);
  await esperaError(pedirCanje(vecino, revocadoYCaducado.token), REVOCADO, "P0002");
  const caducadoYAgotado = await crearEnlace(owner, publica);
  await agotar(caducadoYAgotado.invite_id);
  await caducar(caducadoYAgotado.invite_id);
  await esperaError(pedirCanje(vecino, caducadoYAgotado.token), CADUCO, "P0002");

  // Un token que no existe, o con otra forma: el mismo mensaje.
  const real = sola(casos.slice(0, 1)).token;
  for (const token of ["0".repeat(64), real.toUpperCase(), real.slice(1), `${real}0`, "", null]) {
    await esperaError(pedirCanje(vecino, token), NO_EXISTE, "P0002");
  }
  await esperaError(pedirCanje(null, real), SIN_SESION, "42501");

  // Comunidad oculta o archivada despues de crear el enlace.
  for (const cambio of ["is_hidden = true", "archived_at = now()"]) {
    const comunidad = await nuevaComunidad(db, owner);
    const enlace = await crearEnlace(owner, comunidad);
    await db.query(`update public.communities set ${cambio} where id = $1`, [comunidad]);
    await esperaError(pedirCanje(vecino, enlace.token), NO_DISPONIBLE, "P0002");
    // Antes que "ya eras miembro": el dueno sigue dentro y tampoco pasa.
    await esperaError(pedirCanje(owner, enlace.token), NO_DISPONIBLE, "P0002");
    assert.deepEqual(await usoDe(enlace.invite_id), { usos: 0, canjes: 0 });
  }
});

test("ultimo uso en secuencia y FOR UPDATE", async () => {
  const [owner, a, b] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad, { maxUsos: 1 });

  assert.equal((await canjear(a, enlace.token)).resultado, "miembro");
  await esperaError(pedirCanje(b, enlace.token), AGOTADO, "P0002");
  assert.equal(await esMiembroActivo(comunidad, b), false);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });

  // Quien ya lo canjeo sale y vuelve con el mismo enlace: su uso ya estaba contado.
  assert.equal(await alternar(a, comunidad), false);
  assert.equal((await canjear(a, enlace.token)).resultado, "miembro");
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });

  // PGlite tiene una sola conexion: la carrera real la ordena la fila del
  // enlace FOR UPDATE, tomada despues de la llave de membresia y antes de
  // cualquier llave de mando (esa la toman las puertas).
  const sql = "select pg_get_functiondef('public.canjear_invitacion_comunidad(text)'::regprocedure) as def";
  const { def } = await fila<{ def: string }>(sql);
  assert.match(def, /FOR UPDATE/);
  const llave = def.search(/hashtextextended\(\s*'comunidad:membresia:'/);
  assert.ok(llave >= 0, "canjear toma la llave comunidad:membresia");
  assert.ok(def.search(/FOR UPDATE\s*;/) > llave, "la fila del enlace va despues de la llave de membresia");
  assert.doesNotMatch(def, /hashtextextended\(\s*'comunidad:mando:/);
});

test("doble toque en Unirme", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);

  const primero = await canjear(vecino, enlace.token);
  const segundo = await canjear(vecino, enlace.token);
  assert.deepEqual([primero.resultado, segundo.resultado], ["miembro", "ya_eras_miembro"]);
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 1, canjes: 1 });
  assert.equal(await esMiembroActivo(comunidad, vecino), true);
});

test("un vetado no gasta uso", async () => {
  const [owner, vetado, otro] = await perfiles(3);
  const publica = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  const dePublica = await crearEnlace(owner, publica, { maxUsos: 3 });
  const dePrivada = await crearEnlace(owner, privada); // entra directo
  await vetar(publica, vetado, owner);
  await vetar(privada, vetado, owner);

  for (const [comunidad, enlace] of [[publica, dePublica], [privada, dePrivada]] as const) {
    await esperaError(pedirCanje(vetado, enlace.token), NO_PUEDES, "42501");
    assert.deepEqual(await usoDe(enlace.invite_id), { usos: 0, canjes: 0 });
    assert.equal(await esMiembroActivo(comunidad, vetado), false);
  }
  // Ni la solicitud aceptada que deja un enlace directo.
  assert.deepEqual(await solicitudesDe(privada, vetado), []);

  // El veto va antes que el tope: con el enlace agotado dice lo mismo.
  const usado = await crearEnlace(owner, publica, { maxUsos: 1 });
  await canjear(otro, usado.token);
  await esperaError(pedirCanje(vetado, usado.token), NO_PUEDES, "42501");
});

test("canjear aplica las reglas de siempre", async () => {
  const [owner, bloqueado, bloqueador, lleno, inquieto] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  const enlace = await crearEnlace(owner, comunidad);
  const directo = await crearEnlace(owner, privada);

  // Cuenta oculta: suspendida, por la publica y por la privada directa. La
  // solicitud aceptada que escribe el enlace directo se deshace con el error.
  const oculta = await nuevoPerfil(db, { oculto: true });
  await esperaError(pedirCanje(oculta, enlace.token), SUSPENDIDA, "42501");
  await esperaError(pedirCanje(oculta, directo.token), SUSPENDIDA, "42501");
  assert.deepEqual(await solicitudesDe(privada, oculta), []);

  // Bloqueo con el dueno, en los dos sentidos.
  await bloquear(db, owner, bloqueado);
  await bloquear(db, bloqueador, owner);
  for (const quien of [bloqueado, bloqueador]) await esperaError(pedirCanje(quien, enlace.token), NO_PUEDES, "42501");
  await esperaError(pedirCanje(bloqueado, directo.token), NO_PUEDES, "42501");
  assert.deepEqual(await solicitudesDe(privada, bloqueado), []);

  // 20 comunidades vivas.
  for (let i = 0; i < 20; i++) await nuevoMiembro(db, await nuevaComunidad(db, owner), lleno);
  await esperaError(pedirCanje(lleno, enlace.token), LLENO, "23514");

  // 10 altas en 24 h, aunque ya haya salido de todas.
  const salir = "update public.community_members set left_at = now() where community_id = $1 and user_id = $2";
  for (let i = 0; i < 10; i++) {
    const otra = await nuevaComunidad(db, owner);
    await nuevoMiembro(db, otra, inquieto);
    await db.query(salir, [otra, inquieto]);
  }
  await esperaError(pedirCanje(inquieto, enlace.token), MUCHAS_ALTAS, "23514");

  // Nadie entro ni gasto un uso.
  for (const quien of [oculta, bloqueado, bloqueador, lleno, inquieto]) {
    assert.equal(await esMiembroActivo(comunidad, quien), false);
  }
  assert.deepEqual(await usoDe(enlace.invite_id), { usos: 0, canjes: 0 });
  assert.deepEqual(await usoDe(directo.invite_id), { usos: 0, canjes: 0 });
});

test("vista previa solo para service_role", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);
  const sql = "select * from public.vista_invitacion_comunidad($1)";

  await esperaError(como(null, sql, [enlace.token], "anon"), /permission denied/, "42501");
  await esperaError(como(vecino, sql, [enlace.token]), /permission denied/, "42501");

  // service_role: vigente, con lo que pinta la pagina.
  const { nombre } = await fila<{ nombre: string }>("select nombre from public.communities where id = $1", [comunidad]);
  assert.deepEqual(sola(await vista(enlace.token)), {
    ...SIN_DETALLE, estado: "vigente", nombre, categoria_id: "otros", es_privada: false, miembros_count: 1,
  });

  // Token desconocido o con otra forma: cero filas.
  for (const token of ["0".repeat(64), enlace.token.toUpperCase(), enlace.token.slice(1), "", null]) {
    assert.deepEqual(await vista(token), []);
  }

  // Los estados, en el orden de canjear: no disponible, revocada, caducada,
  // agotada. Sin vigente, la vista no dice nada mas.
  const usado = await crearEnlace(owner, comunidad, { maxUsos: 1 });
  await canjear(vecino, usado.token);
  assert.equal(await estadoDeVista(usado.token), "agotada");
  await caducar(usado.invite_id);
  assert.equal(await estadoDeVista(usado.token), "caducada");
  await revocar(owner, usado.invite_id);
  assert.equal(await estadoDeVista(usado.token), "revocada");
  await db.query("update public.communities set is_hidden = true where id = $1", [comunidad]);
  assert.equal(await estadoDeVista(usado.token), "no_disponible");
  assert.equal(await estadoDeVista(enlace.token), "no_disponible");

  const archivada = await nuevaComunidad(db, owner);
  const deArchivada = await crearEnlace(owner, archivada);
  await db.query("update public.communities set archived_at = now() where id = $1", [archivada]);
  assert.equal(await estadoDeVista(deArchivada.token), "no_disponible");
});

test("la vista previa solo muestra el evento si la comunidad es publica", async () => {
  const owner = await nuevoPerfil(db);
  const publica = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  const dePublica = await crearEnlace(owner, publica);
  const dePrivada = await crearEnlace(owner, privada);
  await nuevoEvento(publica, "Limpieza del parque", "2 days");
  await nuevoEvento(privada, "Reunion de vecinos", "2 days");

  const { estado, evento_titulo, evento_lugar, evento_inicia_at } = sola(await vista(dePublica.token));
  assert.deepEqual([estado, evento_titulo, evento_lugar], ["vigente", "Limpieza del parque", "Parque del barrio"]);
  assert.ok(evento_inicia_at instanceof Date && (await cerca(evento_inicia_at, "2 days")));
  // En la privada el resto si sale (quien tiene el enlace ya fue invitado), el evento no.
  const enPrivada = sola(await vista(dePrivada.token));
  assert.deepEqual([enPrivada.estado, enPrivada.es_privada, Boolean(enPrivada.nombre)], ["vigente", true, true]);
  assert.deepEqual([enPrivada.evento_titulo, enPrivada.evento_inicia_at, enPrivada.evento_lugar], [null, null, null]);
  // Con el enlace revocado, ni el evento.
  await revocar(owner, dePublica.invite_id);
  assert.equal(await estadoDeVista(dePublica.token), "revocada");
});

// --- Pruebas de mas: revocar, crear, la publica que se cierra, la vista (evento D3, organizador D5), permisos ---

test("revocar: solo el mando, y revocar dos veces no falla", async () => {
  const [owner, moderador, miembro] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, miembro);
  const enlace = await crearEnlace(owner, comunidad);
  const sql = "select revocada_at::text as t from public.community_invites where id = $1";
  const revocadaAt = async (): Promise<string | null> => (await fila<{ t: string | null }>(sql, [enlace.invite_id])).t;

  await esperaError(pedirRevocar(miembro, enlace.invite_id), SOLO_MANDO, "42501");
  await esperaError(pedirRevocar(null, enlace.invite_id), SIN_SESION, "42501");
  await esperaError(pedirRevocar(owner, randomUUID()), NO_EXISTE, "P0002");
  assert.equal(await revocadaAt(), null);

  // El moderador revoca el enlace del owner; la segunda vez no falla ni mueve la fecha.
  assert.deepEqual(await revocar(moderador, enlace.invite_id), { revocada: true });
  const primera = await revocadaAt();
  assert.ok(primera !== null);
  assert.deepEqual(await revocar(owner, enlace.invite_id), { revocada: true });
  assert.equal(await revocadaAt(), primera);
  assert.ok(sola(await listar(owner, comunidad)).revocada_at instanceof Date);
});

test("crear exige cuenta no suspendida y comunidad viva", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const suspendido = await nuevoPerfil(db, { oculto: true });
  await nuevoMiembro(db, comunidad, suspendido, "moderator");
  await esperaError(pedirEnlace(suspendido, comunidad), SUSPENDIDA, "42501");
  assert.equal(await enlacesDe(comunidad), 0);

  for (const o of [{ oculta: true }, { archivada: true }]) {
    const muerta = await nuevaComunidad(db, owner, o);
    await esperaError(pedirEnlace(owner, muerta), NO_DISPONIBLE, "P0002");
    assert.equal(await enlacesDe(muerta), 0);
  }
});

test("un enlace creado en una publica no entra directo si la comunidad se cierra", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  // En una publica se guarda false aunque se pida true: mientras sea publica se entra igual.
  const enlace = await crearEnlace(owner, comunidad, { entraDirecto: true });
  assert.equal(sola(await listar(owner, comunidad)).entra_directo, false);
  // La app la cierra con editar_visibilidad_comunidad (el arnes no la trae): ese enlace ya pide entrar.
  await db.exec(extraerFuncion(await readFile(CORRECCIONES, "utf8"), "public.editar_visibilidad_comunidad") ?? "");
  await valor(rpc(owner, "editar_visibilidad_comunidad", [comunidad, true]));
  assert.deepEqual(await canjear(vecino, enlace.token), { community_id: comunidad, resultado: "solicitud" });
  assert.deepEqual((await solicitudesDe(comunidad, vecino)).map((s) => s.status), ["pendiente"]);
  assert.equal(await esMiembroActivo(comunidad, vecino), false);
});

test("la vista previa muestra el evento aunque su hilo este oculto, y nunca uno cancelado", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const { token } = await crearEnlace(owner, comunidad);
  const evento = async () => sola(await vista(token)).evento_titulo;
  // El proximo que no esta cancelado ni terminado. Su hilo no cuenta: con el hilo oculto sale igual.
  await nuevoEvento(comunidad, "Evento pasado", "-3 days");
  const hilo = await nuevaPublicacion(comunidad, owner);
  await nuevoEvento(comunidad, "Evento con hilo oculto", "2 hours", { postId: hilo });
  await db.query("update public.community_posts set is_hidden = true where id = $1", [hilo]);
  await nuevoEvento(comunidad, "Feria del barrio", "3 days");
  assert.equal(await evento(), "Evento con hilo oculto");
  // Uno que empezo hace una hora sin hora de fin termina 4 h despues: todavia cuenta.
  await nuevoEvento(comunidad, "Evento en curso", "-1 hour");
  assert.equal(await evento(), "Evento en curso");
  // Un evento se baja cancelandolo (D3), y cancelado nunca sale: ni si no queda otro, ni con su hilo a la vista.
  await db.query("update public.community_events set cancelado_at = now() where community_id = $1", [comunidad]);
  assert.equal(await evento(), null);
  const hiloVisible = await nuevaPublicacion(comunidad, owner);
  await nuevoEvento(comunidad, "Evento cancelado", "1 hour", { cancelado: true, postId: hiloVisible });
  await nuevoEvento(comunidad, "Evento mas lejano", "5 days");
  assert.equal(await evento(), "Evento mas lejano");
});

test("la vista previa dice el organizador solo con la regla de D5", async () => {
  const owner = await nuevoPerfil(db, { nombre: "Organizadora del barrio" });
  const [admin, otroDueno] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);
  const organizador = async (): Promise<[string | null, string | null]> => {
    const f = sola(await vista(enlace.token));
    return [f.organizador_id, f.organizador_nombre];
  };

  // Sin verificar, no se dice quien la fundo.
  assert.deepEqual(await organizador(), [null, null]);

  // Verificada con el dueno de ese momento (lo que hara la Tarea 7).
  const verificar = `update public.communities set organizador_id = owner_id, organizador_verificado_at = now(),
    organizador_verificado_por = $2 where id = $1`;
  await db.query(verificar, [comunidad, admin]);
  assert.deepEqual(await organizador(), [owner, "Organizadora del barrio"]);

  // Con tienda, el nombre visible es el del negocio (profile_public_name).
  const tienda = `update public.profiles set es_vendedor = true, seller_type = 'business',
    nombre_negocio = 'Tienda de la esquina' where id = $1`;
  await db.query(tienda, [owner]);
  assert.deepEqual(await organizador(), [owner, "Tienda de la esquina"]);

  // Perfil oculto: se apaga.
  await db.query("update public.profiles set is_hidden = true where id = $1", [owner]);
  assert.deepEqual(await organizador(), [null, null]);
  await db.query("update public.profiles set is_hidden = false where id = $1", [owner]);
  assert.deepEqual(await organizador(), [owner, "Tienda de la esquina"]);

  // El mando cambia de manos: se apaga hasta que un admin verifique otra vez.
  await db.query("update public.communities set owner_id = $2 where id = $1", [comunidad, otroDueno]);
  assert.deepEqual(await organizador(), [null, null]);
});

test("permisos: authenticated ejecuta las cuatro RPC y la vista solo service_role", async () => {
  const puede = async (rol: string, funcion: string): Promise<boolean> =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of RPC_DE_SESION) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `PUBLIC ejecuta ${funcion}`);
  }
  assert.equal(await puede("service_role", VISTA), true);
  for (const rol of ["authenticated", "anon", "public"]) assert.equal(await puede(rol, VISTA), false, `${rol}: vista`);

  // SECURITY DEFINER, search_path fijo y una sola firma de cada una.
  const { rows } = await db.query<{ f: string }>(
    `select p.proname || ' ' || l.lanname || ' ' || p.prosecdef::text || ' ' || p.provolatile::text
            || ' ' || array_to_string(p.proconfig, ',') as f
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = 'public' and p.proname in ('crear_invitacion_comunidad', 'revocar_invitacion_comunidad',
            'invitaciones_de_comunidad', 'canjear_invitacion_comunidad', 'vista_invitacion_comunidad')
      order by p.proname`,
  );
  assert.deepEqual(rows.map((r) => r.f), [
    "canjear_invitacion_comunidad plpgsql true v search_path=public",
    "crear_invitacion_comunidad plpgsql true v search_path=public",
    "invitaciones_de_comunidad plpgsql true s search_path=public",
    "revocar_invitacion_comunidad plpgsql true v search_path=public",
    "vista_invitacion_comunidad sql true s search_path=public",
  ]);

  // Llaves: crear toma solo comunidad:invitar; revocar solo actualiza la fila.
  const definicion = async (firma: string): Promise<string> =>
    (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).d;
  const crear = await definicion("public.crear_invitacion_comunidad(uuid, integer, integer, boolean)");
  assert.match(crear, /hashtextextended\(\s*'comunidad:invitar:'/);
  assert.equal(crear.match(/pg_advisory_xact_lock/g)?.length, 1);
  assert.doesNotMatch(await definicion("public.revocar_invitacion_comunidad(uuid)"), /pg_advisory/);
});
