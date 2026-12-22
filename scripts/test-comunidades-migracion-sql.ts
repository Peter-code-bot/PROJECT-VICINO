/**
 * Migracion de organizadores, el cierre (20261214120000, Tarea 9), con las funciones REALES de comunidades
 * cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - borrar una cuenta con todo lo nuevo: delete_user_data (seccion 7) y las FK ON DELETE SET NULL y CASCADE de
 *   las tablas y columnas nuevas;
 * - el orden en que delete_user_data toma llaves y filas, fijado con pg_get_functiondef (PGlite tiene una sola
 *   conexion: dos transacciones a la vez no se pueden probar aqui);
 * - la migracion aplicada dos veces, y la reversion
 *   (docs/rollback/20261214120000_comunidades_organizadores_rollback.sql) contra una foto del catalogo;
 * - los bloques DO $verify$ y DO $sin_sobrecargas$ del final de la migracion.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-migracion-sql.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario, crearBaseComunidades, crearBaseSoloOrganizadores, darRol, esperaError, extraerFuncion,
  MIGRACION_ORGANIZADORES, nuevaComunidad, nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";

const REVERSION = "docs/rollback/20261214120000_comunidades_organizadores_rollback.sql";
const VISIBILIDAD = "supabase/migrations/20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro.sql";
const SIN_LIMITES = "supabase/migrations/20260916140000_comunidades_sin_limites_y_con_imagenes.sql";
const DELETE_FIRMA = "public.delete_user_data(uuid)";
const LIMITE_FIRMA = "public.comunidades_limite(text)";
/**
 * md5(pg_get_functiondef) de produccion, leido en la Tarea 0 (gate0-prod/comparacion.md). El de
 * comunidades_limite es sin los \r que produccion guarda en el cuerpo: el repo normaliza los .sql a LF.
 */
const MD5_PRODUCCION: Readonly<Record<string, string>> = {
  [DELETE_FIRMA]: "6f68016459d9b430ff2b9cb123503a1a",
  [LIMITE_FIRMA]: "55348ec4c04569d07f542ce21ac851bf",
};

/** Las funciones que la migracion crea o reescribe, por quien las ejecuta (cabecera: LA IDEA DE SEGURIDAD). */
const PARA_AUTHENTICATED: readonly string[] = [
  LIMITE_FIRMA,
  "public.crear_invitacion_comunidad(uuid, integer, integer, boolean)",
  "public.revocar_invitacion_comunidad(uuid)",
  "public.invitaciones_de_comunidad(uuid)",
  "public.canjear_invitacion_comunidad(text)",
  "public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, "
    + "double precision, text, integer)",
  "public.alternar_asistencia_evento(uuid, boolean)",
  "public.eventos_de_comunidad(uuid, boolean, integer)",
  "public.detalle_evento(uuid)",
  "public.eventos_de_publicaciones(uuid[])",
  "public.asistentes_de_evento(uuid, integer, timestamptz)",
  "public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, "
    + "double precision, text, integer)",
  "public.cancelar_evento_comunidad(uuid)",
  "public.fijar_publicacion_comunidad(uuid, boolean)",
  "public.publicaciones_fijadas_de_comunidad(uuid)",
  "public.verificar_comunidad_organizador(uuid, boolean)",
  "public.identidad_organizador(uuid)",
  "public.buscar_comunidades_admin(text, integer)",
  "public.expulsar_miembro_comunidad(uuid, uuid, boolean)",
  "public.quitar_veto_comunidad(uuid, uuid)",
  "public.vetados_de_comunidad(uuid)",
  "public.numeros_de_mi_comunidad(uuid)",
];
const SOLO_SERVICE_ROLE: readonly string[] = ["public.vista_invitacion_comunidad(text)", DELETE_FIRMA];
const SIN_GRANT: readonly string[] = [
  "public.comunidad_evento_fin(timestamptz, timestamptz)",
  "public.comunidad_veto_bloquea_membresia()",
  "public.comunidad_veto_bloquea_solicitud()",
  "public.comunidad_evento_cuenta_asistentes()",
  "public.comunidad_salida_borra_asistencias()",
  "public.evento_sigue_moderacion_del_hilo()",
  "public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)",
  "public.comunidad_ve_eventos(uuid)",
];
const FUNCIONES: readonly string[] = [...PARA_AUTHENTICATED, ...SOLO_SERVICE_ROLE, ...SIN_GRANT];
/** Las dos que no son SECURITY DEFINER: puras, no leen tablas. */
const SIN_DEFINER: readonly string[] = [LIMITE_FIRMA, "public.comunidad_evento_fin(timestamptz, timestamptz)"];

/** Tupla de `N` ids, para `const [a, b] = await perfiles(db, 2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
type Rol = Parameters<typeof comoUsuario>[3];
interface Creado { event_id: string; post_id: string }
interface Enlace { invite_id: string; token: string }
interface Borrado { success: boolean; summary: Record<string, number> }
interface EventoVisto { id: string; post_id: string | null; asistentes_count: number; yo_asisto: boolean }
interface Mutacion { que: string; sql: string; error: RegExp }
type Foto = Record<string, string[]>;

let db: PGlite;
before(async () => { db = await crearBaseSoloOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
/** Literal SQL de un texto. */
const lit = (texto: string): string => `'${texto.replace(/'/g, "''")}'`;
const md5 = (texto: string): string => createHash("md5").update(texto).digest("hex");

