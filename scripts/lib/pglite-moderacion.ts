/**
 * Arnes PGlite de moderacion: crearBaseConOrganizadores (comunidades y eventos)
 * mas reportes, bitacora, verificaciones y las RPC del panel.
 *
 * Las tablas de reportes, bitacora y verificaciones, sus politicas, sus
 * disparadores y las funciones salen del texto de las migraciones que los
 * dejaron asi, no de una copia. A mano solo van las columnas que le faltan al
 * arnes de comunidades en profiles, products_services, reviews y messages, y
 * storage.objects.
 *
 * Quedan fuera: el aviso por correo (notify_report_created, que sale por
 * pg_net) y los permisos por columna de products_services y reviews, que aqui
 * nadie ejercita.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, extraerFuncion, extraerTrigger } from "./pglite-comunidades";

const raiz = fileURLToPath(new URL("../../", import.meta.url));

/** Texto de un archivo del repo, con saltos de linea de Unix. */
export async function leerDelRepo(archivo: string): Promise<string> {
  return (await readFile(path.join(raiz, archivo), "utf8")).replaceAll("\r\n", "\n");
}

const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);

/** Un trozo de una migracion, o falla diciendo cual se movio. */
async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = (await migracion(archivo)).match(patron);
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

async function funcion(archivo: string, nombre: string): Promise<string> {
  const sql = extraerFuncion(await migracion(archivo), nombre);
  assert.ok(sql, `${archivo} ya no define ${nombre}`);
  return sql;
}

const COLUMNAS_QUE_FALTAN = `
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, name text);

alter table public.profiles
  add column is_verified  boolean default false,
  add column verified_at  timestamptz,
  add column trust_points integer default 0,
  add column updated_at   timestamptz default now();

alter table public.products_services add column is_hidden boolean not null default false;
alter table public.reviews
  add column is_hidden boolean not null default false,
  add column visible   boolean not null default true,
  add column reportada boolean not null default false;
alter table public.messages
  add column chat_id     uuid references public.chats(id),
  add column texto       text,
  add column attachments jsonb default '[]'::jsonb,
  add column is_hidden   boolean not null default false;
grant select on public.chats, public.messages to authenticated;

create table storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text not null, name text not null
);
alter table storage.objects enable row level security;
grant select on storage.objects to authenticated;
create or replace function storage.foldername(name text) returns text[] language sql immutable
  as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

-- Las reducidas del arnes de comunidades: las de verdad vienen de su migracion.
drop table public.seller_verification;
drop table public.trust_level_verification;
`;