/** `n` perfiles nuevos, creados uno tras otro. */
async function perfiles<N extends number>(base: PGlite, n: N): Promise<Ids<N>> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await nuevoPerfil(base));
  return ids as Ids<N>;
}

/** Una RPC de un solo valor como esa persona: `select public.<fn>($1, ...) as r`. */
async function rpc<T = unknown>(base: PGlite, userId: string | null, fn: string, args: unknown[], rol?: Rol): Promise<T> {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await comoUsuario(base, userId,
    () => base.query<{ r: T }>(`select public.${fn}(${marcas}) as r`, args), rol);
  return sola(rows).r;
}
/** La unica fila de una consulta como postgres (sin RLS). */
const fila = async <T>(base: PGlite, sql: string, params: unknown[] = []): Promise<T> =>
  sola((await base.query<T>(sql, params)).rows);
/** El texto de una funcion como lo guarda Postgres. */
const definicion = async (base: PGlite, firma: string): Promise<string> =>
  (await fila<{ d: string }>(base, "select pg_get_functiondef($1::regprocedure) as d", [firma])).d;

/** crear_evento_comunidad: un evento valido dentro de 3 dias. */
function crearEvento(base: PGlite, u: string, comunidad: string): Promise<Creado> {
  const inicia = new Date(Date.now() + 3 * 86_400_000).toISOString();
  return rpc<Creado>(base, u, "crear_evento_comunidad",
    [comunidad, "Limpieza del parque", inicia, "Parque del barrio", "", null, null, null, null, null, null]);
}
const asistir = (base: PGlite, u: string, evento: string) => rpc(base, u, "alternar_asistencia_evento", [evento, true]);
const crearEnlace = (base: PGlite, u: string, comunidad: string) =>
  rpc<Enlace>(base, u, "crear_invitacion_comunidad", [comunidad, 30, null, true]);
const canjear = (base: PGlite, u: string, token: string) => rpc(base, u, "canjear_invitacion_comunidad", [token]);
const sacar = (base: PGlite, u: string, comunidad: string, persona: string) =>
  rpc(base, u, "expulsar_miembro_comunidad", [comunidad, persona, true]);
const fijar = (base: PGlite, u: string, post: string) => rpc(base, u, "fijar_publicacion_comunidad", [post, true]);
const verificar = (base: PGlite, u: string, comunidad: string) =>
  rpc(base, u, "verificar_comunidad_organizador", [comunidad, true]);
async function publicar(base: PGlite, u: string, comunidad: string, texto: string, madre: string | null = null) {
  return (await rpc<{ id: string }>(base, u, "publicar_en_comunidad", [comunidad, texto, madre])).id;
}

/** Una fila en cada tabla nueva y una comunidad verificada; avisa a un miembro del evento nuevo. */
async function sembrar(base: PGlite): Promise<void> {
  const [duena, vecino, otro, vetado, admin] = await perfiles(base, 5);
  const comunidad = await nuevaComunidad(base, duena);
  for (const u of [vecino, vetado]) await nuevoMiembro(base, comunidad, u);
  const evento = await crearEvento(base, duena, comunidad);
  await asistir(base, vecino, evento.event_id);
  await canjear(base, otro, (await crearEnlace(base, duena, comunidad)).token);
  await sacar(base, duena, comunidad, vetado);
  await fijar(base, duena, evento.post_id);
  await darRol(base, admin, "admin");
  await verificar(base, admin, comunidad);
}

const CONTEOS = `select (select count(*)::int from public.community_invites) as enlaces,
  (select count(*)::int from public.community_invite_redemptions) as canjes,
  (select count(*)::int from public.community_events) as eventos,
  (select count(*)::int from public.community_event_rsvps) as asistencias,
  (select count(*)::int from public.community_bans) as vetos,
  (select count(*)::int from public.community_post_pins) as fijadas,
  (select count(*)::int from public.communities where organizador_id is not null) as verificadas`;

/** Aplica la migracion como apply-migration.mjs: el archivo entero en una transaccion. */
async function aplicar(base: PGlite): Promise<void> {
  const migracion = await readFile(MIGRACION_ORGANIZADORES, "utf8");
  await base.transaction(async (tx) => { await tx.exec(migracion); });
}

/** El bloque `DO $<etiqueta>$ ... $<etiqueta>$;` de la migracion: el que empieza una linea, no el de la cabecera. */
async function bloque(etiqueta: string): Promise<string> {
  const migracion = await readFile(MIGRACION_ORGANIZADORES, "utf8");
  const marca = `$${etiqueta}$`;
  const inicio = migracion.search(new RegExp(String.raw`^DO \$${etiqueta}\$\s*$`, "m"));
  assert.ok(inicio >= 0, `la migracion no tiene el bloque DO ${marca}`);
  const fin = migracion.indexOf(`${marca};`, inicio + 3 + marca.length);
  assert.ok(fin > inicio, `el bloque DO ${marca} no cierra`);
  return migracion.slice(inicio, fin + marca.length + 1);
}

// --- Foto del catalogo -------------------------------------------------------

/**
 * Las lineas de una definicion sin las de comentario ni las vacias: el arnes carga las funciones viejas sin sus
 * comentarios (extraerFuncion) y la reversion las restaura con ellos.
 */
const sinComentarios = (def: string): string =>
  def.split("\n").filter((l) => l.trim() !== "" && !l.trimStart().startsWith("--")).join("\n");

/**
 * Una ACL como texto con sus entradas ordenadas: el orden de un aclitem[] no cambia ningun permiso, y un REVOKE
 * seguido de un GRANT mueve la entrada al final.
 */
const acl = (columna: string): string =>
  `coalesce((select string_agg(x::text, ',' order by x::text) from unnest(${columna}) x), '')`;

/** Lo que la migracion toca, una linea por objeto. Los comentarios de las dos funciones restauradas van aparte. */
const CONSULTAS_FOTO: Readonly<Record<string, string>> = {
  tablas: `select c.oid::regclass::text || ' | ' || c.relkind::text || ' | ' || c.relrowsecurity || ' | '
      || c.relforcerowsecurity || ' | ' || ${acl("c.relacl")} as f
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
    order by 1`,
  columnas: `select a.attrelid::regclass::text || '.' || a.attname || ' | ' || format_type(a.atttypid, a.atttypmod)
      || ' | ' || a.attnotnull || ' | ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') || ' | '
      || ${acl("a.attacl")} as f
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and a.attnum > 0 and not a.attisdropped
    order by 1`,
  triggers: `select pg_get_triggerdef(t.oid) || ' | ' || t.tgenabled::text as f
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where c.relnamespace = 'public'::regnamespace and not t.tgisinternal order by 1`,
  restricciones: `select case when c.conrelid <> 0 then c.conrelid::regclass::text else c.contypid::regtype::text end
      || ' | ' || c.conname || ' | ' || pg_get_constraintdef(c.oid) as f
    from pg_constraint c where c.connamespace = 'public'::regnamespace order by 1`,
  indices: `select pg_get_indexdef(i.indexrelid) as f
    from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relnamespace = 'public'::regnamespace order by 1`,
  policies: `select p.tablename || ' | ' || p.policyname || ' | ' || p.permissive || ' | ' || p.roles::text || ' | '
      || p.cmd || ' | ' || coalesce(p.qual, '') || ' | ' || coalesce(p.with_check, '') as f
    from pg_policies p where p.schemaname = 'public' order by 1`,
  tipos: `select t.oid::regtype::text || ' | ' || t.typtype::text as f
    from pg_type t where t.typnamespace = 'public'::regnamespace order by 1`,
  esquemas: `select n.nspname || ' | ' || ${acl("n.nspacl")} as f
    from pg_namespace n where n.nspname in ('public', 'auth', 'storage', 'vicino_guard') order by 1`,
  porOmision: `select d.defaclrole::regrole::text || ' | ' || d.defaclnamespace::regnamespace::text || ' | '
      || d.defaclobjtype::text || ' | ' || ${acl("d.defaclacl")} as f
    from pg_default_acl d order by 1`,
  comentarios: `select pg_describe_object(d.classoid, d.objoid, d.objsubid) || ' | ' || d.description as f
    from pg_description d
    where d.objoid >= 16384
      and not (d.classoid = 'pg_proc'::regclass
               and d.objoid in (${lit(DELETE_FIRMA)}::regprocedure, ${lit(LIMITE_FIRMA)}::regprocedure))
    order by 1`,
};

/** Funciones (con su ACL y el md5 de su definicion), tablas, columnas, triggers, restricciones, indices, etc. */
async function foto(base: PGlite): Promise<Foto> {
  const funciones = await base.query<{ firma: string; def: string; acl: string }>(
    `select p.oid::regprocedure::text as firma, pg_get_functiondef(p.oid) as def, ${acl("p.proacl")} as acl
       from pg_proc p
      where p.pronamespace in ('public'::regnamespace, 'vicino_guard'::regnamespace) and p.prokind in ('f', 'p')
      order by 1`);
  const resultado: Foto = {
    funciones: funciones.rows.map((f) => `${f.firma} | ${f.acl} | ${md5(sinComentarios(f.def))}`),
  };
  for (const [nombre, sql] of Object.entries(CONSULTAS_FOTO)) {
    resultado[nombre] = (await base.query<{ f: string }>(sql)).rows.map((r) => r.f);
  }
  return resultado;
}

/** El ultimo `comment on function <firma> is '...'` de una migracion, con las comillas ya sin doblar. */
async function comentarioDe(archivo: string, firma: string): Promise<string> {
  const texto = await readFile(archivo, "utf8");
  const nombre = firma.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const coincidencias = [...texto.matchAll(new RegExp(`comment on function ${nombre} is\\s*'((?:[^']|'')*)'`, "gi"))];
  const ultima = coincidencias.at(-1);
  assert.ok(ultima?.[1] !== undefined, `no encontre el COMMENT de ${firma} en ${archivo}`);
  return ultima[1].replace(/''/g, "'");
}