/** Lo que se carga, en orden. Cada pieza dice de que migracion sale. */
async function piezas(): Promise<Array<[string, string]>> {
  const permisosDelPanel = "20261215200000_permisos_admin_moderador_y_bitacora.sql";
  const reportes = "20260429120000_moderation_reports.sql";
  const politicas = "20260429120001_moderation_rls.sql";
  const comunidades = "20260912220000_comunidades_moderacion.sql";
  const enums = "20260320000001_extensions_enums.sql";
  return [
    ["las columnas que faltan", COLUMNAS_QUE_FALTAN],
    ["handle_updated_at", await funcion(enums, "public.handle_updated_at")],

    // Verificaciones
    ["verification_status", await trozo(enums, /CREATE TYPE verification_status AS ENUM[^;]*;/)],
    ["las tablas de verificacion", await migracion("20260320000012_verification.sql")],
    ["las columnas de verificacion", await trozo("20260826160000_reconciliar_columnas_y_categorias_fuera_de_banda.sql",
      /ALTER TABLE public\.seller_verification\n[\s\S]*?;/)],
    ["aprobar (primera version)", await migracion("20260528000003_rpc_approve_verification_atomic.sql")],
    ["la guarda de documentos", await migracion("20260826230000_guard_aprobacion_verificacion.sql")],
    ["anon sin verificaciones", await trozo("20260826300000_veredicto_de_verificacion_solo_del_revisor.sql",
      /REVOKE ALL ON TABLE public\.seller_verification FROM anon;/)],
    ["los permisos por columna de verificacion",
      await migracion("20260826301000_veredicto_de_verificacion_por_columna_de_verdad.sql")],
    ["rechazar (primera version)", await migracion("20260916170000_rechazo_de_verificacion_atomico.sql")],
    ["la insignia simetrica", await migracion("20260916190000_insignia_de_verificacion_simetrica.sql")],
    ["la verificacion propia", await migracion("20260927110000_verificacion_analisis_vigente_y_sin_autorrevision.sql")],

    // Reportes
    ["reports", await trozo(reportes, /CREATE TYPE report_target_type[\s\S]*?(?=\n-- 3\. Tabla user_blocks)/)],
    ["el tipo community_post", await migracion("20260912210000_comunidades_report_target.sql")],
    ["las politicas de reports", await trozo(politicas,
      /ALTER TABLE public\.reports ENABLE ROW LEVEL SECURITY;[\s\S]*?(?=\n-- 2\. RLS en user_blocks)/)],
    ["critical_reports", await migracion("20260429120003_csam_critical_reports.sql")],
    ["el ocultado por umbral", await funcion(comunidades, "public.auto_hide_on_threshold")],
    ["el ocultado por seguridad infantil", await funcion(comunidades, "public.handle_child_safety_report")],
    ["el disparador del umbral", await trozo(reportes, /CREATE TRIGGER trg_reports_auto_hide[\s\S]*?;/)],
    ["publicacion_cierra_sus_reportes", await funcion(comunidades, "public.publicacion_cierra_sus_reportes")],
    ["el disparador que cierra reportes",
      extraerTrigger(await migracion(comunidades), "publicacion_cierra_sus_reportes") ?? ""],

    // Bitacora
    ["audit_log", await trozo("20260425000003_audit_log.sql",
      /CREATE TABLE IF NOT EXISTS audit_log[\s\S]*?(?=\n-- No UPDATE\/DELETE)/)],
    ["la bitacora que no se edita", await migracion("20260429120004_immutable_audit_logs.sql")],
    ["las politicas de bitacora y reports", await trozo("20260602000001_optimize_rls_performance.sql",
      /ALTER POLICY "admins_read_audit"[\s\S]*?ALTER POLICY "admins_update_reports"[\s\S]*?WITH CHECK \([\s\S]*?\n {2}\);/)],
    ["la bitacora sin llave foranea", await migracion("20260927100000_audit_log_actor_sin_fk.sql")],

    // Mensajes y sus archivos
    ["la politica de messages", `alter table public.messages enable row level security;\n${
      await trozo(politicas, /CREATE POLICY "block_aware_messages_select"[\s\S]*?;/)}`],
    ["la politica de chat-media", await trozo("20260826370000_fotos_en_chat_base.sql",
      /CREATE POLICY "chat media: leer si soy del chat o modero"[\s\S]*?;/)],

    // Las RPC del panel y lo que lee el moderador, tal como las dejo esa migracion
    ["las RPC del panel", await trozo(permisosDelPanel,
      /CREATE OR REPLACE FUNCTION public\.moderate_review\([\s\S]*?(?=\n-- -+\n-- 6\. delete_user_data)/)],
    ["el comentario de moderate_set_content_hidden", await trozo(comunidades,
      /COMMENT ON FUNCTION public\.moderate_set_content_hidden\([\s\S]*?';/)],
  ];
}

/** Comunidades, eventos y moderacion como estan en produccion. */
export async function crearBaseModeracion(): Promise<PGlite> {
  const cargar = await piezas();
  const db = await crearBaseConOrganizadores();
  try {
    for (const [que, sql] of cargar) {
      try {
        await db.exec(sql);
      } catch (error) {
        const detalle = error instanceof Error ? error.message : String(error);
        throw new Error(`Arnes de moderacion: fallo ${que}: ${detalle}`, { cause: error });
      }
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Aplicar y revertir
// ---------------------------------------------------------------------------

/** "20261221201500_nombre.sql" -> ["20261221201500", "nombre"] */
function versionYNombre(archivo: string): [string, string] {
  const partes = /(\d{14})_(\w+)\.sql$/.exec(archivo);
  assert.ok(partes?.[1] && partes[2], `${archivo} no se llama <version>_<nombre>.sql`);
  return [partes[1], partes[2]];
}

/** Como apply-migration.mjs: el archivo y su fila del ledger, en una transaccion. */
export async function aplicar(db: PGlite, archivo: string): Promise<void> {
  const sql = await leerDelRepo(archivo);
  const [version, nombre] = versionYNombre(archivo);
  await db.exec("begin");
  try {
    await db.exec(sql);
    await db.query(
      "insert into supabase_migrations.schema_migrations (version, name) values ($1, $2) on conflict do nothing",
      [version, nombre],
    );
    await db.exec("commit");
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
}

/** Una reversion trae su propio BEGIN y COMMIT: se corre tal cual. */
export async function revertir(db: PGlite, archivo: string): Promise<void> {
  try {
    await db.exec(await leerDelRepo(archivo));
  } catch (error) {
    await db.exec("rollback").catch(() => undefined);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Comprobaciones
// ---------------------------------------------------------------------------

type ErrorPg = { code?: string; message?: string };

/** Corre `fn` y deshace todo lo que haya escrito. */
export async function deshaciendo(db: PGlite, fn: () => Promise<void>): Promise<void> {
  await db.exec("begin");
  try {
    await fn();
  } finally {
    await db.exec("rollback");
  }
}

/**
 * La sentencia tiene que fallar con ese SQLSTATE y ese mensaje. Va dentro de
 * `deshaciendo`: un savepoint deja la transaccion utilizable despues del error.
 */
export async function rechaza(
  db: PGlite,
  sql: string,
  parametros: unknown[],
  codigo: string,
  mensaje: RegExp,
): Promise<void> {
  await db.exec("savepoint intento");
  let error: ErrorPg | undefined;
  try {
    await db.query(sql, parametros);
  } catch (e) {
    error = e as ErrorPg;
  }
  await db.exec("rollback to savepoint intento; release savepoint intento");
  assert.ok(error, `tenia que fallar con ${codigo} y paso: ${sql}`);
  assert.equal(error.code, codigo, `SQLSTATE de "${error.message}"`);
  assert.match(error.message ?? "", mensaje);
}

/** Cuenta lo que pasa y lo que no, sin parar en el primer fallo. */
export function crearMarcador() {
  let pasaron = 0;
  const fallaron: string[] = [];
  return {
    async check(nombre: string, fn: () => Promise<void>): Promise<void> {
      try {
        await fn();
        pasaron++;
        console.log(`PASS ${nombre}`);
      } catch (error) {
        fallaron.push(nombre);
        const detalle = error instanceof Error ? error.message : String(error);
        console.log(`FAIL ${nombre}\n     ${detalle.split("\n").slice(0, 6).join("\n     ")}`);
      }
    },
    terminar(): void {
      console.log(`\n${pasaron} pasaron, ${fallaron.length} fallaron`);
      if (fallaron.length > 0) process.exitCode = 1;
    },
  };
}

const APP = "('public', 'vicino_guard')";
const quien = (a: string) => `coalesce(nullif(${a}.grantee, 0)::regrole::text, 'PUBLIC') || ':' || ${a}.privilege_type`;

/** Cada funcion de la app: cuerpo (md5 sin CR), quien la ejecuta y su forma. */
export async function fichaDeFunciones(db: PGlite) {
  const { rows } = await db.query<{ firma: string; cuerpo: string; permisos: string; forma: string; nota: string | null }>(
    `select format('%s.%s(%s)', p.pronamespace::regnamespace, p.proname,
                   (select string_agg(case when t.typnamespace = 'public'::regnamespace then 'public.' else '' end
                                      || format_type(t.oid, null), ',' order by a.n)
                      from unnest(p.proargtypes::oid[]) with ordinality a(tipo, n) join pg_type t on t.oid = a.tipo)) as firma,
            md5(replace(p.prosrc, chr(13), '')) as cuerpo,
            (select string_agg(${quien("a")}, ' ' order by ${quien("a")} collate "C")
               from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as permisos,
            concat_ws(' ', p.prosecdef, p.provolatile::text, array_to_string(p.proconfig, ','),
                      pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)) as forma,
            obj_description(p.oid, 'pg_proc') as nota
       from pg_proc p
      where p.pronamespace::regnamespace::text in ${APP}`,
  );
  return rows.sort((a, b) => (a.firma < b.firma ? -1 : 1));
}

/** Permisos de tabla y de columna, politicas y disparadores de toda la app, una linea cada uno. */
export async function permisosYPoliticas(db: PGlite): Promise<string[]> {
  const { rows } = await db.query<{ linea: string }>(`
    select linea from (
      select format('tabla %s.%s %s', c.relnamespace::regnamespace, c.relname, ${quien("a")}) as linea
        from pg_class c, aclexplode(c.relacl) a
       where c.relkind = 'r' and c.relnamespace::regnamespace::text in ('public', 'storage')
      union all
      select format('columna %s.%s.%s %s', c.relnamespace::regnamespace, c.relname, att.attname, ${quien("a")})
        from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
       where c.relkind = 'r' and c.relnamespace::regnamespace::text in ('public', 'storage')
      union all
      select format('politica %s.%s %s %s using %s check %s', tablename, policyname, cmd, roles, qual, with_check)
        from pg_policies
      union all
      select format('disparador %s %s', t.tgrelid::regclass, pg_get_triggerdef(t.oid))
        from pg_trigger t where not t.tgisinternal
    ) t`);
  return rows.map((fila) => fila.linea).sort();
}

/** Todo lo que una migracion de permisos puede tocar, para comparar antes y despues. */
export async function estado(db: PGlite) {
  const { rows } = await db.query<{ version: string }>("select version from supabase_migrations.schema_migrations order by 1");
  return { funciones: await fichaDeFunciones(db), permisos: await permisosYPoliticas(db), ledger: rows.map((f) => f.version) };
}

// ---------------------------------------------------------------------------
// Datos de prueba
// ---------------------------------------------------------------------------

export async function nuevoProducto(db: PGlite, dueno: string, oculto = false): Promise<string> {
  const id = randomUUID();
  await db.query("insert into public.products_services (id, creador_id, is_hidden) values ($1, $2, $3)", [id, dueno, oculto]);
  return id;
}

export async function nuevaResena(db: PGlite, autor: string, sobre: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into public.reviews (id, reviewer_id, reviewed_id) values ($1, $2, $3)", [id, autor, sobre]);
  return id;
}

/** Un mensaje de `autor` a `otra`, con una foto en chat-media. */
export async function nuevoMensaje(db: PGlite, autor: string, otra: string): Promise<{ id: string; foto: string }> {
  const [chat, id] = [randomUUID(), randomUUID()];
  const foto = `${chat}/${autor}/${randomUUID()}.webp`;
  await db.query("insert into public.chats (id, comprador_id, vendedor_id) values ($1, $2, $3)", [chat, autor, otra]);
  await db.query(
    `insert into public.messages (id, chat_id, autor_id, texto, attachments)
     values ($1, $2, $3, 'Hola', jsonb_build_array(jsonb_build_object('path', $4::text, 'tipo', 'image')))`,
    [id, chat, autor, foto],
  );
  await db.query("insert into storage.objects (bucket_id, name) values ('chat-media', $1)", [foto]);
  return { id, foto };
}

export async function nuevaPublicacion(db: PGlite, comunidad: string, autor: string): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into public.community_posts (id, community_id, author_id, cuerpo) values ($1, $2, $3, 'Publicacion de prueba')",
    [id, comunidad, autor],
  );
  return id;
}

/** Un evento dentro de 3 dias, con su hilo, creado por la RPC como esa persona del mando. */
export async function nuevoEvento(db: PGlite, mando: string, comunidad: string): Promise<{ id: string; hilo: string }> {
  const { rows } = await comoUsuario(db, mando, () => db.query<{ r: { event_id: string; post_id: string } }>(
    "select public.crear_evento_comunidad($1, 'Limpieza del parque', now() + interval '3 days', 'Parque del barrio') as r",
    [comunidad],
  ));
  assert.ok(rows[0], "crear_evento_comunidad no devolvio nada");
  return { id: rows[0].r.event_id, hilo: rows[0].r.post_id };
}

export async function nuevoReporte(
  db: PGlite,
  quien: string | null,
  tipo: string,
  objetivo: string,
  o: { estado?: string; motivo?: string } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.reports (reporter_id, target_type, target_id, reason, status)
     values ($1, $2::public.report_target_type, $3, $4::public.report_reason, $5::public.report_status) returning id`,
    [quien, tipo, objetivo, o.motivo ?? "spam", o.estado ?? "pending"],
  );
  return rows[0]?.id ?? "";
}

/** Filas de la bitacora, sin id ni fecha. */
export async function bitacora(db: PGlite) {
  const { rows } = await db.query<{
    actor_id: string | null; action: string; target_type: string | null; target_id: string | null; metadata: unknown;
  }>("select actor_id, action, target_type, target_id, metadata from public.audit_log order by action, target_id");
  return rows;
}