// --- Pruebas del plan (Tarea 9, paso 1) ---------------------------------------

test("borrar una cuenta con todo lo nuevo", async () => {
  // P se borra. Manda en C2 (con N, su relevo) y modera C1, de D, con M y X; canjeo un enlace de O3 en C3, y O4
  // lo saco con veto de C4. P y A son admins de VICINO; O5 manda en C5.
  const [p, d, m, x, n, o3, o4, o5, a] = await perfiles(db, 9);
  const c1 = await nuevaComunidad(db, d);
  await nuevoMiembro(db, c1, p, "moderator");
  for (const u of [m, x]) await nuevoMiembro(db, c1, u);
  const c2 = await nuevaComunidad(db, p);
  await nuevoMiembro(db, c2, n);
  const c3 = await nuevaComunidad(db, o3);
  const c4 = await nuevaComunidad(db, o4);
  await nuevoMiembro(db, c4, p);
  const c5 = await nuevaComunidad(db, o5);
  for (const u of [p, a]) await darRol(db, u, "admin");

  // P creo un evento (su hilo es de P) y un enlace; va a su evento y al de D. M va al de P y comento su hilo.
  const e1 = await crearEvento(db, p, c1);
  const e2 = await crearEvento(db, d, c1);
  for (const [u, e] of [[p, e1], [m, e1], [p, e2]] as const) await asistir(db, u, e.event_id);
  await publicar(db, m, c1, "Yo llevo cafe", e1.post_id);
  const l1 = await crearEnlace(db, p, c1);
  await canjear(db, p, (await crearEnlace(db, o3, c3)).token);
  // P veto a X en C1, y O4 veto a P en C4.
  await sacar(db, p, c1, x);
  await sacar(db, o4, c4, p);
  // P fijo una publicacion de D, le dio like y la comento.
  const q = await publicar(db, d, c1, "Junta de vecinos el sabado");
  await fijar(db, p, q);
  await db.query("insert into public.community_post_likes (post_id, user_id) values ($1, $2)", [q, p]);
  await publicar(db, p, c1, "Ahi estare", q);
  // A verifico a P como organizador de C2, y P verifico a O5 en C5.
  await verificar(db, a, c2);
  await verificar(db, p, c5);
  assert.deepEqual(await fila(db, "select asistentes_count from public.community_events where id = $1", [e1.event_id]),
    { asistentes_count: 2 });

  const borrado = await rpc<Borrado>(db, null, "delete_user_data", [p], "service_role");
  assert.equal(borrado.success, true);
  assert.equal(borrado.summary.community_invites_anonymized, 1, "su enlace, contado en deleted_summary");
  assert.equal(borrado.summary.communities_traspasadas, 1);
  assert.equal(borrado.summary.communities_archivadas, 0);
  assert.equal(borrado.summary.profile, 1);
  assert.deepEqual(await fila(db, "select count(*)::int as n from public.account_deletion_log where deleted_user_id = $1",
    [p]), { n: 1 });

  // Nada de P: ni asistencias, ni canjes, ni vetos contra P, ni membresias, publicaciones o likes.
  assert.deepEqual(await fila(db, `select
      (select count(*)::int from public.community_event_rsvps where user_id = $1) as asistencias,
      (select count(*)::int from public.community_invite_redemptions where user_id = $1) as canjes,
      (select count(*)::int from public.community_bans where user_id = $1) as vetos,
      (select count(*)::int from public.community_members where user_id = $1) as membresias,
      (select count(*)::int from public.community_posts where author_id = $1) as publicaciones,
      (select count(*)::int from public.community_post_likes where user_id = $1) as likes`, [p]),
    { asistencias: 0, canjes: 0, vetos: 0, membresias: 0, publicaciones: 0, likes: 0 });

  // Lo que P creo sigue, sin autor: su evento (ya sin hilo, que era suyo), su enlace, su veto y su fijada.
  assert.deepEqual(await fila(db,
    "select creado_por, post_id, asistentes_count, cancelado_at from public.community_events where id = $1",
    [e1.event_id]), { creado_por: null, post_id: null, asistentes_count: 1, cancelado_at: null });
  assert.deepEqual(await fila(db, "select creado_por, post_id, asistentes_count from public.community_events where id = $1",
    [e2.event_id]), { creado_por: d, post_id: e2.post_id, asistentes_count: 0 });
  assert.deepEqual(await fila(db, "select creada_por, revocada_at from public.community_invites where id = $1",
    [l1.invite_id]), { creada_por: null, revocada_at: null });
  assert.deepEqual(await fila(db, "select vetado_por from public.community_bans where community_id = $1 and user_id = $2",
    [c1, x]), { vetado_por: null });
  assert.deepEqual(await fila(db, "select fijada_por from public.community_post_pins where post_id = $1", [q]),
    { fijada_por: null });
  // C2 paso a N y pierde a su organizador; C5 conserva el suyo y pierde a quien lo verifico.
  assert.deepEqual(await fila(db, `select owner_id, organizador_id, organizador_verificado_por,
      organizador_verificado_at is not null as verificada from public.communities where id = $1`, [c2]),
    { owner_id: n, organizador_id: null, organizador_verificado_por: a, verificada: true });
  assert.deepEqual(await fila(db, `select organizador_id, organizador_verificado_por,
      organizador_verificado_at is not null as verificada from public.communities where id = $1`, [c5]),
    { organizador_id: o5, organizador_verificado_por: null, verificada: true });

  // Los miembros siguen viendo el evento de P, sin hilo.
  const lista = await comoUsuario(db, m, () => db.query<EventoVisto>(
    "select id, post_id, asistentes_count, yo_asisto from public.eventos_de_comunidad($1)", [c1]));
  assert.deepEqual(lista.rows.find((f) => f.id === e1.event_id),
    { id: e1.event_id, post_id: null, asistentes_count: 1, yo_asisto: true });
  const detalle = await comoUsuario(db, m, () => db.query<{ post_id: string | null }>(
    "select post_id from public.detalle_evento($1)", [e1.event_id]));
  assert.deepEqual(detalle.rows, [{ post_id: null }]);

  // Cada contador es el de sus filas reales.
  const comunidades = [c1, c2, c3, c4, c5].map(lit).join(", ");
  const descuadres = await db.query<{ que: string }>(`
    select 'evento ' || e.id as que from public.community_events e
     where e.asistentes_count <> (select count(*) from public.community_event_rsvps r where r.event_id = e.id)
    union all
    select 'publicacion ' || q.id from public.community_posts q
     where q.likes_count <> (select count(*) from public.community_post_likes l where l.post_id = q.id)
        or q.comentarios_count <> (select count(*) from public.community_posts h
                                    where h.parent_post_id = q.id and not h.is_hidden)
    union all
    select 'comunidad ' || c.id from public.communities c
     where c.id in (${comunidades})
       and (c.miembros_count <> (select count(*) from public.community_members x
                                  where x.community_id = c.id and x.left_at is null)
            or c.publicaciones_count <> (select count(*) from public.community_posts h
                                          where h.community_id = c.id and h.parent_post_id is null
                                            and not h.is_hidden))`);
  assert.deepEqual(descuadres.rows, []);

  // PASO 0 en la prueba: las FK que dejan esto asi, leidas del catalogo.
  const fks = (await db.query<{ f: string }>(`
    select conrelid::regclass::text || ': ' || pg_get_constraintdef(oid) as f from pg_constraint
     where contype = 'f' and conrelid in ('public.community_events'::regclass, 'public.community_invites'::regclass,
       'public.community_bans'::regclass, 'public.community_post_pins'::regclass, 'public.communities'::regclass,
       'public.community_event_rsvps'::regclass, 'public.community_invite_redemptions'::regclass)`)).rows.map((r) => r.f);
  const aPerfil = (tabla: string, columna: string, accion: string) =>
    `${tabla}: FOREIGN KEY (${columna}) REFERENCES profiles(id) ON DELETE ${accion}`;
  for (const esperada of [
    aPerfil("community_events", "creado_por", "SET NULL"),
    "community_events: FOREIGN KEY (post_id, community_id) REFERENCES community_posts(id, community_id) "
      + "ON DELETE SET NULL (post_id)",
    aPerfil("community_invites", "creada_por", "SET NULL"),
    aPerfil("community_bans", "vetado_por", "SET NULL"),
    aPerfil("community_post_pins", "fijada_por", "SET NULL"),
    aPerfil("communities", "organizador_id", "SET NULL"),
    aPerfil("communities", "organizador_verificado_por", "SET NULL"),
    aPerfil("community_event_rsvps", "user_id", "CASCADE"),
    aPerfil("community_invite_redemptions", "user_id", "CASCADE"),
    aPerfil("community_bans", "user_id", "CASCADE"),
  ]) assert.ok(fks.includes(esperada), `falta "${esperada}" entre:\n${fks.join("\n")}`);
});

test("delete_user_data toma lo que va a tocar antes de escribir communities", async () => {
  const def = await definicion(db, DELETE_FIRMA);
  const codigo = def.replace(/--[^\n]*/g, "");
  const PUBLICACIONES = /FROM\s+public\.community_posts\s+p\b[^;]*ORDER\s+BY\s+p\.id\s+FOR\s+UPDATE/i;
  const EVENTOS = /FROM\s+public\.community_events\s+e\b[^;]*ORDER\s+BY\s+e\.id\s+FOR\s+UPDATE/i;
  // El orden de la cabecera, antes del traspaso de mando (lo primero que escribe communities).
  const marcas: [string, RegExp][] = [
    ["la guarda de service_role", /sin sesion propia esta funcion solo la puede llamar service_role/],
    ["la llave de membresia", /hashtextextended\(\s*'comunidad:membresia:'\s*\|\|\s*target_user_id::text/],
    ["sus enlaces, FOR UPDATE por id", /FROM\s+public\.community_invites\s+i\b[^;]*ORDER\s+BY\s+i\.id\s+FOR\s+UPDATE/i],
    ["creada_por a NULL", /UPDATE\s+public\.community_invites\s+SET\s+creada_por\s*=\s*NULL/i],
    ["la llave de mando de cada comunidad suya", /hashtextextended\(\s*'comunidad:mando:'\s*\|\|\s*v_comunidad::text/],
    ["las publicaciones, FOR UPDATE por id", PUBLICACIONES],
    ["los eventos, FOR UPDATE por id", EVENTOS],
    ["el primer borrado (messages)", /DELETE\s+FROM\s+public\.messages\b/i],
    ["el traspaso de mando", /comunidad_traspasa_mando\(/],
    ["el borrado del perfil", /DELETE\s+FROM\s+public\.profiles\b/i],
  ];
  let anterior = -1;
  let previo = "el principio";
  for (const [que, patron] of marcas) {
    const i = codigo.search(patron);
    assert.ok(i > anterior, `${que} (posicion ${i}) tiene que ir despues de ${previo} (posicion ${anterior})`);
    anterior = i;
    previo = que;
  }
  assert.equal(codigo.match(/\bFOR\s+UPDATE\b/gi)?.length, 3, "tres FOR UPDATE: enlaces, publicaciones y eventos");

  // Que bloquea cada paso.
  const sentencia = (patron: RegExp): string => {
    const i = codigo.search(patron);
    return codigo.slice(i, codigo.indexOf(";", i));
  };
  const publicaciones = sentencia(PUBLICACIONES);
  for (const parte of [/p2\.author_id\s*=\s*target_user_id/, /SELECT\s+p2\.parent_post_id/i,
    /community_post_likes\s+l\b[^)]*l\.user_id\s*=\s*target_user_id/i, /SELECT\s+e\.post_id\s+FROM\s+public\.community_events/i,
    /e\.creado_por\s*=\s*target_user_id/, /community_event_rsvps/]) assert.match(publicaciones, parte);
  const eventos = sentencia(EVENTOS);
  for (const parte of [/e\.creado_por\s*=\s*target_user_id/, /community_event_rsvps\s+r\b[^)]*r\.user_id\s*=\s*target_user_id/i,
    /e\.post_id\s+IN\s*\(\s*SELECT\s+p2\.id\s+FROM\s+public\.community_posts\s+p2\s+WHERE\s+p2\.author_id\s*=\s*target_user_id/i,
  ]) assert.match(eventos, parte);

  // Fuera de esos candados, el cuerpo es el de 20260912230000: los borrados se quedan donde estaban.
  const vieja = extraerFuncion(await readFile(VISIBILIDAD, "utf8"), "public.delete_user_data");
  assert.ok(vieja !== null, "no encontre delete_user_data en 20260912230000");
  const cuerpo = (texto: string): string => texto
    .slice(texto.indexOf("$function$"), texto.lastIndexOf("$function$"))
    .replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
  const nuevo = cuerpo(def);
  const desde = nuevo.indexOf("PERFORM pg_advisory_xact_lock( hashtextextended('comunidad:membresia:'");
  const hasta = nuevo.indexOf("DELETE FROM public.messages");
  assert.ok(desde > 0 && hasta > desde, "los candados van entre las guardas y el primer borrado");
  assert.equal(nuevo.slice(0, desde) + nuevo.slice(hasta), cuerpo(vieja));

  // Misma firma, volatile, SECURITY DEFINER, search_path public y solo service_role.
  assert.deepEqual(await fila(db, `select p.prosecdef, p.provolatile, p.proconfig,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as autenticado,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as servidor
    from pg_proc p where p.oid = $1::regprocedure`, [DELETE_FIRMA]),
  { prosecdef: true, provolatile: "v", proconfig: ["search_path=public"], anon: false, autenticado: false,
    servidor: true });
});

test("la migracion se aplica dos veces sin error", async () => {
  const base = await crearBaseSoloOrganizadores();
  try {
    await sembrar(base);
    const antes = await foto(base);
    const filas = await fila(base, CONTEOS);
    await aplicar(base);
    assert.deepEqual(await foto(base), antes);
    assert.deepEqual(await fila(base, CONTEOS), filas);
  } finally {
    await base.close();
  }
});

test("aplicar y revertir deja el esquema como estaba", async () => {
  const reversion = await readFile(REVERSION, "utf8");
  const base = await crearBaseComunidades();
  try {
    const antes = await foto(base);
    await aplicar(base);
    const conMigracion = await foto(base);
    await sembrar(base);
    const avisos = "select count(*)::int as n from public.notifications where tipo = 'comunidad_evento'";
    const enviados = await fila<{ n: number }>(base, avisos);
    assert.ok(enviados.n > 0, "el evento sembrado avisa a sus miembros");

    await base.exec(reversion);
    assert.deepEqual(await foto(base), antes);
    // delete_user_data y comunidades_limite quedan como en produccion, con su COMMENT.
    for (const [firma, esperado] of Object.entries(MD5_PRODUCCION)) {
      assert.equal(md5(await definicion(base, firma)), esperado, `md5 de ${firma}`);
    }
    const comentario = (firma: string) =>
      fila<{ c: string | null }>(base, "select obj_description($1::regprocedure, 'pg_proc') as c", [firma]);
    assert.deepEqual(await comentario(DELETE_FIRMA), { c: await comentarioDe(VISIBILIDAD, DELETE_FIRMA) });
    assert.deepEqual(await comentario(LIMITE_FIRMA), { c: await comentarioDe(SIN_LIMITES, LIMITE_FIRMA) });
    await esperaError(base.query("select public.comunidades_limite('fijadas')"), /limite desconocido: fijadas/, "22023");
    // Los avisos ya enviados se quedan.
    assert.deepEqual(await fila(base, avisos), enviados);

    // Revertir otra vez no falla ni cambia nada, y la migracion se vuelve a aplicar igual.
    await base.exec(reversion);
    assert.deepEqual(await foto(base), antes);
    await aplicar(base);
    assert.deepEqual(await foto(base), conMigracion);
  } finally {
    await base.close();
  }
});

/** Vuelve a crear una funcion con su texto cambiado, como un parche hecho a mano. */
const parche = (firma: string, expresion: string): string =>
  `DO $m$ BEGIN EXECUTE ${expresion.replace("DEF", `pg_get_functiondef(${lit(firma)}::regprocedure)`)}; END $m$`;
const sinForUpdate = (firma: string): string => parche(firma, String.raw`regexp_replace(DEF, 'for\s+update', '', 'gi')`);

const MUTACIONES: readonly Mutacion[] = [
  { que: "grant de tabla", sql: "grant select on public.community_invites to authenticated",
    error: /^VERIFY: .*public\.community_invites/ },
  { que: "grant a PUBLIC", sql: "grant select on public.community_bans to public", error: /^VERIFY: .*public\.community_bans/ },
  { que: "grant de columna", sql: "grant select (titulo) on public.community_events to anon",
    error: /^VERIFY: .*columna.*public\.community_events/ },
  { que: "sin RLS", sql: "alter table public.community_event_rsvps disable row level security",
    error: /^VERIFY: public\.community_event_rsvps no tiene RLS/ },
  { que: "una policy", sql: "create policy abierta on public.community_post_pins for select to authenticated using (true)",
    error: /^VERIFY: public\.community_post_pins tiene policies/ },
  { que: "falta una tabla", sql: "drop table public.community_post_pins", error: /^VERIFY: falta la tabla public\.community_post_pins/ },
  { que: "columna de organizador", sql: "grant select (organizador_id) on public.communities to authenticated",
    error: /^VERIFY: authenticated .*communities\.organizador_id/ },
  { que: "communities entera a anon", sql: "grant select on public.communities to anon",
    error: /^VERIFY: anon .*communities\.organizador_id/ },
  { que: "una RPC sin authenticated", sql: "revoke execute on function public.detalle_evento(uuid) from authenticated",
    error: /^VERIFY: authenticated no ejecuta public\.detalle_evento/ },
  { que: "la vista para authenticated",
    sql: "grant execute on function public.vista_invitacion_comunidad(text) to authenticated",
    error: /^VERIFY: authenticated ejecuta public\.vista_invitacion_comunidad/ },
  { que: "la vista sin service_role",
    sql: "revoke execute on function public.vista_invitacion_comunidad(text) from service_role",
    error: /^VERIFY: service_role no ejecuta public\.vista_invitacion_comunidad/ },
  { que: "anon ejecuta una RPC", sql: "grant execute on function public.numeros_de_mi_comunidad(uuid) to anon",
    error: /^VERIFY: anon ejecuta public\.numeros_de_mi_comunidad/ },
  { que: "un ayudante con grant", sql: "grant execute on function public.comunidad_ve_eventos(uuid) to authenticated",
    error: /^VERIFY: authenticated ejecuta public\.comunidad_ve_eventos/ },
  { que: "un ayudante para PUBLIC",
    sql: "grant execute on function public.comunidad_notifica_varios(uuid[], text, text, text, jsonb) to public",
    error: /^VERIFY: .*public\.comunidad_notifica_varios/ },
  { que: "delete_user_data para authenticated", sql: "grant execute on function public.delete_user_data(uuid) to authenticated",
    error: /^VERIFY: authenticated ejecuta public\.delete_user_data/ },
  { que: "falta una funcion", sql: "drop function public.identidad_organizador(uuid)",
    error: /^VERIFY: falta la funcion public\.identidad_organizador/ },
  { que: "sin SECURITY DEFINER", sql: "alter function public.quitar_veto_comunidad(uuid, uuid) security invoker",
    error: /^VERIFY: public\.quitar_veto_comunidad\(uuid, uuid\) no es SECURITY DEFINER/ },
  { que: "sin search_path", sql: "alter function public.vetados_de_comunidad(uuid) reset search_path",
    error: /^VERIFY: public\.vetados_de_comunidad\(uuid\) no tiene search_path fijo/ },
  { que: "un tope cambiado", sql: parche(LIMITE_FIRMA, String.raw`regexp_replace(DEF, '(''fijadas''\s+THEN) 3', '\1 4')`),
    error: /^VERIFY: comunidades_limite\(fijadas\) da 4 y debe dar 3/ },
  { que: "un tope que ya no esta", sql: parche(LIMITE_FIRMA, "replace(DEF, '''eventos_24h''', '''eventos_al_dia''')"),
    error: /^VERIFY: comunidades_limite\(eventos_24h\) da un error y debe dar 5/ },
  { que: "un trigger apagado", sql: "alter table public.community_members disable trigger comunidad_veto_membresia",
    error: /^VERIFY: .*comunidad_veto_membresia/ },
  { que: "falta un trigger", sql: "drop trigger evento_cuenta_asistentes on public.community_event_rsvps",
    error: /^VERIFY: .*evento_cuenta_asistentes/ },
  { que: "el hilo en AFTER", sql: `drop trigger evento_sigue_moderacion_del_hilo on public.community_posts;
      create trigger evento_sigue_moderacion_del_hilo after update of is_hidden on public.community_posts
        for each row execute function public.evento_sigue_moderacion_del_hilo()`,
    error: /^VERIFY: .*evento_sigue_moderacion_del_hilo/ },
  { que: "contar miembros antes de soltar asistencias",
    sql: "alter trigger comunidad_cuenta_miembros on public.community_members rename to a_cuenta_miembros",
    error: /^VERIFY: .*a_cuenta_miembros.*asistencias_sueltas_al_salir/ },
  { que: "canjear sin FOR UPDATE", sql: sinForUpdate("public.canjear_invitacion_comunidad(text)"),
    error: /^VERIFY: public\.canjear_invitacion_comunidad\(text\) no bloquea con FOR UPDATE/ },
  { que: "asistir sin FOR UPDATE", sql: sinForUpdate("public.alternar_asistencia_evento(uuid, boolean)"),
    error: /^VERIFY: public\.alternar_asistencia_evento\(uuid, boolean\) no bloquea con FOR UPDATE/ },
  { que: "delete_user_data sin la llave de membresia",
    sql: parche(DELETE_FIRMA, "replace(DEF, 'comunidad:membresia:', 'comunidad:otra:')"),
    error: /^VERIFY: delete_user_data no toma la llave de membresia/ },
];

test("el verify detecta un grant de mas", async () => {
  const verify = await bloque("verify");
  // La base como la deja la migracion es la que dice la cabecera, y el bloque pasa.
  const permisos = await db.query<{ firma: string; anon: boolean; autenticado: boolean; servidor: boolean;
    definer: boolean; ruta: boolean }>(`
    select f as firma, has_function_privilege('anon', f::regprocedure, 'EXECUTE') as anon,
           has_function_privilege('authenticated', f::regprocedure, 'EXECUTE') as autenticado,
           has_function_privilege('service_role', f::regprocedure, 'EXECUTE') as servidor,
           p.prosecdef as definer,
           coalesce(p.proconfig && array['search_path=""', 'search_path=public'], false) as ruta
      from unnest(array[${FUNCIONES.map(lit).join(", ")}]) f
      join pg_proc p on p.oid = f::regprocedure`);
  assert.equal(permisos.rows.length, FUNCIONES.length);
  for (const f of permisos.rows) {
    assert.deepEqual(f, {
      firma: f.firma, anon: false, autenticado: PARA_AUTHENTICATED.includes(f.firma),
      // Supabase da a service_role todo lo nuevo por omision: solo se exige en las dos que son solo suyas.
      servidor: SOLO_SERVICE_ROLE.includes(f.firma) || f.servidor,
      definer: !SIN_DEFINER.includes(f.firma), ruta: true,
    }, f.firma);
  }
  await db.exec(verify);

  // GRANT SELECT ON community_invites TO authenticated y repetir el bloque -> VERIFY; y asi cada regla.
  for (const { que, sql, error } of MUTACIONES) {
    await db.exec("begin");
    try {
      await db.exec(sql);
      await esperaError(db.exec(verify), error);
    } catch (e) {
      throw new Error(`${que}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    } finally {
      await db.exec("rollback");
    }
  }
  await db.exec(verify);
});

test("una sola firma por funcion nueva", async () => {
  const sinSobrecargas = await bloque("sin_sobrecargas");
  const nombres = FUNCIONES.map((f) => f.slice("public.".length, f.indexOf("(")));
  const cuentas = await db.query<{ nombre: string; n: number }>(`
    select u.nombre, (select count(*)::int from pg_proc p
                       where p.pronamespace = 'public'::regnamespace and p.proname = u.nombre) as n
      from unnest(array[${nombres.map(lit).join(", ")}]) u(nombre)`);
  assert.equal(cuentas.rows.length, 32);
  assert.deepEqual(cuentas.rows.filter((c) => c.n !== 1), []);
  await db.exec(sinSobrecargas);

  // Una sobrecarga de una funcion nueva la detiene.
  await db.exec("begin");
  try {
    await db.exec("create function public.detalle_evento(p_event_id uuid, p_extra integer) returns integer "
      + "language sql as $$ select 1 $$");
    await esperaError(db.exec(sinSobrecargas), /^SOBRECARGAS: .*detalle_evento/);
  } finally {
    await db.exec("rollback");
  }
});
